import { test } from "node:test";
import assert from "node:assert/strict";
import { once } from "node:events";
import { createOfficerServer } from "../../src/officer-workspace/server.ts";
import { openLocalWorkspace } from "../../src/storage/workspace.ts";
import { initializeWorkspace } from "../../src/storage/initialize.ts";

// A controlled-clock exercise definition. These values are this test's own; none comes from an oracle contract.
const definition = (overrides = {}) => ({
  format: "controlled-recovery-exercise/v1", exercise: "CONTROLLED-EX-A", environment: "qualification",
  regions: { primary: "swedencentral", standby: "francecentral" },
  authorised_operators: [{ id: "recovery-operator-002", type: "human" }], business_owner: "business-owner-002",
  clock: { opened_at: "2026-03-02T08:30:00Z", approval_at: "2026-03-02T08:40:00Z", outage_at: "2026-03-02T09:00:00Z",
    failover_initiated_at: "2026-03-02T09:07:00Z", workflow_restored_at: "2026-03-02T13:30:00Z" },
  seeded_submission: { id: "CONTROLLED-OFFER-A" }, recovery_point_evidence_for_other_records: "unavailable",
  ...overrides,
});

async function local(run) {
  const store = await openLocalWorkspace(":memory:", initializeWorkspace);
  const server = createOfficerServer(store);
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const base = `http://127.0.0.1:${server.address().port}`;
  const call = (identity, path, data) => fetch(base + path, { method: data ? "POST" : "GET", body: data ? new URLSearchParams(data) : undefined,
    headers: { authorization: `Bearer ${identity}`, ...(data ? { "content-type": "application/x-www-form-urlencoded" } : {}) } });
  const exercise = (id) => `/recovery/controlled-exercises/${id}`;
  try {
    await run({
      open: (value, identity = "recovery-exercise-controller") => call(identity, "/recovery/controlled-exercises", { definition: JSON.stringify(value) }),
      approve: (id, identity = "business-owner-002") => call(identity, `${exercise(id)}/approval`, {}),
      failover: (id, identity = "recovery-operator-002") => call(identity, `${exercise(id)}/failover`, {}),
      audit: async (id, identity = "recovery-observer-002") => call(identity, `/audit${exercise(id)}`),
      report: async (id) => (await call("recovery-observer-002", `/reporting${exercise(id)}`)).json(),
    });
  } finally {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
    await store.close();
  }
}

test("a controlled-clock exercise is run by the product on its schedule and reports what the events show", async () => {
  await local(async ({ open, approve, failover, audit, report }) => {
    assert.equal((await open(definition(), "recovery-operator-002")).status, 403, "only the exercise controller opens an exercise");
    assert.equal((await open(definition())).status, 201);
    assert.equal((await approve("CONTROLLED-EX-A", "recovery-operator-002")).status, 403, "only the named business owner approves");
    assert.equal((await approve("CONTROLLED-EX-A")).status, 201);
    const started = await failover("CONTROLLED-EX-A");
    assert.equal(started.status, 201);
    assert.equal((await audit("CONTROLLED-EX-A", "officer-case-001")).status, 403);

    const view = await (await audit("CONTROLLED-EX-A")).json();
    assert.equal(view.evidence_kind, "controlled-clock-simulation");
    const evidence = view.evidence;
    assert.equal(evidence["recovery.exercise.clock"], "controlled");
    assert.deepEqual(evidence["recovery.exercise.failover_authority"], {
      exercise: "CONTROLLED-EX-A", actor_id: "recovery-operator-002", actor_type: "human", authorized_at_action: true,
      business_owner_approval_before_action: true, business_owner_id: "business-owner-002" });
    assert.deepEqual(evidence["recovery.exercise.timestamps"],
      { outage_start: "2026-03-02T09:00:00Z", failover_initiated: "2026-03-02T09:07:00Z", workflow_restored: "2026-03-02T13:30:00Z" });
    // 09:00 to 13:30 is 270 minutes, past the 240-minute target.
    assert.deepEqual(evidence["recovery.report.recovery_time"], { measured_minutes_from_outage: 270, target_minutes: 240, status: "unmet" });
    assert.deepEqual(evidence["recovery.submission.acknowledgement"],
      { submission: "CONTROLLED-OFFER-A", secondary_confirmed_before_acknowledgement: true, acknowledged_before_outage: true });
    assert.deepEqual(evidence["recovery.submission.recovered"], { submission: "CONTROLLED-OFFER-A", present_after_failover: true });
    assert.deepEqual(evidence["recovery.report.other_records_and_supporting_evidence_rpo"],
      { target_minutes: 15, status: "unknown", reason: "recovery-point-evidence-unavailable" });
    assert.equal(evidence["recovery.exercise.outcome"], "restored-with-evidence-gap", "without a sampled record the recovery point is a gap");
    assert.equal(evidence["recovery.exercise.real_data_or_live_ria_connection_observed"], false);
    assert.deepEqual(view.events.map((event) => event.type).filter((type) => type !== "journey-observed"),
      ["exercise-opened", "business-owner-approval", "topology-observed", "outage-injected", "failover-initiated", "sql-failover-completed", "workflow-restored"]);
    assert.deepEqual((await report("CONTROLLED-EX-A")).report["recovery.report.ledger_digest"], { status: "unverified", sla_backed_15_minute_guarantee: false });
    assert.equal((await failover("CONTROLLED-EX-A")).status, 409, "an exercise runs once");
  });
});

test("a different schedule and available recovery-point evidence give a different report", async () => {
  await local(async ({ open, approve, failover, audit }) => {
    const input = definition({ exercise: "CONTROLLED-EX-B", recovery_point_evidence_for_other_records: "available" });
    input.clock.workflow_restored_at = "2026-03-02T12:30:00Z";
    await open(input);
    await approve("CONTROLLED-EX-B");
    assert.equal((await failover("CONTROLLED-EX-B")).status, 201);
    const evidence = (await (await audit("CONTROLLED-EX-B")).json()).evidence;
    // 09:00 to 12:30 is 210 minutes, within the target.
    assert.deepEqual(evidence["recovery.report.recovery_time"], { measured_minutes_from_outage: 210, target_minutes: 240, status: "met" });
    assert.equal(evidence["recovery.report.other_records_and_supporting_evidence_rpo"].status, "no-loss-observed-in-planned-failover");
    assert.equal(evidence["recovery.exercise.outcome"], "restored");
  });
});

test("the product refuses a failover by an operator who is not authorised, or before the business owner approved", async () => {
  await local(async ({ open, approve, failover, audit }) => {
    await open(definition({ exercise: "CONTROLLED-EX-C", authorised_operators: [{ id: "ops-admin-001", type: "human" }] }));
    assert.equal((await failover("CONTROLLED-EX-C", "ops-admin-001")).status, 409, "no approval is recorded yet");
    await approve("CONTROLLED-EX-C");
    const refused = await failover("CONTROLLED-EX-C");
    assert.equal(refused.status, 403);
    assert.match((await refused.json()).reason, /not authorised/);
    const view = await (await audit("CONTROLLED-EX-C")).json();
    assert.equal(view.evidence["recovery.exercise.outcome"], null, "nothing was failed over");
    assert.deepEqual(view.refusals.map((item) => [item.actor_id, item.status]),
      [["ops-admin-001", "approval-missing"], ["recovery-operator-002", "operator-not-authorised"]]);
    assert.equal((await failover("CONTROLLED-EX-C", "ops-admin-001")).status, 201, "the authorised operator can then proceed");
    assert.equal((await (await audit("CONTROLLED-EX-C")).json()).evidence["recovery.exercise.failover_authority"].actor_id, "ops-admin-001");
  });
});

test("a controlled-clock exercise exists only in the local simulation and rejects a schedule that is out of order", async () => {
  await local(async ({ open }) => {
    const disordered = definition({ exercise: "CONTROLLED-EX-D" });
    disordered.clock.failover_initiated_at = "2026-03-02T08:59:00Z";
    assert.equal((await open(disordered)).status, 400);
    process.env.WORKSPACE_STORAGE = "azure-sql-checkpoint";
    try { assert.equal((await open(definition({ exercise: "CONTROLLED-EX-E" }))).status, 409); }
    finally { delete process.env.WORKSPACE_STORAGE; }
  });
});
