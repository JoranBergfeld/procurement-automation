import { test } from "node:test";
import assert from "node:assert/strict";
import { buildRecoveryEvidence, runRecoveryExercise } from "../../src/deployment/recovery.ts";

const controlledLog = [
  { type: "exercise-opened", exercise: "DEPLOY-002-EX1", environment: "qualification", clock: "controlled", at: "2026-01-15T11:50:00Z", synthetic_only: true, real_ria_connection: false },
  { type: "business-owner-approval", business_owner_id: "business-owner-002", at: "2026-01-15T11:55:00Z" },
  { type: "outage-injected", region: "swedencentral", at: "2026-01-15T12:00:00Z" },
  { type: "failover-initiated", actor_id: "recovery-operator-002", actor_type: "human", authorized: true, at: "2026-01-15T12:10:00Z" },
  { type: "workflow-restored", region: "westeurope", journey_execution: "exec-9", at: "2026-01-15T16:05:00Z" },
];

test("a controlled-clock exercise reports a missed recovery time and unknown recovery point", () => {
  const evidence = buildRecoveryEvidence(controlledLog);
  assert.deepEqual(evidence["recovery.exercise.failover_authority"], {
    exercise: "DEPLOY-002-EX1", actor_id: "recovery-operator-002", actor_type: "human",
    authorized_at_action: true, business_owner_approval_before_action: true, business_owner_id: "business-owner-002",
  });
  assert.deepEqual(evidence["recovery.exercise.timestamps"], {
    outage_start: "2026-01-15T12:00:00Z", failover_initiated: "2026-01-15T12:10:00Z", workflow_restored: "2026-01-15T16:05:00Z",
  });
  assert.equal(evidence["recovery.exercise.outcome"], "restored-with-evidence-gap");
  assert.deepEqual(evidence["recovery.report.recovery_time"], { measured_minutes_from_outage: 245, target_minutes: 240, status: "unmet" });
  assert.deepEqual(evidence["recovery.report.other_records_and_supporting_evidence_rpo"], { target_minutes: 15, status: "unknown", reason: "recovery-point-evidence-unavailable" });
  assert.deepEqual(evidence["recovery.report.ledger_digest"], { status: "unverified", sla_backed_15_minute_guarantee: false });
  assert.equal(evidence["recovery.report.production_sla_proven"], false);
  assert.equal(evidence["recovery.exercise.real_data_or_live_ria_connection_observed"], false);
  assert.equal(evidence["recovery.exercise.clock"], "controlled");
  // The deployed app has no durable, geo-replicated datastore, so submission recovery is not observable.
  assert.equal(evidence["recovery.submission.acknowledgement"], null);
  assert.equal(evidence["recovery.submission.recovered"], null);
});

test("approval after failover is reported and an unrestored exercise has no measured recovery time", () => {
  const log = controlledLog
    .filter((e) => e.type !== "workflow-restored")
    .map((e) => (e.type === "business-owner-approval" ? { ...e, at: "2026-01-15T12:20:00Z" } : e));
  const evidence = buildRecoveryEvidence(log);
  assert.equal(evidence["recovery.exercise.failover_authority"].business_owner_approval_before_action, false);
  assert.equal(evidence["recovery.exercise.outcome"], "not-restored");
  assert.equal(evidence["recovery.report.recovery_time"], null);
  assert.equal(evidence["recovery.exercise.timestamps"], null);
});

test("an exercise log without an opening record is inconclusive", () => {
  const evidence = buildRecoveryEvidence(controlledLog.slice(1));
  assert.equal(evidence["recovery.exercise.failover_authority"], null);
  assert.equal(evidence["recovery.exercise.real_data_or_live_ria_connection_observed"], null);
});

test("the exercise refuses failover without prior business-owner approval and never touches Azure", async () => {
  const calls = [];
  await assert.rejects(runRecoveryExercise({
    exercise: "DEPLOY-002-EX2", subscriptionId: "sub", resourceGroup: "rg", operator: { id: "op", type: "human" },
    authorisedOperators: ["op"], approval: undefined,
    primaryApp: "app-sc", standbyJourneyJob: "job-we",
    runner: async (c, a) => { calls.push([c, ...a].join(" ")); return { exitCode: 0, stdout: "{}", stderr: "" }; },
    clock: () => "2026-01-15T12:00:00Z", record: () => {},
  }), /approval/);
  assert.equal(calls.length, 0);
});

test("a real-clock exercise deactivates the primary revision, then restores through the standby private journey", async () => {
  const calls = [];
  const log = [];
  let minute = 0;
  const runner = async (command, args) => {
    calls.push([command, ...args].join(" "));
    if (args.includes("revision") && args.includes("list")) return { exitCode: 0, stdout: JSON.stringify([{ name: "app-sc--r1", properties: { active: true } }]), stderr: "" };
    if (args.includes("start")) return { exitCode: 0, stdout: JSON.stringify({ name: "exec-1" }), stderr: "" };
    if (args.includes("execution")) return { exitCode: 0, stdout: JSON.stringify({ properties: { status: "Succeeded" } }), stderr: "" };
    return { exitCode: 0, stdout: "{}", stderr: "" };
  };
  await runRecoveryExercise({
    exercise: "DEPLOY-002-EX2", subscriptionId: "sub", resourceGroup: "rg", operator: { id: "op", type: "human" },
    authorisedOperators: ["op"], approval: { business_owner_id: "owner", at: "2026-01-15T11:00:00Z" },
    primaryApp: "app-sc", standbyJourneyJob: "job-we",
    runner, clock: () => new Date(Date.UTC(2026, 0, 15, 12, minute++)).toISOString(), record: (e) => log.push(e), sleep: async () => {},
  });
  assert.deepEqual(log.map((e) => e.type), ["exercise-opened", "business-owner-approval", "outage-injected", "failover-initiated", "workflow-restored"]);
  assert.equal(log[4].region, "francecentral", "the default standby region matches the deployed France Central standby");
  assert.equal(log[0].clock, "real");
  assert.ok(calls.indexOf("az containerapp revision deactivate --name app-sc --revision app-sc--r1 --resource-group rg --subscription sub") <
    calls.findIndex((c) => c.startsWith("az containerapp job start --name job-we")));
  assert.ok(calls.every((c) => c.includes("--subscription sub")));
  const evidence = buildRecoveryEvidence(log);
  assert.equal(evidence["recovery.exercise.clock"], "real");
  assert.equal(evidence["recovery.report.recovery_time"].status, "met");
  assert.equal(evidence["recovery.report.other_records_and_supporting_evidence_rpo"].status, "unknown");
});
