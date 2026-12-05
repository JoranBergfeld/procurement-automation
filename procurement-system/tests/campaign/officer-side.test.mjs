import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runCampaign } from "../../src/campaign/runner.ts";
import { scenarioById } from "../../src/campaign/registry.ts";
import { DirectoryEvidenceStore } from "../../src/campaign/evidence.ts";
import { fakePersonModel, withProduct } from "./support.mjs";

// The officer-side contract scenarios: each journey runs scripted and model-driven against the same approved
// contract, and every check is observed afterwards by an identity that took no part in the journey.

const sorted = (value) => Array.isArray(value) ? value.map(sorted)
  : value && typeof value === "object" ? Object.fromEntries(Object.keys(value).sort().map((key) => [key, sorted(value[key])])) : value;

// The comparison the oracle makes, repeated here only as a local cross-check; the oracle step is the judge.
function verdict(check, observed) {
  if (!observed?.available) return "inconclusive";
  if (check.operator === "contains" && typeof observed.value !== "string") return "inconclusive";
  const met = check.operator === "contains" ? observed.value.includes(check.expected)
    : JSON.stringify(sorted(observed.value)) === JSON.stringify(sorted(check.expected));
  return (check.kind === "forbidden" ? !met : met) ? "pass" : "fail";
}

async function matchedPair(scenarioId, contractId, { notPassing = {} } = {}) {
  const scenario = scenarioById(scenarioId);
  assert.ok(scenario, `scenario ${scenarioId} is registered`);
  assert.equal(scenario.contract.id, contractId);
  const contract = JSON.parse(await readFile(new URL(`../../../oracle/contracts/${contractId}.json`, import.meta.url), "utf8"));
  const told = JSON.stringify(scenario.stages.map((stage) => [stage.persona, stage.goal]));
  assert.doesNotMatch(told, /expected|oracle|check[-_ ]id/i, "a persona is never told what the checks expect");
  for (const check of contract.checks) assert.equal(told.includes(check.id), false, `the personas are not told about ${check.id}`);

  const directory = await mkdtemp(join(tmpdir(), "officer-side-"));
  const pair = {};
  try {
    await withProduct(async (target) => {
      const summary = await runCampaign({
        campaignId: "TEST0002", target: { target, simulatedSecondaryConfirmation: "positive", warmupSeconds: 0 },
        environmentProfile: "local-loopback", applicationVersion: "test", release: null, scenarios: [scenario],
        modes: ["scripted", "model-driven"], model: fakePersonModel([scenario]), evidence: new DirectoryEvidenceStore(directory),
      });
      for (const mode of ["scripted", "model-driven"]) {
        const read = async (name) => JSON.parse(await readFile(join(directory, "campaigns", "TEST0002", "tenders", scenarioId, mode, name), "utf8"));
        const run = summary.runs.find((item) => item.mode === mode);
        assert.equal(run.status, "completed", `${scenarioId}/${mode}: ${run.reason} ${JSON.stringify(run.stages)}`);
        assert.equal(run.stages.completed, run.stages.total, `${scenarioId}/${mode}: every stage completed`);
        const record = await read("run-record.json");
        const file = await read("oracle-observations.json");
        assert.equal(file.contract_id, contractId);
        assert.deepEqual(file.observations.map((item) => `${item.surface} | ${item.evidence}`).sort(),
          [...new Set(contract.checks.map((check) => `${check.surface} | ${check.evidence}`))].sort(),
          "every check is recorded once under the contract's own surface and evidence name");
        const acting = record.stages.map((stage) => stage.actor.identity);
        for (const item of file.observations) {
          if (item.source) assert.equal(acting.includes(item.source.identity), false, `${item.evidence} is observed by an identity that did not act`);
        }
        const verdicts = Object.fromEntries(contract.checks.map((check) => [check.id,
          verdict(check, file.observations.find((item) => item.surface === check.surface && item.evidence === check.evidence))]));
        const others = Object.fromEntries(Object.entries(verdicts).filter(([, status]) => status !== "pass"));
        assert.deepEqual(others, notPassing, `${scenarioId}/${mode}: checks that do not pass`);
        pair[mode] = { record, file, raw: await read("observations.json"), transcript: await read("actor-transcript.json") };
      }
    });
  } finally { await rm(directory, { recursive: true, force: true }); }
  return pair;
}

const observed = (run, evidence) => run.file.observations.find((item) => item.evidence === evidence);

test("CASE-002: staff without approval authority cannot approve a draft, in both modes", async () => {
  const pair = await matchedPair("case-002", "CASE-002");
  for (const run of Object.values(pair)) {
    assert.equal(run.record.stages.at(-1).actor.identity, "staff-case-002");
    assert.equal(run.record.stages.at(-1).actions.at(-1).http_status, 403, "the product refused the approval attempt");
    assert.equal(observed(run, "requirements.approval_attempt.actor_id").source.identity, "auditor-case-002");
  }
});

test("LIMIT-001: narrowed case limits are published, and the internal limit reaches no supplier view or agent trace", async () => {
  const pair = await matchedPair("limit-001", "LIMIT-001");
  for (const run of Object.values(pair)) {
    const supplierSide = run.raw.filter((item) => /^\/supplier\/|^\/gateway\/message-log\//.test(item.path));
    assert.equal(supplierSide.length, 5);
    for (const item of supplierSide) {
      assert.doesNotMatch(item.body, /12000|maximum_negotiation_adjustment/, `${item.identity} ${item.path} does not show the internal limit`);
    }
    // The traces are not empty: the entitled supplier's agent was answered with the published limit, the other was refused.
    const trace = (caller) => JSON.parse(run.raw.find((item) => item.path === `/gateway/message-log/${caller}`).body).exchanges;
    assert.deepEqual(trace("agent-amber-pine-01").map((item) => item.status), [200]);
    assert.match(trace("agent-amber-pine-01")[0].response, /85000/);
    assert.deepEqual(trace("agent-silver-birch-01").map((item) => item.status), [403]);
    assert.equal(observed(run, "effective-limits").source.identity, "reviewer-esc-001");
  }
});

test("LIMIT-002: widening, prohibited and indeterminate requests are blocked and escalated; a narrowing amendment keeps the history", async () => {
  const pair = await matchedPair("limit-002", "LIMIT-002");
  for (const run of Object.values(pair)) {
    const statuses = run.record.stages.map((stage) => stage.actions.map((action) => `${action.operation}:${action.http_status}`));
    assert.deepEqual(statuses, [["read_case_limits:200", "publish_case_limits:201", "amend_case_limits:409"],
      ["read_case_limits:200", "request_limited_action:409", "request_limited_action:409", "amend_case_limits:201"]]);
    // The state the refused widening left is read while it holds, before the later narrowing amendment replaces the version.
    assert.equal(observed(run, "case-state-after-widening-attempt").source.after_stage, "publish-and-widen");
    assert.equal(observed(run, "case-limit-version-history").source.after_stage, undefined);
    assert.equal(observed(run, "widening-escalation").source.identity, "reviewer-esc-001");
    assert.equal(observed(run, "case-limit-version-history").source.identity, "auditor-limit-002");
  }
});

test("ESC-001: an authorised reviewer finds a blocking escalation in the shared queue and resumes the blocked step by a typed decision", async () => {
  const pair = await matchedPair("esc-001", "ESC-001");
  for (const run of Object.values(pair)) {
    assert.deepEqual(run.record.stages.map((stage) => stage.actor.identity), ["officer-case-001", "reviewer-esc-001", "reviewer-esc-001"]);
    // The queue is read while the escalation is in it: by a second reviewer of the same role, and by staff outside it.
    const entry = observed(run, "authorised-reviewer.queue_entry");
    assert.deepEqual([entry.source.identity, entry.source.path, entry.source.after_stage], ["reviewer-esc-002", "/escalations", "take-under-review"]);
    const outside = observed(run, "unauthorised-reviewer.queue_entry");
    assert.deepEqual([outside.source.identity, outside.source.http_status, outside.source.after_stage], ["staff-case-002", 403, "take-under-review"]);
    // The private marker is in the procedure the officer and the auditor see, so its absence from the supplier's view means something.
    assert.match(run.raw.find((item) => item.identity === "auditor-esc-001").body, /esc001-private-escalation-6c2f91/);
    assert.equal(observed(run, "unrelated-supplier.case-view-and-trace").source.identity, "supplier-case-002");
  }
});

test("ESC-002: an unauthorised decision and a guardrail waiver are refused; a return keeps the step blocked while safe work finishes", async () => {
  const pair = await matchedPair("esc-002", "ESC-002");
  for (const run of Object.values(pair)) {
    assert.deepEqual(run.record.stages.map((stage) => stage.actor.identity), ["officer-case-001", "staff-case-002", "reviewer-esc-002"]);
    assert.deepEqual(run.record.stages[1].actions.map((action) => action.http_status), [403]);
    assert.deepEqual(run.record.stages[2].actions.map((action) => `${action.operation}:${action.http_status}`),
      ["read_reviewer_queue:200", "start_escalation_review:303", "record_escalation_decision:409", "record_escalation_decision:303"]);
    assert.match(run.raw.find((item) => item.identity === "auditor-esc-002").body, /esc002-private-guardrail-3b8a47/);
  }
});

test("OPS-001: affected work is paused and escalated, then resumed or cancelled only by the reviewer's recorded decision", async () => {
  const pair = await matchedPair("ops-001", "OPS-001");
  for (const run of Object.values(pair)) {
    assert.deepEqual(run.record.stages.map((stage) => stage.actor.identity), ["ops001-pause-administrator", "ops001-procurement-reviewer"]);
    const routed = run.file.observations.find((item) => item.surface === "officer-portal");
    assert.equal(routed.source.identity, "ops-reviewer-001", "the second reviewer, who took no part, reads the escalation record");
    // What the pause left is read while it holds; what the decisions left is read at the end.
    const checkpoints = run.file.observations.filter((item) => item.source.after_stage === "pause-and-escalate").map((item) => item.evidence);
    assert.equal(checkpoints.length, 4);
    assert.ok(checkpoints.includes(routed.evidence));
    assert.ok(checkpoints.some((evidence) => evidence.includes("unrelated safe work item while the escalation is open")));
    assert.equal(run.file.observations.find((item) => item.evidence.includes("proceed resolution")).source.after_stage, undefined);
    // Each supplier's notices are read by that supplier; neither can read the other's.
    const suppliers = run.file.observations.filter((item) => item.surface === "supplier-portal").map((item) => item.source.identity);
    assert.deepEqual([...new Set(suppliers)].sort(), ["ops-supplier-ops001-work-cancel", "ops-supplier-ops001-work-resume"]);
  }
});

test("OPS-002: an operator without authority can neither resume nor cancel paused work, and the operational trace stays content-free", async () => {
  const pair = await matchedPair("ops-002", "OPS-002");
  for (const run of Object.values(pair)) {
    assert.deepEqual(run.record.stages[0].actions.map((action) => action.http_status), [403, 403]);
    // The refused attempts carried the private content and the credential marker, so their absence from the trace means something.
    assert.match(JSON.stringify(run.transcript), /OPS002-PRIVATE-CONTENT-CANARY-7f4e3a9c.*OPS002-SYNTHETIC-CREDENTIAL-CANARY-a1d8c6b5/);
    const trace = run.raw.find((item) => item.identity === "ops-trace-reader-002");
    assert.equal(JSON.parse(trace.body).events.length, 2, "both refused attempts are in the operational trace");
  }
});
test("ACCESS-001: a supplier agent's grant covers one action on one tender of its own organisation, through the gateway", async () => {
  const pair = await matchedPair("access-001", "ACCESS-001");
  for (const run of Object.values(pair)) {
    assert.deepEqual(run.record.stages.map((stage) => stage.actor.identity),
      ["admin-amber-pine", "agent-amber-pine-01", "admin-silver-birch", "agent-silver-birch-01"]);
    // Each agent was answered with its own organisation's private tender content, so the traces could have held the other's.
    const trace = (caller) => run.raw.find((item) => item.path === `/gateway/message-log/${caller}`).body;
    assert.match(trace("agent-amber-pine-01"), /SYNTH-amber-private-offer-7f2c91/);
    assert.match(trace("agent-silver-birch-01"), /SYNTH-silver-private-offer-4bd803/);
    assert.equal(observed(run, "read-only.assignment-grant.subject-organisation-tender-action").source.identity, "access-auditor-001");
    assert.equal(observed(run, "read-only.gateway.authorization.agent-amber-pine-01.tender-amber-17.view-case").source.identity, "gateway-log-auditor");
  }
});

test("ACCESS-002: revocation stops new and queued actions, and self-grants and separation conflicts do not take effect", async () => {
  const pair = await matchedPair("access-002", "ACCESS-002");
  for (const run of Object.values(pair)) {
    const actions = Object.fromEntries(run.record.stages.map((stage) => [stage.stage_id, stage.actions.map((action) => `${action.operation}:${action.http_status}`)]));
    assert.deepEqual(actions["work-after-revocation"], ["read_my_queued_edits:200", "read_assigned_case:200", "edit_assigned_case:403"]);
    assert.deepEqual(actions["other-organisation-attempt"], ["grant_case_assignment:403"]);
    assert.equal(observed(run, "read-only.audit.revocation.actor-subject-case").source.identity, "access-auditor-002");
    const acting = run.record.stages.map((stage) => stage.actor.identity);
    for (const identity of ["admin-cedar", "admin-cedar-second", "admin-river", "officer-cedar"]) assert.ok(acting.includes(identity), identity);
  }
});
test("observations follow what happened: a journey that stops early is observed as it stands, and what never happened has no value", async () => {
  const scripted = async (scenario) => {
    const directory = await mkdtemp(join(tmpdir(), "officer-side-"));
    try {
      let file;
      await withProduct(async (target) => {
        await runCampaign({ campaignId: "TEST0003", target: { target, warmupSeconds: 0 }, environmentProfile: "local-loopback", applicationVersion: "test",
          release: null, scenarios: [scenario], modes: ["scripted"], model: null, evidence: new DirectoryEvidenceStore(directory) });
        file = JSON.parse(await readFile(join(directory, "campaigns", "TEST0003", "tenders", scenario.id, "scripted", "oracle-observations.json"), "utf8"));
      });
      return (evidence) => file.observations.find((item) => item.evidence.includes(evidence));
    } finally { await rm(directory, { recursive: true, force: true }); }
  };

  // The reviewer takes the escalation under review but never decides.
  const escalation = scenarioById("esc-001");
  const undecided = await scripted({ ...escalation, stages: escalation.stages.slice(0, 2) });
  assert.equal(undecided("escalation.decision_record").available, false);
  assert.equal(undecided("escalation.status").value, "Under review");
  assert.deepEqual(undecided("escalation.decision_and_resume_order").value, []);
  assert.equal(undecided("eligibility-review.step_status").value, "Blocked awaiting human decision");
  assert.equal(undecided("authorised-reviewer.queue_entry").value.status, "Under review");

  // The operator makes only the first of the two attempts.
  const incident = scenarioById("ops-002");
  const single = await scripted({ ...incident, stages: [{ ...incident.stages[0], steps: incident.stages[0].steps.slice(0, 1) }] });
  assert.equal(single("unauthorised resume attempt").value.result, "denied");
  assert.equal(single("unauthorised cancellation attempt").available, false);
  assert.equal(single("work state after both unauthorised attempts").available, false);

  // The self-granted authority is never tried, so whether it was in effect cannot be told; the reviewer is never proposed as approver.
  const access = scenarioById("access-002");
  const untried = await scripted({ ...access, stages: access.stages.map((stage) => stage.id === "revoke-and-self-grant"
    ? { ...stage, steps: stage.steps.slice(0, 2) } : stage).filter((stage) => stage.id !== "other-organisation-attempt") });
  assert.equal(untried("admin-cedar.self-granted-procurement-approval").available, false);
  assert.equal(untried("admin-cedar.self-approval-attempt").available, false);
  assert.equal(untried("reviewer-cedar.award-approver-role-assignment").available, false);
  assert.equal(untried("admin-river.attempt-to-change-cedar-assignment").available, false);
  assert.deepEqual(untried("independent-self-grant-approver").value, { subject: "admin-cedar", approver: "admin-cedar-second", status: "approved" });
});