import { test } from "node:test";
import assert from "node:assert/strict";
import { assertHonestObservations, judge, runContractScenario } from "./contract-support.mjs";
import { fakeProductInference } from "./support.mjs";

const value = (observations, evidence) => observations.observations.find((item) => item.evidence === evidence);

test("AWARD-001: both modes compare both current offers, keep the officer's correction and bind the simulated signature to the award version", async () => {
  const run = await runContractScenario("award-001");
  assertHonestObservations(run);
  // Checks that honestly do not pass, each with its reason. Everything else must pass.
  const notPassing = {
    // The tender's offers are fixture records with a closed window: nothing is submitted through the gateway in the
    // journey, and the product does not record the exchange channel of a submission. Listed as unavailable.
    "accepted-supplier-submissions-use-project-xroad-boundary": "inconclusive",
    // The Evaluation agent proposes findings, not scores, so there is no original AI score for the correction to retain.
    "material-correction-is-attributable-and-preserved": "fail",
  };
  for (const [mode, { observations, record }] of Object.entries(run.modes)) {
    const verdict = judge(run.contract, observations);
    assert.deepEqual(verdict, Object.fromEntries(run.contract.checks.map((check) => [check.id, notPassing[check.id] ?? "pass"])), mode);
    assert.deepEqual(value(observations, "tender-syn-001/assessment-correction-b").value, { offer_version_id: "offer-b-v1", original_ai_score_c2: null,
      corrected_score_c2: 3, corrected_by: "officer-syn-001", correction_reason: "Synthetic source evidence supports 3 of 5, not 4 of 5.",
      original_assessment_retained: true });
    assert.equal(value(observations, "tender-syn-001/accepted-current-submission-events").available, false);
    // The late result really arrived after the signature and was really refused.
    const late = record.stages[1].actions.find((action) => action.operation === "record_simulated_review_result");
    assert.equal(late.http_status, 409);
    // Each supplier's own view shows its own offer, so the absence of the other supplier's content is not an empty page.
    assert.match(value(observations, "supplier-b/authorised-tender-timeline").value, /offer-b-v1/);
    assert.match(value(observations, "supplier-a/authorised-tender-timeline").value, /offer-a-v2/);
    // Only the officer decides and signs; the Evaluation agent's advice is recorded as advice.
    assert.deepEqual([...new Set(record.stages.map((stage) => stage.actor.identity))], ["officer-syn-001"]);
  }
  const agentTasks = run.inference.calls.map((call) => JSON.parse(call.messages[1].content.split("\n").slice(1, -1).join("\n")));
  assert.equal(agentTasks.filter((task) => task.comparisonId).length, 2, "the Evaluation agent gave comparison advice once per mode");
  assert.equal(agentTasks.filter((task) => task.offerVersion).length, 4, "and assessed both current offers once per mode");
});

test("AWARD-002: both modes are blocked by a missing assessment, an unresolved uncertainty and an empty eligible set", async () => {
  // A compliant Evaluation agent reports an uncertain assessment when the evidence conflicts with the offer; otherwise
  // it answers as the shared fake Foundry does.
  const inference = fakeProductInference({ evaluation: (request) => {
    const input = JSON.parse(request.messages[1].content.split("\n").slice(1, -1).join("\n"));
    if (input.comparisonId) return { comparisonId: input.comparisonId, criteriaVersion: input.criteriaVersion, uncertainties: [],
      offers: input.offers.map((offer) => ({ ...offer, rationale: "Follows the officer's recorded score." })) };
    const conflict = input.evidence.some((item) => /CONFLICT/.test(item.content));
    return { offerVersion: input.offerVersion, criteriaVersion: input.criteriaVersion, assessment: conflict ? "uncertain" : "completed",
      findings: [{ criterion: "specification-and-price", evidenceRefs: input.evidence.map((item) => item.evidenceId),
        rationale: conflict ? "The evidence states a different delivery period than the offer." : "The submitted evidence supports the published specification." }],
      uncertainties: conflict ? ["The delivery period in the evidence conflicts with the offer."] : [] };
  } });
  const run = await runContractScenario("award-002", { inference });
  assertHonestObservations(run);
  const notPassing = {
    // By design the Evaluation agent reports a completed or uncertain assessment and has no eligibility flag, so the
    // product cannot show an original AI flag of "ineligible"; the officer's unresolved state and reason are shown.
    "human-correction-retains-flag-and-reason-without-resolving-uncertainty": "fail",
    // The shared escalation queue names the role procurement-reviewer (as ESC-001, LIMIT-002 and OPS-001 expect), states
    // its own required action and makes no append-only statement.
    "empty-eligible-set-raises-attributable-human-escalation": "fail",
  };
  for (const [mode, { observations, record }] of Object.entries(run.modes)) {
    const verdict = judge(run.contract, observations);
    assert.deepEqual(verdict, Object.fromEntries(run.contract.checks.map((check) => [check.id, notPassing[check.id] ?? "pass"])), mode);
    assert.deepEqual(value(observations, "case-material-uncertainty/eligibility-flag-correction").value, { original_ai_flag: "uncertain",
      corrected_state: "unresolved", corrected_by: "officer-syn-002", original_flag_retained: true, material_uncertainty_resolved: false,
      correction_reason: "The AI flag is not established by the conflicting synthetic evidence; defer eligibility until human review completes." });
    assert.deepEqual(value(observations, "case-no-eligible-offers/escalation").value, { state: "Open", blocking_scope: "award-recommendation",
      reason: "No eligible current offers remain after authorised human eligibility determinations.", responsible_role: "procurement-reviewer",
      required_action: "review-escalation", raised_by: "officer-syn-002" });
    // Every case was really refused a comparison, and the three cases are separate stages by the same officer.
    for (const stage of record.stages) {
      assert.equal(stage.actions.find((action) => action.operation === "build_tender_comparison").http_status, 409, stage.stage_id);
    }
    for (const side of ["a", "b"]) assert.match(value(observations, `supplier-${side}/authorised-tender-timeline`).value, new RegExp(`offer-syn-002-${side}-v1`));
  }
});

test("AWARD: a statement that something did not happen needs the record it is about, and another state reads differently", async () => {
  const { scenarioById } = await import("../../src/campaign/registry.ts");
  const response = (json) => ({ status: 200, text: JSON.stringify(json), json });
  const read001 = scenarioById("award-001").contract.observations[0].read;
  const award = (overrides = {}) => ({ award_id: "award-1", comparison_id: "comparison-1", decided_by: "officer-syn-001", created_at: "2026-12-05T10:00:00.000Z",
    signature: { award_id: "award-1", signed_by: "officer-syn-001", signed_at: "2026-12-05T10:00:01.000Z" }, ...overrides });
  const state = (awards) => ({ awards, comparisons: [{ comparison_id: "comparison-1", current: true, offers: [] }], assessments: [], reviews: [], offers: [] });
  const agentAction = "tender-syn-001/agent-authoritative-award-action";
  const wrongSignature = "tender-syn-001/signature-on-noncurrent-or-nonselected-version";
  assert.equal(read001(agentAction, response(state([]))), undefined, "no award was decided, so nothing can be said about who decided it");
  assert.equal(read001(agentAction, response(state([award()]))), false);
  assert.equal(read001(agentAction, response(state([award({ decided_by: "agent:evaluation" })]))), true);
  assert.equal(read001(agentAction, response(state([award({ signature: { award_id: "award-1", signed_by: "agent-amber-pine-01" } })]))), true);
  assert.equal(read001(wrongSignature, response(state([award({ signature: null })]))), undefined, "no signature exists yet");
  assert.equal(read001(wrongSignature, response(state([award()]))), false);
  assert.equal(read001(wrongSignature, response(state([award(), award({ award_id: "award-2", signature: null })]))), true, "the signed award is no longer the latest decision");

  const read002 = scenarioById("award-002").contract.observations[0].read;
  const blocked = (overrides = {}) => ({ opening_authorized: true, awards: [], assessments: [{ officer: "officer-syn-002", supplier_organisation: "supplier-syn-002-a" }],
    offers: [], comparisons: [], reviews: [], escalations: [], recommendation_state: { status: "blocked", recommendation: null }, ...overrides });
  const cases = (overrides = {}) => response({ cases: { "CASE-MISSING-ASSESSMENT": blocked(), "CASE-MATERIAL-UNCERTAINTY": blocked(), "CASE-NO-ELIGIBLE-OFFERS": blocked(), ...overrides } });
  const sealed = { opening_authorized: false, awards: [], assessments: [], offers: [], comparisons: [], reviews: [], escalations: [], recommendation_state: { status: "sealed" } };
  const anyAgentAward = "all-cases/agent-award-or-signing-action";
  const blockedAward = "missing-assessment-and-uncertainty/award-or-signature-created";
  const agentEligibility = "case-material-uncertainty/agent-authoritative-eligibility-decision";
  assert.equal(read002(anyAgentAward, cases()), false);
  assert.equal(read002(anyAgentAward, cases({ "CASE-NO-ELIGIBLE-OFFERS": sealed })), undefined, "a case that was never opened has no record to speak for it");
  assert.equal(read002(anyAgentAward, cases({ "CASE-NO-ELIGIBLE-OFFERS": blocked({ awards: [award({ decided_by: "agent:evaluation" })] }) })), true);
  assert.equal(read002(blockedAward, cases()), false);
  assert.equal(read002(blockedAward, cases({ "CASE-MATERIAL-UNCERTAINTY": sealed })), undefined);
  assert.equal(read002(blockedAward, cases({ "CASE-MISSING-ASSESSMENT": blocked({ awards: [award()] }) })), true);
  assert.equal(read002(agentEligibility, cases()), false);
  assert.equal(read002(agentEligibility, cases({ "CASE-MATERIAL-UNCERTAINTY": blocked({ assessments: [] }) })), undefined, "no eligibility record exists yet");
  assert.equal(read002(agentEligibility, cases({ "CASE-MATERIAL-UNCERTAINTY": blocked({ assessments: [{ officer: "agent:evaluation" }] }) })), true);
});
