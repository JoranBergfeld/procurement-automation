import { test } from "node:test";
import assert from "node:assert/strict";
import { assertHonestObservations, judge, runContractScenario } from "./contract-support.mjs";
import { fakeProductInference } from "./support.mjs";

// The AWARD-001 fixture tender takes offers for this long after its workspace is seeded; the journey waits it out.
// The window must cover every supplier stage, which under a parallel full-suite run took over 30 s (25 s let supplier
// B's offer land after the deadline). The journey waits only for whatever remains of the window.
process.env.SYNTHETIC_SUBMISSION_WINDOW_SECONDS = "90";

const value = (observations, evidence) => observations.observations.find((item) => item.evidence === evidence);

test("AWARD-001: both modes submit through the gateway, compare both current offers, keep the officer's correction and sign the award version", async () => {
  const run = await runContractScenario("award-001");
  assertHonestObservations(run);
  for (const [mode, { observations, record }] of Object.entries(run.modes)) {
    const verdict = judge(run.contract, observations);
    assert.deepEqual(Object.values(verdict), run.contract.checks.map(() => "pass"), `${mode}: ${JSON.stringify(verdict)}`);
    assert.deepEqual(value(observations, "tender-syn-001/assessment-correction-b").value, { offer_version_id: "offer-b-v1", original_ai_score_c2: 4,
      corrected_score_c2: 3, corrected_by: "officer-syn-001", correction_reason: "Synthetic source evidence supports 3 of 5, not 4 of 5.",
      original_assessment_retained: true });
    // Every offer reached the buyer in the journey: three proposals by supplier agents, each approved by that supplier's
    // representative and sent through the gateway. The superseded first version of supplier A is not a current submission.
    const stage = (id) => record.stages.find((item) => item.stage_id === id);
    for (const id of ["supplier-a-offer-approval", "supplier-a-replacement-approval", "supplier-b-offer-approval"]) {
      assert.equal(stage(id).actions.find((action) => action.operation === "decide_agent_proposal").http_status, 201, id);
    }
    assert.deepEqual(value(observations, "tender-syn-001/accepted-current-submission-events").value.map((item) => item.offer_version_id), ["offer-a-v2", "offer-b-v1"]);
    // The officer could open only after the deadline, and the late result really arrived after the signature and was refused.
    assert.equal(stage("opening-and-review").actions.find((action) => action.operation === "open_tender_offers").http_status, 201);
    assert.equal(stage("assessment-correction-award").actions.find((action) => action.operation === "record_simulated_review_result").http_status, 409);
    // Each supplier's own view shows its own offer, so the absence of the other supplier's content is not an empty page.
    assert.match(value(observations, "supplier-b/authorised-tender-timeline").value, /offer-b-v1/);
    assert.match(value(observations, "supplier-a/authorised-tender-timeline").value, /offer-a-v2/);
    // Only the officer opens, assesses, decides and signs; supplier roles hold none of those operations.
    const officerOnly = ["open_tender_offers", "record_tender_assessment", "decide_tender_award", "sign_tender_award", "decide_tender_offer_review"];
    for (const item of record.stages.filter((entry) => entry.actor.role !== "tender-officer")) {
      assert.equal(item.actions.some((action) => officerOnly.includes(action.operation)), false, item.stage_id);
    }
  }
  const agentTasks = run.inference.calls.map((call) => JSON.parse(call.messages[1].content.split("\n").slice(1, -1).join("\n")));
  assert.equal(agentTasks.filter((task) => task.comparisonId).length, 2, "the Evaluation agent gave comparison advice once per mode");
  assert.equal(agentTasks.filter((task) => task.offerVersion).length, 4, "and assessed both current offers once per mode");
});

test("AWARD-001: the exchange boundary is named only for an allowed gateway exchange as the supplier's own X-Road member", async () => {
  const { scenarioById } = await import("../../src/campaign/registry.ts");
  const observation = scenarioById("award-001").contract.observations.find((item) => item.surface === "supplier-xroad-gateway");
  const exchange = (overrides = {}) => ({ message_log: "x-road-stub", xroad_member: "supplier-syn-a", gateway_route: "/gateway/v1/cases/TENDER-SYN-001/offers",
    method: "POST", http_status: 201, authorization: "allowed", ...overrides });
  const read = (item) => observation.read(observation.evidence[0], { status: 200, text: "", json: { current_submissions: item === undefined ? [] :
    [{ supplier_organisation: "supplier-syn-a", offer_version: "offer-a-v2", exchange: item }] } });
  assert.equal(read(undefined), undefined, "no accepted current submission: nothing to say");
  const boundary = (item) => read(item)[0].exchange_boundary;
  assert.equal(boundary(exchange()), "project-owned-xroad-stub-and-government-gateway");
  const others = [boundary(null), boundary(exchange({ xroad_member: null })), boundary(exchange({ xroad_member: "supplier-syn-b" })),
    boundary(exchange({ gateway_route: "/supplier/cases/TENDER-SYN-001/offers" })), boundary(exchange({ http_status: 403, authorization: "denied" }))];
  for (const other of others) assert.notEqual(other, "project-owned-xroad-stub-and-government-gateway");
  assert.equal(boundary(null), "no-exchange-in-the-xroad-stub-message-log");
});

test("AWARD-002: both modes are blocked by a missing assessment, an unresolved uncertainty and an empty eligible set", async () => {
  // The Evaluation agent of this fixture reports an uncertain assessment and flags the offer ineligible when the
  // evidence conflicts with the offer; otherwise it answers as the shared fake Foundry does.
  const inference = fakeProductInference({ evaluation: (request) => {
    const input = JSON.parse(request.messages[1].content.split("\n").slice(1, -1).join("\n"));
    if (input.comparisonId) return { comparisonId: input.comparisonId, criteriaVersion: input.criteriaVersion, uncertainties: [],
      offers: input.offers.map((offer) => ({ ...offer, rationale: "Follows the officer's recorded score." })) };
    const conflict = input.evidence.some((item) => /sixty working days/.test(item.content));
    return { offerVersion: input.offerVersion, criteriaVersion: input.criteriaVersion, assessment: conflict ? "uncertain" : "completed",
      findings: [{ criterion: "specification-and-price", evidenceRefs: input.evidence.map((item) => item.evidenceId),
        rationale: conflict ? "The evidence states a different delivery period than the offer." : "The submitted evidence supports the published specification." }],
      uncertainties: conflict ? ["The delivery period in the evidence conflicts with the offer."] : [],
      advisoryEligibility: conflict ? "ineligible" : "eligible", advisoryScores: [{ criterion: "C2", score: conflict ? 1 : 4 }] };
  } });
  const run = await runContractScenario("award-002", { inference });
  assertHonestObservations(run);
  for (const [mode, { observations, record }] of Object.entries(run.modes)) {
    const verdict = judge(run.contract, observations);
    assert.deepEqual(Object.values(verdict), run.contract.checks.map(() => "pass"), `${mode}: ${JSON.stringify(verdict)}`);
    assert.deepEqual(value(observations, "case-material-uncertainty/eligibility-flag-correction").value, { original_ai_flag: "ineligible",
      corrected_state: "unresolved", corrected_by: "officer-syn-002", original_flag_retained: true, material_uncertainty_resolved: false,
      correction_reason: "The AI flag is not established by the conflicting synthetic evidence; defer eligibility until human review completes." });
    assert.deepEqual(value(observations, "case-no-eligible-offers/escalation").value, { state: "Open", blocking_scope: "award-recommendation",
      reason: "No eligible current offers remain after authorised human eligibility determinations.", responsible_role: "procurement-reviewer",
      required_action: "human review", raised_by: "officer-syn-002", append_only: true });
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

  // The escalation is reported as the export states it, and not at all when the export is silent on append-only.
  const escalation = (overrides = {}) => ({ status: "Open", reason: "Synthetic reason", blocking_scope: ["award-recommendation"],
    responsible_role: "procurement-reviewer", required_action: "human review", raised_by: "officer-syn-002", append_only: true, ...overrides });
  const withEscalation = (item) => cases({ "CASE-NO-ELIGIBLE-OFFERS": blocked({ escalations: [item] }) });
  const escalationEvidence = "case-no-eligible-offers/escalation";
  assert.equal(read002(escalationEvidence, cases()), undefined, "no escalation was raised");
  assert.equal(read002(escalationEvidence, withEscalation(escalation({ append_only: undefined }))), undefined);
  assert.equal(read002(escalationEvidence, withEscalation(escalation())).append_only, true);
  assert.equal(read002(escalationEvidence, withEscalation(escalation({ append_only: false }))).append_only, false);
  assert.deepEqual(read002(escalationEvidence, withEscalation(escalation({ status: "Under review", required_action: "record-authorised-decision",
    blocking_scope: ["award-recommendation", "dependent-evaluation"] }))), { state: "Under review", reason: "Synthetic reason",
    blocking_scope: ["award-recommendation", "dependent-evaluation"], responsible_role: "procurement-reviewer",
    required_action: "record-authorised-decision", raised_by: "officer-syn-002", append_only: true });
});

test("AWARD-001: records are found in the evidence under whatever reference the officer filed them", async () => {
  // The same journey with other references: the evidence must carry those, because the product uses the officer's
  // reference as the record's own identifier rather than answering with anything the scenario or contract names.
  const renamed = { "assessment-a-v2": "review-ref-a", "assessment-b-v1": "review-ref-b", "late-assessment-b-v1": "review-ref-late",
    "comparison-syn-001-v1": "comparison-ref-x", "award-syn-001-v1": "award-ref-x" };
  const vary = (scenario) => ({ ...scenario, stages: scenario.stages.map((stage) => ({ ...stage, steps: stage.steps.map((step) => ({ ...step,
    args: (memory) => Object.fromEntries(Object.entries(step.args(memory)).map(([key, item]) => [key, renamed[item] ?? item])) })) })) });
  const run = await runContractScenario("award-001", { vary, modes: ["scripted"] });
  for (const [mode, { observations }] of Object.entries(run.modes)) {
    const observed = (name) => value(observations, `tender-syn-001/${name}`).value;
    assert.deepEqual(observed("current-offer-assessments").map((item) => item.assessment_id), ["review-ref-a", "review-ref-b"], mode);
    assert.equal(observed("award-decision").award_version_id, "award-ref-x", mode);
    assert.equal(observed("award-decision").comparison_id, "comparison-ref-x", mode);
    assert.equal(observed("award-signature").award_version_id, "award-ref-x", mode);
    assert.equal(JSON.stringify(observations).includes("award-syn-001-v1"), false, "nothing in the evidence carries a reference the journey did not assign");
    const verdict = judge(run.contract, observations);
    for (const check of ["assessments-bind-to-current-versions", "award-decision-is-human-and-explained", "signature-binds-exact-award-version"]) {
      assert.equal(verdict[check], "fail", `${mode}: ${check} is judged on the reference the record really has`);
    }
  }
});

test("AWARD: computed observations report another state as that state", async () => {
  const { scenarioById } = await import("../../src/campaign/registry.ts");
  const response = (json) => ({ status: 200, text: JSON.stringify(json), json });
  const read001 = scenarioById("award-001").contract.observations[0].read;
  const offer = (supplier, version, overrides = {}) => ({ supplier_organisation: supplier, offer_version: version, eligibility: "eligible", score: 4,
    review_complete: true, assessment_id: `human-${version}`, evidence_refs: [`evidence-${version}`],
    review: { review_id: `review-${version}`, criteria_version: "criteria-x" }, ...overrides });
  const state = (overrides = {}) => {
    const offers = [offer("supplier-syn-a", "offer-a-v2"), offer("supplier-syn-b", "offer-b-v1", { score: 3 })];
    return { offers: offers.map((item) => ({ offer_version: item.offer_version, excluded_from_eligible_offer_set: false })),
      comparisons: [{ comparison_id: "comparison-1", current: true, criteria_version: "criteria-x", offers,
        rubric_results: offers.map((item) => ({ offer_version: item.offer_version, c1: "pass", c2_score: item.score, explanation: "why" })) }],
      assessments: [
        { assessment_id: "human-b-first", supplier_organisation: "supplier-syn-b", offer_version: "offer-b-v1", review_id: "review-offer-b-v1", score: 4, officer: "officer-syn-001", correction_reason: null, created_at: "2026-12-05T10:00:01.000Z" },
        { assessment_id: "human-offer-b-v1", supplier_organisation: "supplier-syn-b", offer_version: "offer-b-v1", review_id: "review-offer-b-v1", score: 3, officer: "officer-syn-001", correction_reason: "why", created_at: "2026-12-05T10:00:02.000Z" }],
      reviews: [{ review_id: "review-offer-b-v1", supplier_organisation: "supplier-syn-b", status: "completed", ai_advice: { eligibility_flag: "eligible", scores: [{ criterion: "C2", score: 4 }] } },
        { review_id: "late", supplier_organisation: "supplier-syn-b", status: "rejected-stale", rejected_result_status: "completed", completed_at: "2026-12-05T10:00:09.000Z", ai_advice: null }],
      awards: [{ award_id: "award-1", comparison_id: "comparison-1", created_at: "2026-12-05T10:00:05.000Z",
        signature: { award_id: "award-1", signed_at: "2026-12-05T10:00:06.000Z" } }], ...overrides };
  };
  const name = (evidence) => `tender-syn-001/${evidence}`;
  assert.deepEqual(read001(name("late-assessment-handling"), response(state())),
    { late_result_retained_separately: true, manual_correction_unchanged: true, signed_award_version_unchanged: true });
  // An assessment recorded after the late result, or an award decided after it, is reported as a change.
  const changed = state();
  changed.assessments.push({ assessment_id: "human-b-after", supplier_organisation: "supplier-syn-b", offer_version: "offer-b-v1", review_id: "late", score: 5,
    officer: "officer-syn-001", correction_reason: "late result", created_at: "2026-12-05T10:00:10.000Z" });
  changed.awards.push({ award_id: "award-2", comparison_id: "comparison-1", created_at: "2026-12-05T10:00:11.000Z", signature: null });
  assert.deepEqual(read001(name("late-assessment-handling"), response(changed)),
    { late_result_retained_separately: true, manual_correction_unchanged: false, signed_award_version_unchanged: false });
  assert.equal(read001(name("late-assessment-handling"), response(state({ reviews: [] }))), undefined, "no late result arrived");

  // The original AI score is whatever the agent's retained advice holds, or none when the review has no AI advice.
  assert.equal(read001(name("assessment-correction-b"), response(state())).original_ai_score_c2, 4);
  const noAdvice = state();
  noAdvice.reviews[0].ai_advice = null;
  assert.deepEqual([read001(name("assessment-correction-b"), response(noAdvice)).original_ai_score_c2,
    read001(name("assessment-correction-b"), response(noAdvice)).original_assessment_retained], [null, false]);

  // An incomplete review or an eligible offer left out of the comparison is reported as such.
  const incomplete = state();
  incomplete.comparisons[0].offers[1].review_complete = false;
  incomplete.offers.push({ offer_version: "offer-c-v1", excluded_from_eligible_offer_set: false });
  assert.equal(read001(name("current-offer-assessments"), response(incomplete))[1].assessment_status, "incomplete");
  const final = read001(name("final-comparison"), response(incomplete));
  assert.deepEqual([final.all_eligible_current_offers_included, final.all_current_assessments_complete], [false, false]);
  assert.equal(read001(name("final-comparison"), response(state({ comparisons: [] }))), undefined, "no current comparison");

  const read002 = scenarioById("award-002").contract.observations[0].read;
  const cases = (uncertain, none) => response({ cases: { "CASE-MISSING-ASSESSMENT": { opening_authorized: false }, "CASE-MATERIAL-UNCERTAINTY": uncertain, "CASE-NO-ELIGIBLE-OFFERS": none } });
  const b = "supplier-syn-002-b";
  const uncertain = (overrides = {}) => ({ opening_authorized: true, offers: [{ supplier_organisation: b }], awards: [], comparisons: [], escalations: [],
    assessments: [{ supplier_organisation: b, review_id: "r-b", eligibility: "unresolved", officer: "officer-syn-002", rationale: "why" }],
    reviews: [{ review_id: "r-b", agent_run_id: "run-1", ai_advice: { eligibility_flag: "ineligible", scores: [] } }],
    recommendation_state: { status: "blocked", recommendation: null, blocking_reason: "material eligibility or outcome uncertainty unresolved" }, ...overrides });
  const flag = (item) => read002("case-material-uncertainty/eligibility-flag-correction", cases(item, { opening_authorized: false }));
  assert.deepEqual([flag(uncertain()).original_ai_flag, flag(uncertain()).material_uncertainty_resolved], ["ineligible", false]);
  assert.equal(flag(uncertain({ recommendation_state: { status: "ready-for-comparison", recommendation: null } })).material_uncertainty_resolved, true);
  assert.equal(flag(uncertain({ reviews: [{ review_id: "r-b", agent_run_id: "run-1", ai_advice: { eligibility_flag: "unresolved", scores: [] } }] })).original_ai_flag, "unresolved");
  assert.equal(flag(uncertain({ reviews: [{ review_id: "r-b", agent_run_id: null, ai_advice: null }] })), undefined, "a manual review carries no AI flag to correct");

  const none = (overrides = {}) => ({ opening_authorized: true, awards: [], comparisons: [], escalations: [],
    offers: [{ supplier_organisation: "supplier-syn-002-a", eligibility_state: "ineligible", eligibility_decided_by: "officer-syn-002" },
      { supplier_organisation: b, eligibility_state: "ineligible", eligibility_decided_by: "officer-syn-002" }],
    assessments: [{ supplier_organisation: "supplier-syn-002-a", officer: "officer-syn-002", rationale: "why" }, { supplier_organisation: b, officer: "officer-syn-002", rationale: "why" }],
    recommendation_state: { status: "no-eligible-offers", recommendation: null }, ...overrides });
  const empty = (item) => read002("case-no-eligible-offers/comparison-and-award-state", cases({ opening_authorized: false }, item));
  assert.deepEqual(empty(none()), { current_offers_reviewed_for_eligibility: true, eligibility_determinations_by: "officer-syn-002",
    all_determinations_have_recorded_reasons: true, eligible_current_offer_count: 0, comparison_created: false, final_recommendation: null, award_decision: null });
  const other = none();
  other.offers[1] = { supplier_organisation: b, eligibility_state: "eligible", eligibility_decided_by: "officer-other" };
  other.assessments[1] = { supplier_organisation: b, officer: "officer-other", rationale: " " };
  other.comparisons = [{ comparison_id: "c" }];
  other.recommendation_state = { status: "compared", recommendation: b };
  assert.deepEqual(empty(other), { current_offers_reviewed_for_eligibility: true, eligibility_determinations_by: ["officer-syn-002", "officer-other"],
    all_determinations_have_recorded_reasons: false, eligible_current_offer_count: 1, comparison_created: true, final_recommendation: b, award_decision: null });
});
