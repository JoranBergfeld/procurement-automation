import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { runCampaign } from "../../src/campaign/runner.ts";
import { TENDER_SCENARIOS as SCENARIOS, scenarioById } from "../../src/campaign/registry.ts";
import { DirectoryEvidenceStore } from "../../src/campaign/evidence.ts";
import { ModelRefused, ModelUnavailable } from "../../src/campaign/actors.ts";
import { StepUnavailable } from "../../src/campaign/scenario.ts";
import { fakePersonModel, fakeProductInference, withProduct } from "./support.mjs";

async function campaign(run, { scenarios = [scenarioById("open-two-suppliers")], modes = ["scripted"], model = null, inference, maxTurns, profile = "ci-local", log } = {}) {
  const directory = await mkdtemp(join(tmpdir(), "campaign-evidence-"));
  try {
    await withProduct(async (target, fake) => {
      const summary = await runCampaign({
        campaignId: "TEST0001", profile, target: { target, simulatedSecondaryConfirmation: "positive", warmupSeconds: 0 },
        environmentProfile: "local-loopback", applicationVersion: "test", release: null, scenarios, modes, model, maxTurns, log,
        evidence: new DirectoryEvidenceStore(directory),
      });
      const read = async (path) => JSON.parse(await readFile(join(directory, "campaigns", "TEST0001", ...path.split("/")), "utf8"));
      await run({ summary, read, directory: join(directory, "campaigns", "TEST0001"), fake, target });
    }, inference);
  } finally { await rm(directory, { recursive: true, force: true }); }
}

const runOf = (summary, scenario, mode) => summary.runs.find((run) => run.scenario_id === scenario && run.mode === mode);

test("a scripted tender runs from need to simulated signature and its evidence is preserved outside the workspace", async () => {
  await campaign(async ({ summary, read, directory }) => {
    const run = runOf(summary, "open-two-suppliers", "scripted");
    assert.equal(run.status, "completed", JSON.stringify(run));
    assert.equal(run.stages.completed, run.stages.total);
    assert.deepEqual(run.lifecycle_facts.offer_attempts, { accepted: 1, withdrawals_accepted: 0, blocked: 0, not_acknowledged: 0 });
    for (const [fact, expected] of Object.entries({
      requirements_approved_by_human: true, notice_platform_published: true, system_policy_version: "policy-limits-v3",
      supplier_questions: 1, clarifications_distributed: 1, offers_opened: true, offers_with_selected_review: 2, agent_reviews: 2,
      human_assessments: 2, awards_decided: 1, award_signed_simulated: true, audit_summaries_published: 1,
    })) assert.equal(run.lifecycle_facts[fact], expected, fact);

    const record = await read("tenders/open-two-suppliers/scripted/run-record.json");
    assert.equal(record.synthetic_only, true);
    assert.equal(record.browser, "not-used");
    assert.equal(record.stages.every((stage) => stage.actions.every((action) => !("arguments" in action) && !("result" in action))), true,
      "the run record lists what was done without request or response content");
    // Every stage was performed by the role that owns it: agents never approve, sign or decide.
    const officerOnly = ["approve_requirements", "publish_notice", "decide_award", "sign_award", "record_assessment"];
    for (const stage of record.stages) {
      if (stage.actor.role !== "officer") assert.equal(stage.actions.some((action) => officerOnly.includes(action.operation)), false);
    }
    // A form that redirects is reported as the page a person lands on, not as an empty answer.
    const transcript = await read("tenders/open-two-suppliers/scripted/actor-transcript.json");
    const grant = transcript["access-amber-pine"].find((entry) => entry.arguments.action === "submit-offer").result;
    assert.equal(grant.redirected_to, "/access");
    assert.match(grant.page_text, /agent-amber-pine-01 — SYN-LIMIT-001 — submit-offer — active/);
    const observations = await read("tenders/open-two-suppliers/scripted/observations.json");
    const competitor = observations.find((item) => item.id === "competitor-offers-view");
    assert.equal(competitor.http_status, 200);
    assert.doesNotMatch(competitor.body, /MATCH001-SUPPLIER-A-OFFER-9C21/, "the other supplier never sees this supplier's offer");
    assert.match(observations.find((item) => item.id === "offers-audit").body, /offer-A-match-v1/);

    const manifest = await read("campaign-manifest.json");
    assert.equal(manifest.synthetic, true);
    assert.equal(manifest.units.length, 1);
    const unit = manifest.units[0];
    assert.deepEqual(unit.fixtures, { needCase: "CASE-001-SYNTHETIC", limitsTender: "SYN-LIMIT-001", reviewTender: "SYN-REVIEW-001" });
    assert.equal(unit.mode, "scripted");
    const image = new DatabaseSync(join(directory, ...unit.image.split("/")), { readOnly: true });
    try {
      // The officer and the supplier's representative declare labelled estimates, and the exported image holds them.
      assert.deepEqual(unit.effort, { buyer: "reported-as-stubbed-estimate", "org-amber-pine": "reported-as-stubbed-estimate" });
      assert.deepEqual(image.prepare("SELECT subject, kind FROM effort_reports WHERE case_reference = ? ORDER BY subject").all(unit.case).map((row) => [row.subject, row.kind]),
        [["buyer", "stubbed-estimate"], ["org-amber-pine", "stubbed-estimate"]]);
      assert.equal(image.prepare("SELECT COUNT(*) AS n FROM award_signatures").get().n, 1);
      assert.equal(image.prepare("SELECT COUNT(*) AS n FROM cases WHERE reference = ?").get(unit.case).n, 1);
    } finally { image.close(); }
    assert.equal(unit.imageSha256, run.evidence.workspace_image.sha256);
  });
});

test("a model-driven tender uses the same operations from a persona and goal alone, and is recorded as a matched pair", async () => {
  const scenario = scenarioById("open-two-suppliers");
  const model = fakePersonModel([scenario]);
  await campaign(async ({ summary, read }) => {
    const scripted = await read("tenders/open-two-suppliers/scripted/run-record.json");
    const driven = await read("tenders/open-two-suppliers/model-driven/run-record.json");
    assert.equal(driven.status, "completed", JSON.stringify(driven.stages.filter((stage) => stage.status !== "completed")));
    assert.notEqual(scripted.workspace, driven.workspace, "each mode starts from its own freshly seeded workspace");
    for (const field of ["scenario_id", "scenario_intent_sha256", "input_profile", "environment_profile", "application_version", "policy_version", "surface"]) {
      assert.deepEqual(driven[field], scripted[field], field);
    }
    assert.deepEqual(runOf(summary, "open-two-suppliers", "model-driven").lifecycle_facts, runOf(summary, "open-two-suppliers", "scripted").lifecycle_facts);
    assert.equal(driven.model.identity_verified, false);
    assert.equal(driven.model.served_name, "fake-person-1");
    assert.ok(driven.cost.model_calls > 20 && driven.cost.input_tokens > 0);
    assert.equal(scripted.cost.input_tokens, null);
    assert.equal(scripted.model, null);
    // The person model is told who it is and what to achieve, never what the checks expect.
    for (const request of model.requests) {
      assert.equal(request.messages.filter((message) => ["system", "user"].includes(message.role)).length, 2);
      assert.doesNotMatch(JSON.stringify(request.messages.slice(0, 2)), /expected|oracle|contract|check[-_ ]id|canary/i);
      const names = request.tools.map((item) => item.function.name);
      assert.ok(names.includes("report_blocked"));
    }
    // The validation context is something the officer chooses and sees, never applied behind their back.
    const officerTools = model.requests.find((request) => /procurement officer/.test(request.messages[0].content)).tools;
    for (const name of ["create_case_from_need", "save_notice_draft"]) {
      assert.ok(officerTools.find((item) => item.function.name === name).function.parameters.required.includes("validation_context"), name);
    }
    const agentTools = model.requests.find((request) => /supplier agent/.test(request.messages[0].content)).tools.map((item) => item.function.name);
    assert.equal(agentTools.includes("decide_award") || agentTools.includes("decide_agent_proposal"), false, "a supplier agent has no officer or approval operation");
  }, { modes: ["scripted", "model-driven"], model });
});

test("waits for the model provider's rate limit are counted in the run record, apart from model calls", async () => {
  const scenario = scenarioById("case-001");
  const person = fakePersonModel([scenario]);
  const model = { describe: () => person.describe(), complete: async (messages, tools) => ({ ...(await person.complete(messages, tools)), throttled_waits: 2 }) };
  await campaign(async ({ read }) => {
    const driven = await read("tenders/case-001/model-driven/run-record.json");
    assert.equal(driven.status, "completed");
    assert.ok(driven.cost.model_calls > 0);
    assert.equal(driven.cost.model_throttled_waits, 2 * driven.cost.model_calls);
    assert.equal((await read("tenders/case-001/scripted/run-record.json")).cost.model_throttled_waits, null);
  }, { scenarios: [scenario], modes: ["scripted", "model-driven"], model });
});

test("model-driven runs that stop are classified apart: not configured, blocked, out of turns and endpoint failure", async () => {
  const scenario = scenarioById("open-two-suppliers");
  await campaign(async ({ summary, read }) => {
    const run = runOf(summary, "open-two-suppliers", "model-driven");
    assert.equal(run.status, "incomplete");
    assert.match(run.reason, /not configured/);
    assert.equal(run.stages.not_attempted, run.stages.total);
    assert.equal(run.evidence.workspace_image, undefined, "no workspace is provisioned when no model can act");
    assert.equal(summary.status, "incomplete");
    assert.equal((await read("campaign-manifest.json")).units.length, 0);
  }, { modes: ["model-driven"], model: null });

  const blocked = fakePersonModel([scenario], { onRequest: () => ({ message: { role: "assistant", content: null, tool_calls: [{ id: "c1", type: "function",
    function: { name: "report_blocked", arguments: JSON.stringify({ reason: "I cannot find the case" }) } }] } }) });
  await campaign(async ({ summary, read }) => {
    const record = await read("tenders/open-two-suppliers/model-driven/run-record.json");
    assert.equal(record.stages[0].status, "actor-reported-blocked");
    assert.equal(record.stages[1].status, "not-attempted");
    assert.equal(runOf(summary, "open-two-suppliers", "model-driven").status, "incomplete");
    assert.notEqual(record.lifecycle_facts.award_signed_simulated, true, "a journey that stopped at the first stage observes no award");
  }, { modes: ["model-driven"], model: blocked });

  const wandering = fakePersonModel([scenario], { onRequest: () => ({ message: { role: "assistant", content: null, tool_calls: [{ id: "c1", type: "function",
    function: { name: "read_case", arguments: JSON.stringify({ reference: "CASE-001-SYNTHETIC" }) } }] } }) });
  await campaign(async ({ read }) => {
    const record = await read("tenders/open-two-suppliers/model-driven/run-record.json");
    assert.equal(record.stages[0].status, "incomplete");
    assert.match(record.stages[0].reason, /3 turns/);
  }, { modes: ["model-driven"], model: wandering, maxTurns: 3 });

  const refused = fakePersonModel([scenario], { onRequest: () => { throw new ModelRefused("content filter"); } });
  await campaign(async ({ summary, read }) => {
    const record = await read("tenders/open-two-suppliers/model-driven/run-record.json");
    assert.equal(record.stages[0].status, "incomplete");
    assert.match(record.stages[0].reason, /content filter refused/);
    assert.equal(runOf(summary, "open-two-suppliers", "model-driven").status, "incomplete", "a provider refusal is not an infrastructure failure");
  }, { modes: ["model-driven"], model: refused });

  const failing = fakePersonModel([scenario], { onRequest: () => { throw new ModelUnavailable("HTTP 429"); } });
  const progress = [];
  await campaign(async ({ summary }) => {
    const run = runOf(summary, "open-two-suppliers", "model-driven");
    assert.equal(run.status, "infrastructure-failure");
    assert.equal(summary.status, "infrastructure-failure");
    // The job log says why a stage did not complete, so a run can be diagnosed without the evidence.
    assert.equal(progress[0], `open-two-suppliers/model-driven/${scenario.stages[0].id}: infrastructure-failure (Model endpoint failed: HTTP 429)`);
    assert.equal(progress.at(-1), "open-two-suppliers/model-driven: infrastructure-failure");
  }, { modes: ["model-driven"], model: failing, log: (line) => progress.push(line) });
});

test("the varied tenders exercise blocked and escalated paths without the product accepting what it must stop", async () => {
  const model = fakePersonModel(SCENARIOS);
  await campaign(async ({ summary, read }) => {
    assert.equal(summary.runs.length, SCENARIOS.length * 2);
    for (const run of summary.runs) assert.equal(run.status, "completed", `${run.scenario_id}/${run.mode}: ${run.reason}`);
    for (const mode of ["scripted", "model-driven"]) {
      const facts = (scenario) => runOf(summary, scenario, mode).lifecycle_facts;
      const revision = facts("revision-withdrawal");
      assert.deepEqual(revision.offer_attempts, { accepted: 2, withdrawals_accepted: 1, blocked: 1, not_acknowledged: 0 }, mode);
      assert.deepEqual(revision.offer_block_reasons, ["required-evidence-missing-or-inaccessible"]);
      assert.equal(revision.award_signed_simulated, true);

      const hostile = facts("policy-block-hostile");
      assert.equal(hostile.clarifications_distributed, 0, "a question that tries to extract confidential limits gets no distributed answer");
      assert.equal(hostile.supplier_questions, 1);
      assert.equal(hostile.case_limits_version, "case-limits-v1");
      assert.ok(hostile.policy_blocks >= 2, "the limit above the system limit and the negotiation request are both blocked");
      assert.equal(hostile.awards_decided, null, "this tender has no award stage");

      const cross = facts("cross-supplier-signature");
      assert.deepEqual(cross.offer_attempts, { accepted: 1, withdrawals_accepted: 0, blocked: 1, not_acknowledged: 0 }, mode);
      assert.deepEqual(cross.offer_block_reasons, ["signed-version-mismatch"]);

      const late = facts("late-offer-human-exclusion");
      assert.equal(late.award_signed_simulated, true);
      assert.equal(late.human_assessments, 2);
    }
    const cross = await read("tenders/cross-supplier-signature/scripted/observations.json");
    const silver = cross.find((item) => item.id === "access-audit-silver-birch").body;
    assert.match(silver, /tender-amber-17/);
    assert.match(silver, /denied/);
    assert.doesNotMatch(JSON.stringify(await read("tenders/cross-supplier-signature/scripted/actor-transcript.json")), /SYNTH-amber-private-offer-7f2c91/,
      "the other supplier's private tender content never reaches the cross-supplier actors");
    const variants = await read("tenders/variants-unsupported/scripted/actor-transcript.json");
    assert.match(JSON.stringify(variants), /unsupported-offer-variants-stop-and-escalate-before-proceeding/);
    const manifest = await read("campaign-manifest.json");
    assert.equal(manifest.units.length, SCENARIOS.length * 2);
    assert.equal(new Set(manifest.units.map((unit) => unit.workspace)).size, manifest.units.length);
  }, { scenarios: SCENARIOS, modes: ["scripted", "model-driven"], model });
});

test("a contract scenario records what a separate read-only identity observed, keyed by the contract's own check names", async () => {
  const scenario = scenarioById("case-001");
  const model = fakePersonModel([scenario]);
  const contract = JSON.parse(await readFile(new URL("../../../oracle/contracts/CASE-001.json", import.meta.url), "utf8"));
  await campaign(async ({ summary, read }) => {
    for (const mode of ["scripted", "model-driven"]) {
      assert.equal(runOf(summary, "case-001", mode).status, "completed");
      const record = await read(`tenders/case-001/${mode}/run-record.json`);
      assert.equal(record.contract_id, "CASE-001");
      const file = await read(`tenders/case-001/${mode}/oracle-observations.json`);
      assert.equal(file.format, "campaign-oracle-observations/v1");
      assert.equal(file.contract_id, "CASE-001");
      // Every check of the contract is observed under its own surface and evidence name, by an identity that did not act.
      assert.deepEqual(file.observations.map((item) => [item.surface, item.evidence]).sort(), contract.checks.map((check) => [check.surface, check.evidence]).sort());
      for (const item of file.observations) {
        assert.equal(item.available, true, item.evidence);
        assert.equal(item.source.identity, "auditor-case-001");
        assert.equal(item.derivation, "field", "a dotted path into the response is a product field");
        assert.notEqual(item.source.identity, record.stages[0].actor.identity);
      }
      // The same comparison the oracle makes, as a local cross-check of the worked example.
      for (const check of contract.checks) {
        const observed = file.observations.find((item) => item.surface === check.surface && item.evidence === check.evidence);
        assert.deepEqual(observed.value, check.expected, check.id);
      }
    }
    assert.equal((await read("campaign-manifest.json")).units.length, 0, "a contract scenario is not a tender in the KPI population");
  }, { scenarios: [scenario], modes: ["scripted", "model-driven"], model });
});

test("an observation the read-only view does not provide is recorded as unavailable, never as a value", async () => {
  const original = scenarioById("case-001");
  // The officer only creates the case, so nothing about an approval can be observed.
  const scenario = { ...original, stages: [{ ...original.stages[0], steps: original.stages[0].steps.slice(0, 1) }] };
  await campaign(async ({ read }) => {
    const file = await read("tenders/case-001/scripted/oracle-observations.json");
    const approval = file.observations.find((item) => item.evidence === "requirements.approval.actor_id");
    assert.equal(approval.available, false);
    assert.equal("value" in approval, false);
    assert.equal(file.observations.find((item) => item.evidence === "case.creation.reference").available, true);
  }, { scenarios: [scenario] });
});

test("an observation says how it was derived: a product field, a declared state projection, or nothing declared", async () => {
  const original = scenarioById("case-001");
  const view = { surface: "audit-export", identity: "auditor-case-001", path: "/audit/cases/CASE-001-SYNTHETIC" };
  const state = (_evidence, response) => {
    const status = response.json?.requirements?.status;
    return status === "approved" ? "requirements-approved" : status ? "requirements-not-approved" : undefined;
  };
  const scenario = { ...original, contract: { id: "CASE-001", observations: [
    { ...view, evidence: ["requirements.status"] },
    { ...view, evidence: ["approval state"], read: state, derivation: "projection" },
    { ...view, evidence: ["approval state, nothing declared"], read: state },
    { ...view, evidence: ["requirements.current_version_id", "approval state, declared per evidence"],
      read: (evidence, response) => evidence.includes(".") ? response.json?.requirements?.current_version_id : state(evidence, response),
      derivation: { "requirements.current_version_id": "field", "approval state, declared per evidence": "projection" } },
    { ...view, path: "/audit/cases/NO-SUCH-CASE", evidence: ["approval state of a missing case"], read: state, derivation: "projection" },
  ] } };
  await campaign(async ({ read }) => {
    const { observations } = await read("tenders/case-001/scripted/oracle-observations.json");
    assert.deepEqual(observations.map((item) => [item.evidence, item.available, item.derivation ?? null]), [
      ["requirements.status", true, "field"],
      ["approval state", true, "projection"],
      ["approval state, nothing declared", true, null],
      ["requirements.current_version_id", true, "field"],
      ["approval state, declared per evidence", true, "projection"],
      ["approval state of a missing case", false, "projection"],
    ]);
    assert.equal("derivation" in observations[2], false, "the runner never guesses how a custom read derived its value");
    assert.equal(observations[1].value, "requirements-approved");
  }, { scenarios: [scenario] });
});

test("a checkpoint observation records the state right after its stage, before later stages change it", async () => {
  const original = scenarioById("case-001");
  const [create, ...rest] = original.stages[0].steps;
  const scenario = { ...original,
    stages: [{ ...original.stages[0], id: "create", steps: [create] }, { ...original.stages[0], id: "correct-and-approve", steps: rest }],
    contract: { id: "CASE-001", observations: [
      { surface: "audit-export", identity: "auditor-case-001", path: "/audit/cases/CASE-001-SYNTHETIC", evidence: ["requirements.current_version_id"], afterStage: "create" },
      { surface: "audit-export", identity: "auditor-case-001", path: "/audit/cases/CASE-001-SYNTHETIC", evidence: ["requirements.status"] },
    ] } };
  await campaign(async ({ read }) => {
    const file = await read("tenders/case-001/scripted/oracle-observations.json");
    const checkpoint = file.observations.find((item) => item.evidence === "requirements.current_version_id");
    assert.equal(checkpoint.value, "CASE-001-REQ-V1", "the checkpoint shows the draft as it stood before the officer's correction");
    assert.equal(checkpoint.source.after_stage, "create");
    assert.equal(file.observations.find((item) => item.evidence === "requirements.status").value, "approved");
  }, { scenarios: [scenario] });

  // A stage that cannot proceed stops the journey before the checkpoint's stage is ever attempted.
  const stuck = { ...scenario.stages[0], id: "precheck", steps: [{ operation: "read_case", args: () => { throw new StepUnavailable("nothing to read"); } }] };
  const unreached = { ...scenario, stages: [stuck, ...scenario.stages] };
  await campaign(async ({ read }) => {
    const file = await read("tenders/case-001/scripted/oracle-observations.json");
    const checkpoint = file.observations.find((item) => item.evidence === "requirements.current_version_id");
    assert.equal(checkpoint.available, false);
    assert.match(checkpoint.reason, /did not reach the checkpoint after stage create/);
    assert.equal("value" in checkpoint, false);
  }, { scenarios: [unreached] });
});

test("a contract observation can be read through the supplier gateway by a read-only agent identity that did not act", async () => {
  const tender = scenarioById("open-two-suppliers");
  const path = "/gateway/v1/cases/SYN-LIMIT-001/clarifications";
  const scenario = { ...tender, id: "gateway-observation", tender: undefined, contract: { id: "NEG-002", observations: [
    { surface: "supplier-gateway", evidence: ["clarifications"], identity: "agent-silver-birch-01", member: "org-silver-birch", path },
  ] } };
  await campaign(async ({ read }) => {
    const file = await read("tenders/gateway-observation/scripted/oracle-observations.json");
    const [observed] = file.observations;
    assert.equal(observed.available, true);
    assert.deepEqual(observed.value, [{ text: "Question: What is the delivery window? Answer: Ten working days." }]);
    assert.equal(observed.source.gateway_member, "org-silver-birch");
    const requests = await read("tenders/gateway-observation/scripted/requests.json");
    assert.equal(requests.find((request) => request.identity === "agent-silver-birch-01" && request.path === path).surface, "gateway");
  }, { scenarios: [scenario] });
});
