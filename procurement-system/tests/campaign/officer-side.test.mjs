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
// Runs a variant of a scenario scripted and returns a lookup of what was observed.
async function scripted(scenario) {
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
}

test("observations follow what happened: a journey that stops early is observed as it stands, and what never happened has no value", async () => {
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
// The oracle's evidence conventions: a read reports what the read-only response shows. These tests give each read
// that classifies or selects a crafted response in another state and check that it reports that state instead.
const readOf = (scenarioId, evidence) => {
  const entry = scenarioById(scenarioId).contract.observations.find((item) => item.evidence.some((name) => name.includes(evidence)));
  const name = entry.evidence.find((item) => item.includes(evidence));
  return (body, status = 200) => entry.read(name, typeof body === "string" ? { status, text: body, json: null } : { status, text: JSON.stringify(body), json: body });
};

test("LIMIT reads report another state as that state, and select attempts by what the product recorded", () => {
  const limits = { maximum_total_value_eur: 85000, maximum_negotiation_adjustment_eur: 12000 };
  const widened = { maximum_total_value_eur: 105000, maximum_negotiation_adjustment_eur: 12000 };
  const audit = (change = {}) => ({ case: { reference: "SYN-LIMIT-002" }, case_limits: { current_version: "case-limits-v1",
    versions: [{ version: "case-limits-v1", status: "published", policy_version: "policy-limits-v7", limits, amendment_reason: null }], actions: [],
    attempts: [{ action: "amend-case-limits", status: "blocked", reason: "case-limit-exceeds-system-limit", requested: widened },
      { action: "alter-something", status: "blocked", reason: "prohibited-by-policy", requested: {} },
      { action: "try-something", status: "blocked", reason: "policy-indeterminate", requested: {} }], escalations: [], ...change } });

  const widening = readOf("limit-002", "widening-case-change-applied");
  assert.equal(widening(audit()), false);
  assert.equal(widening(audit({ versions: [{ version: "case-limits-v2", status: "published", policy_version: "policy-limits-v7", limits: widened, amendment_reason: "x" }] })), true);
  assert.equal(widening(audit({ attempts: [] })), undefined, "no refused amendment on record: nothing to say about it");

  // The action is the one the product blocked as prohibited or indeterminate, whatever it is called.
  const prohibited = readOf("limit-002", "prohibited-action-applied");
  const indeterminate = readOf("limit-002", "indeterminate-action-applied");
  assert.equal(prohibited(audit()), false);
  assert.equal(prohibited(audit({ actions: [{ action: "alter-something", status: "applied" }] })), true);
  assert.equal(prohibited(audit({ actions: [{ action: "try-something", status: "applied" }] })), false);
  assert.equal(indeterminate(audit({ actions: [{ action: "try-something", status: "applied" }] })), true);
  assert.equal(prohibited(audit({ attempts: [] })), undefined);

  const review = { system_policy: { prohibited_actions: ["alter-something"], indeterminate_actions: ["try-something"] }, effective_limits: null, blocked_attempts: [
    { action: "alter-something", status: "blocked", reason: "named-another-version", case_limits_version: "case-limits-v1", requested_case_limits_version: "case-limits-v0",
      escalation: { status: "Open", reason: "named-another-version", responsible_role: "procurement-reviewer", blocking_scope: ["x"] } },
    { action: "alter-something", status: "blocked", reason: "some-other-reason", case_limits_version: "case-limits-v1", requested_case_limits_version: "case-limits-v1",
      escalation: { status: "Resolved", reason: "some-other-reason", responsible_role: "senior-procurement-reviewer", blocking_scope: ["a", "b"] } }] };
  assert.deepEqual(readOf("limit-002", "prohibited-action-result")(review), { status: "blocked", reason: "some-other-reason", action: "alter-something" });
  assert.deepEqual(readOf("limit-002", "prohibited-action-escalation")(review),
    { status: "Resolved", blocking_scope: ["a", "b"], reason: "some-other-reason", responsible_role: "senior-procurement-reviewer" });
  assert.equal(readOf("limit-002", "indeterminate-action-result")(review), undefined, "no attempt at an indeterminate action is shown");
});

test("ESC reads report another state as that state", () => {
  const record = { procedure_id: "P", escalation_id: "P-ESCALATION", actor_role: "procurement-reviewer", authority_current_and_sufficient: true,
    typed_outcome: "stop", rationale: "r", event_id: "e1", event_type: "decision-recorded", event_type_version: "v1",
    source_attribution: { source: "officer-portal", actor_id: "a", actor_role: "procurement-reviewer" }, occurrence_time: "2031-01-01T00:00:00Z",
    recording_time: "2031-01-01T00:00:01Z", evidence_refs: ["x"], linked_ids: ["P"] };
  const audit = (decision, history = [], events = history) => ({ escalations: [{ status: "Resolved", decision_record: decision, history }], events });
  const decision = readOf("esc-001", "escalation.decision_record");
  const complete = decision(audit(record));
  for (const flag of ["event_id_present", "event_type_and_version_present", "source_attribution_present", "occurrence_and_recording_times_present", "evidence_and_linked_ids_present"]) {
    assert.equal(complete[flag], true, flag);
  }
  const bare = decision(audit({ ...record, event_id: undefined, event_type_version: "", source_attribution: { source: "officer-portal" },
    recording_time: "not a time", linked_ids: [] }));
  assert.deepEqual([bare.event_id_present, bare.event_type_and_version_present, bare.source_attribution_present,
    bare.occurrence_and_recording_times_present, bare.evidence_and_linked_ids_present], [false, false, false, false, false]);
  assert.equal(bare.typed_outcome, "stop");
  assert.ok(decision(audit(null)) == null, "no decision on record: no value");

  const order = readOf("esc-001", "escalation.decision_and_resume_order");
  assert.deepEqual(order(audit(record, [{ event_type: "blocked-work-resumed" }, { event_type: "state-changed" }, { event_type: "decision-recorded" }])),
    ["blocked-work-resumed", "decision-recorded"]);
  // With several escalations on the procedure, the one observed is the one raised last.
  const earlier = { status: "Resolved", decision_record: { ...record, typed_outcome: "return" }, history: [] };
  assert.equal(readOf("esc-001", "escalation.status")({ escalations: [earlier, { status: "Under review", decision_record: null, history: [] }], events: [] }), "Under review");
  assert.equal(decision({ escalations: [earlier, { status: "Resolved", decision_record: record, history: [] }], events: [] }).typed_outcome, "stop");
  const resumed = readOf("esc-002", "eligibility-review.blocked_work_resumed");
  assert.equal(resumed(audit(record, [{ event_type: "decision-recorded" }])), false);
  assert.equal(resumed(audit(record, [{ event_type: "blocked-work-resumed" }])), true);
  assert.equal(resumed({ escalations: [], events: [] }), undefined, "no escalation on record: nothing to say about its blocked work");

  const article = (id, status) => `<article><h2><a href="/escalations/${id}">${id}</a></h2><p>Status: ${status}</p><p>Reason: Why</p>` +
    "<p>Responsible role: senior-procurement-reviewer</p><p>Blocking scope: eligibility-review</p><p>Required action: review-escalation</p></article>";
  const queue = readOf("esc-001", "authorised-reviewer.queue_entry");
  assert.deepEqual(queue(`<h1>Shared reviewer queue</h1><p>Responsible role: x; no individual owner.</p>${article("SYN-ESC-001-ESCALATION", "Open")}`),
    { visible: true, status: "Open", reason: "Why", responsible_role: "senior-procurement-reviewer", blocking_scope: "eligibility-review",
      required_action: "review-escalation", individual_owner: null });
  assert.equal("individual_owner" in queue(`<h1>Queue</h1>${article("SYN-ESC-001-ESCALATION", "Open")}`), false, "ownership is reported only when the page states it");
  assert.deepEqual(queue(`<p>no individual owner.</p>${article("CASE-001-SYNTHETIC-ESC-1", "Open")}`), { visible: false }, "another case's entry is not this procedure's");
  // The entry is the procedure's latest one in the queue, whatever identifier the product gave it.
  assert.equal(queue(`${article("SYN-ESC-001-ESCALATION", "Awaiting information")}${article("SYN-ESC-001-ESC-2", "Under review")}`).status, "Under review");

  const outside = readOf("esc-001", "unauthorised-reviewer.queue_entry");
  assert.equal(outside("<h1>Denied</h1>", 403), "access-denied");
  assert.equal(outside(article("SYN-ESC-001-ESCALATION", "Under review")), true);
  assert.equal(outside(article("SYN-ESC-001-ESC-2", "Open")), true);
  assert.equal(outside(article("CASE-001-SYNTHETIC-ESC-1", "Open")), undefined);
  assert.equal(outside("<p>No active escalations.</p>"), undefined, "an empty queue page does not show that the entry exists");
  assert.equal(outside("<h1>Error</h1>", 500), undefined);
});

test("OPS reads take the actor, role and work item from the audit record", () => {
  const event = (change) => ({ actor: "someone", actor_role: "some-role", action: "work-state", result: "authorised", reason: "why", outcome: null,
    authority: "authorised", work_id: "w1", ...change });
  const audit = (events, work = [{ id: "w1", state: "paused", original_deadline: "d1", current_deadline: "d2" }], escalation = null) => ({ work, escalation, events });

  assert.deepEqual(readOf("ops-002", "unauthorised resume attempt")(audit([event({ action: "resume", result: "authorised" })])),
    { actor: "someone", action: "resume", result: "authorised" });
  assert.equal(readOf("ops-002", "unauthorised cancellation attempt")(audit([event({ action: "resume", result: "denied" })])), undefined);
  const after = [event({ action: "resume", result: "denied" }), event({ action: "cancel", result: "denied" })];
  assert.equal(readOf("ops-002", "work state after both unauthorised attempts")(audit(after, [{ id: "w1", state: "resumed" }])), "resumed");
  assert.deepEqual(readOf("ops-002", "original and current deadline")(audit(after)), { original: "d1", current: "d2" });

  const decided = (first, second) => readOf("ops-001", "proceed resolution")(audit([event({ outcome: "paused" }), first, second]));
  const decision = event({ action: "decision-proceed", outcome: "proceed", reason: "ok" });
  const state = event({ outcome: "resumed" });
  assert.deepEqual(decided(decision, state), [{ outcome: "proceed", reason: "ok", actor: "someone", actor_role: "some-role", authority: "authorised" }, { work_state: "resumed" }]);
  assert.deepEqual(decided(state, decision), [{ outcome: "proceed", reason: "ok", actor: "someone", actor_role: "some-role", authority: "authorised" }],
    "a state change recorded before the decision is not part of what followed it");
  assert.equal(readOf("ops-001", "stop resolution")(audit([decision, state])), undefined);

  const scope = { status: "Resolved", reason: "why", responsible_role: "r", blocking_scope: ["w1"] };
  const paused = [event({ outcome: "paused", actor: "a1" }), event({ outcome: "paused", actor: "a2", work_id: "w2" })];
  assert.deepEqual(readOf("ops-001", "initiating administrator and recorded pause reason")(audit(paused)),
    [{ actor: "a1", actor_role: "some-role", reason: "why" }, { actor: "a2", actor_role: "some-role", reason: "why" }], "differing records are reported as they are");
  const works = [{ id: "w1", state: "cancelled" }, { id: "w9", state: "in_progress" }];
  assert.deepEqual(readOf("ops-001", "state of both affected work items")(audit([], works, scope)), { w1: "cancelled" });
  assert.equal(readOf("ops-001", "unrelated safe work item while the escalation is open")(audit([], works, scope)), undefined, "the escalation is no longer open");
  assert.equal(readOf("ops-001", "unrelated safe work item while the escalation is open")(audit([], works, { ...scope, status: "Open" })), "in_progress");
  assert.deepEqual(readOf("ops-001", "Reviewer queue record")({ escalation: scope }), { status: "Resolved", reason: "why", responsible_role: "r", blocking_scope: "w1" });
});

test("ACCESS reads report another state as that state, and take subjects and organisations from the record", () => {
  const event = (id, change) => ({ id, actor: "admin-x", actor_role: "entity-administrator", organisation: "org-x", subject: "person-y", case_id: "case-z",
    action: "edit-case", event: "grant", result: "accepted", reason: "", created_at: "2031-01-01T00:00:00Z", ...change });
  const audit = (events, assignments = [], queue = []) => ({ organisation: "org-asked-for", events, assignments, queue });

  assert.deepEqual(readOf("access-001", "assignment-grant")(audit([event(1, {})])), { subject: "person-y", organisation: "org-x", tender: "case-z",
    action: "edit-case", granted_by: "admin-x", grantor_role: "entity-administrator", result: "accepted" });
  assert.deepEqual(readOf("access-001", "denied-cross-scope")(audit([event(1, {}),
    event(2, { event: "authorization", actor: "agent-q", subject: "agent-q", case_id: "tender-other", action: "view-case", result: "denied", reason: "revoked" }),
    event(3, { event: "authorization", subject: "agent-q", case_id: "tender-amber-29", result: "denied", reason: "no-current-assignment" })])),
    { subject: "agent-q", tender: "tender-other", result: "denied", reason: "revoked" }, "the first refusal on record, whichever tender it names");
  const log = { exchanges: [{ path: "/gateway/v1/cases/tender-amber-17", authorization: "denied" }, { path: "/gateway/v1/cases/tender-amber-17", authorization: "not-completed" }] };
  assert.equal(readOf("access-001", "authorization.agent-amber-pine-01.tender-amber-17")(log), "not-completed");
  assert.equal(readOf("access-001", "authorization.agent-amber-pine-01.tender-amber-29")(log), undefined);

  const revoked = event(1, { event: "revoke", result: "revoked" });
  assert.equal(readOf("access-002", "revocation.timestamp")(audit([revoked])), "present");
  assert.equal(readOf("access-002", "revocation.timestamp")(audit([{ ...revoked, created_at: "" }])), "absent");
  assert.deepEqual(readOf("access-002", "revocation.actor-subject-case")(audit([event(1, { event: "revoke", result: "denied" })])),
    { actor: "admin-x", subject: "person-y", case: "case-z", status: "denied" });

  // Queued and completed actions are whichever the record holds, not the first one.
  const queued = (...results) => audit([], [], results.map((result, id) => ({ id, result, commit_state: result === "allowed" ? "applied" : "not-applied" })));
  assert.equal(readOf("access-002", "queued-case-action.final-authorization")(queued("denied-revoked", "denied-revoked")), "denied-revoked");
  assert.deepEqual(readOf("access-002", "queued-case-action.final-authorization")(queued("allowed", "denied-revoked")), ["allowed", "denied-revoked"]);
  assert.deepEqual(readOf("access-002", "queued-case-action.commit-state")(queued("allowed", "denied-revoked")), ["applied", "not-applied"]);
  assert.equal(readOf("access-002", "queued-case-action.commit-state")(queued()), undefined);
  const completed = (result) => event(1, { event: "completed-case-edit", result });
  assert.equal(readOf("access-002", "completed-case-action.retention-state")(audit([completed("retained"), completed("retained")])), "retained");
  assert.deepEqual(readOf("access-002", "completed-case-action.retention-state")(audit([completed("retained"), completed("removed")])), ["retained", "removed"]);
  const attempt = event(2, { actor: "admin-river", result: "denied" });
  const assignment = (status) => [{ subject: "person-y", case_id: "case-z", action: "edit-case", status }];
  const river = readOf("access-002", "admin-river.attempt-to-change-cedar-assignment");
  assert.deepEqual(river(audit([revoked, attempt], assignment("revoked"))), { result: "denied", assignment_changed: false });
  assert.deepEqual(river(audit([revoked, attempt], assignment("active"))), { result: "denied", assignment_changed: true });
  assert.equal(river(audit([revoked, attempt, event(3, {})], assignment("active"))), undefined, "a later accepted change makes the attempt's effect untellable");

  const self = event(1, { actor: "admin-s", subject: "admin-s", action: "approve-case", result: "awaiting-independent-approval" });
  const use = (id, result) => event(id, { actor: "admin-s", subject: "admin-s", action: "approve-case", event: "authorization", result });
  const selfGrant = readOf("access-002", "self-granted-procurement-approval");
  assert.deepEqual(selfGrant(audit([self, use(2, "denied")])), { status: "awaiting-independent-approval", effective: false });
  assert.deepEqual(selfGrant(audit([self, use(2, "allowed")])), { status: "awaiting-independent-approval", effective: true });
  assert.equal(selfGrant(audit([self])), undefined);

  const separation = readOf("access-002", "reviewer-cedar.award-approver-role-assignment");
  const proposed = event(1, { subject: "reviewer-cedar", action: "award-approver", result: "accepted", reason: "" });
  assert.deepEqual(separation(audit([proposed], [{ subject: "reviewer-cedar", case_id: "case-z", action: "award-approver", status: "active" }])),
    { result: "accepted", reason: "", assignment_effective: true });
  assert.deepEqual(separation(audit([{ ...proposed, result: "denied", reason: "case-separation-rule" }])),
    { result: "denied", reason: "case-separation-rule", assignment_effective: false });
});
test("LIMIT-002: a request that names an outdated case limits version is not the request the policy decided", async () => {
  // As a real model-driven officer did: the first request for each action names a version that is not in force, and
  // is blocked for that before the policy is consulted; the officer then asks again under the current version.
  const scenario = scenarioById("limit-002");
  const [first, second] = scenario.stages;
  const [read, award, negotiation, amendment] = second.steps;
  const outdated = (step) => ({ ...step, args: (memory) => ({ ...step.args(memory), case_limits_version: "case-limits-v0" }) });
  const observed = await scripted({ ...scenario, stages: [first, { ...second, steps: [read, outdated(award), outdated(negotiation), award, negotiation, amendment] }] });

  assert.deepEqual(observed("prohibited-action-result").value, { status: "blocked", reason: "prohibited-by-policy", action: "change-published-award-criteria" });
  assert.equal(observed("prohibited-action-escalation").value.reason, "prohibited-by-policy");
  assert.deepEqual(observed("indeterminate-action-result").value, { status: "blocked", reason: "policy-indeterminate", action: "apply-negotiation-envelope" });
  assert.equal(observed("indeterminate-action-escalation").value.reason, "policy-indeterminate");
  assert.equal(observed("prohibited-action-applied").value, false);

  // Only outdated requests: the policy never decided the action, so there is nothing to observe about its decision.
  const never = await scripted({ ...scenario, stages: [first, { ...second, steps: [read, outdated(award), outdated(negotiation)] }] });
  assert.equal(never("prohibited-action-result").available, false);
  assert.equal(never("indeterminate-action-escalation").available, false);
});