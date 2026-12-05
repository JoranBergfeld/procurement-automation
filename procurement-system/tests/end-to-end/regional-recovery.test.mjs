import { test } from "node:test";
import assert from "node:assert/strict";
import { buildRegionalRecoveryEvidence, runRegionalRecoveryExercise } from "../../src/deployment/regional-recovery.ts";

// Azure is unavailable locally. This models only its boundary: a failover group whose primary role moves when asked,
// and one journey per region that reports what that region can read and the marker offer it submitted.
function sandbox({ loseAcknowledgedMarker = false, standbyNeverRecovers = false } = {}) {
  const calls = [];
  let primary = "sql-pri";
  let minute = 0;
  const markers = [];
  const cases = [];
  const clock = () => new Date(Date.UTC(2026, 11, 6, 9, minute++)).toISOString();
  const runner = async (command, args) => {
    const call = [command, ...args].join(" ");
    calls.push(call);
    const server = args[args.indexOf("--server") + 1];
    if (call.includes("failover-group set-primary")) primary = server;
    if (call.includes("failover-group")) {
      return { exitCode: 0, stdout: JSON.stringify({ replicationRole: server === primary ? "Primary" : "Secondary", readWriteEndpoint: { failoverPolicy: "Manual" } }), stderr: "" };
    }
    return { exitCode: 1, stdout: "", stderr: `unexpected call ${call}` };
  };
  let run = 0;
  const platform = {
    primaryRegion: "swedencentral", standbyRegion: "francecentral",
    async injectOutage() { calls.push("platform outage"); return "primary application revisions deactivated"; },
    async restorePrimaryTier() { calls.push("platform restore"); },
    async runJourney(role) {
      calls.push(`platform journey ${role}`);
      const writable = (role === "primary") === (primary === "sql-pri");
      if (!writable || (standbyNeverRecovers && role === "standby")) return { execution: `exec-${++run}`, status: "Failed", output: null };
      const readable = markers.filter((m) => !(loseAcknowledgedMarker && role === "standby"));
      const marker = { action_id: `RECOVERY-M${markers.length + 1}`, http_status: 201, status: "accepted", acknowledged: true,
        secondary_confirmation: "positive-geo-secondary", submitted_at: clock(), responded_at: clock() };
      const reference = `JOURNEY-${cases.length + 1}-SYNTHETIC`;
      const output = {
        status: "succeeded", case_reference: reference, case_created_at: clock(),
        journey_cases_readable_before: { total: cases.length, latest: [...cases] },
        offer_recovery: { status: "accepted", confirmation_mode: "geo-secondary", marker,
          readable_before_marker: { total: readable.length, accepted: readable.length, latest: readable.map((m) => ({
            action_id: m.action_id, status: "accepted", acknowledged: true, secondary_confirmation: "positive-geo-secondary",
            evidence_integrity: "verified", primary_committed_at: m.submitted_at, confirmed_at: m.submitted_at,
            secondary_server: m.secondary })) } },
      };
      markers.push({ ...marker, secondary: primary === "sql-pri" ? "sql-sby" : "sql-pri" });
      cases.push(reference);
      return { execution: `exec-${++run}`, status: "Succeeded", output };
    },
  };
  const log = [];
  const input = {
    exercise: "DEPLOY-002-LIVE", subscriptionId: "sub", resourceGroup: "rg", operator: { id: "recovery-operator-002", type: "human" },
    authorisedOperators: ["recovery-operator-002"], approval: { business_owner_id: "business-owner-002", at: "2026-12-06T08:00:00Z" },
    failoverGroup: "fog", primaryServer: "sql-pri", standbyServer: "sql-sby", environment: "qualification",
    platform, runner, clock, record: (event) => { log.push(event); }, sleep: async () => {},
  };
  return { calls, log, input };
}

test("a regional exercise fails SQL over and back and shows the acknowledged offer survived both", async () => {
  const { calls, log, input } = sandbox();
  const result = await runRegionalRecoveryExercise(input);
  assert.equal(result.status, "restored");
  const order = (fragment) => calls.findIndex((call) => call.includes(fragment));
  assert.ok(order("platform journey primary") < order("platform outage"), "an offer is acknowledged before the outage");
  assert.ok(order("platform outage") < order("failover-group set-primary --name fog --server sql-sby"));
  assert.ok(order("set-primary --name fog --server sql-sby") < order("platform journey standby"));
  assert.ok(order("platform journey standby") < order("set-primary --name fog --server sql-pri"), "failback follows verified recovery");
  assert.ok(order("set-primary --name fog --server sql-pri") < order("platform restore"));
  assert.ok(calls.filter((call) => call.startsWith("az ")).every((call) => call.includes("--subscription sub") && !call.includes("allow-data-loss")));

  const evidence = buildRegionalRecoveryEvidence(log);
  assert.equal(evidence["recovery.exercise.outcome"], "restored");
  assert.deepEqual(evidence["recovery.exercise.failover_authority"], {
    exercise: "DEPLOY-002-LIVE", actor_id: "recovery-operator-002", actor_type: "human", authorized_at_action: true,
    business_owner_approval_before_action: true, business_owner_id: "business-owner-002",
  });
  assert.deepEqual(evidence["recovery.submission.acknowledgement"],
    { submission: "RECOVERY-M1", secondary_confirmed_before_acknowledgement: true, acknowledged_before_outage: true });
  assert.deepEqual(evidence["recovery.submission.recovered"],
    { submission: "RECOVERY-M1", present_after_failover: true, status: "accepted", supporting_evidence_integrity: "verified" });
  assert.equal(evidence["recovery.geo.reverse_direction_confirmation"].secondary_server, "sql-pri",
    "after failover the fence confirms on the former primary");
  assert.deepEqual(evidence["recovery.geo.after_failback"].accepted_markers_readable, ["RECOVERY-M1", "RECOVERY-M2"]);
  assert.equal(evidence["recovery.report.other_records_and_supporting_evidence_rpo"].status, "no-loss-observed-in-planned-failover");
  assert.equal(evidence["recovery.report.other_records_and_supporting_evidence_rpo"].sampled_record, "JOURNEY-1-SYNTHETIC");
  assert.equal(evidence["recovery.report.recovery_time"].status, "met");
  assert.equal(evidence["recovery.sql_failover"].failover.to_server, "sql-sby");
  assert.equal(evidence["recovery.sql_failover"].failback.to_server, "sql-pri");
  assert.deepEqual(evidence["recovery.report.ledger_digest"], { status: "unverified", sla_backed_15_minute_guarantee: false });
  assert.equal(evidence["recovery.report.production_sla_proven"], false);
});

test("an acknowledged offer missing after failover is reported as lost, and the exercise does not fail back over it", async () => {
  const { calls, log, input } = sandbox({ loseAcknowledgedMarker: true });
  const result = await runRegionalRecoveryExercise(input);
  assert.equal(result.status, "restored-with-evidence-gap");
  const evidence = buildRegionalRecoveryEvidence(log);
  assert.equal(evidence["recovery.submission.recovered"].present_after_failover, false);
  assert.equal(evidence["recovery.exercise.outcome"], "restored-with-evidence-gap");
  assert.ok(!calls.some((call) => call.includes("set-primary --name fog --server sql-pri")), "the failed-over state is kept for investigation");
});

test("a standby that never serves the journey is not restored and has no measured recovery time", async () => {
  const { log, input } = sandbox({ standbyNeverRecovers: true });
  const result = await runRegionalRecoveryExercise({ ...input, journeyAttempts: 2 });
  assert.equal(result.status, "not-restored");
  const evidence = buildRegionalRecoveryEvidence(log);
  assert.equal(evidence["recovery.exercise.outcome"], "not-restored");
  assert.equal(evidence["recovery.report.recovery_time"], null);
  assert.equal(evidence["recovery.submission.recovered"], null);
});

test("the exercise refuses to start unless the designated primary holds the primary role", async () => {
  const { calls, input } = sandbox();
  await assert.rejects(runRegionalRecoveryExercise({ ...input, primaryServer: "sql-sby", standbyServer: "sql-pri" }), /primary role/);
  assert.ok(!calls.some((call) => call.includes("set-primary") || call.startsWith("platform")));
});
