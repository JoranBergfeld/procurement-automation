import { test } from "node:test";
import assert from "node:assert/strict";
import { buildRegionalRecoveryEvidence, runRegionalRecoveryExercise } from "../../src/deployment/regional-recovery.ts";

// Azure is unavailable locally. This models only its boundary: a failover group whose primary role moves when asked,
// and one journey per region that reports what that region can read and the marker offer it submitted.
function sandbox({ loseAcknowledgedMarker = false, standbyNeverRecovers = false, evidenceLost = false } = {}) {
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
        evidence_consistency: { status: evidenceLost && role === "standby" ? "inconsistent" : "consistent", decisions_checked: 4, inconsistency_count: evidenceLost && role === "standby" ? 1 : 0 },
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
  assert.deepEqual(evidence["recovery.submission.recovered"], { submission: "RECOVERY-M1", present_after_failover: true });
  assert.deepEqual(evidence["recovery.submission.recovered_detail"], { status: "accepted", supporting_evidence_integrity: "verified" });
  assert.equal(evidence["recovery.evidence_consistency"].after_failover.status, "consistent");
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

test("decisions whose supporting evidence did not survive the failover leave an evidence gap and stop the failback", async () => {
  const { calls, log, input } = sandbox({ evidenceLost: true });
  const result = await runRegionalRecoveryExercise(input);
  assert.equal(result.status, "restored-with-evidence-gap");
  const evidence = buildRegionalRecoveryEvidence(log);
  assert.equal(evidence["recovery.exercise.outcome"], "restored-with-evidence-gap");
  assert.equal(evidence["recovery.evidence_consistency"].after_failover.status, "inconsistent");
  assert.ok(!calls.some((call) => call.includes("set-primary --name fog --server sql-pri")));
});

test("in a Container Apps environment the journey output is read from the workspace and the primary revisions are stopped and restored", async () => {
  const { containerAppsPlatform } = await import("../../src/deployment/recovery-platforms.ts");
  const { readFileSync } = await import("node:fs");
  const calls = [];
  const journey = { status: "succeeded", case_reference: "JOURNEY-1-SYNTHETIC", offer_recovery: { status: "accepted" } };
  const list = (key) => ({
    "containerapp list": [
      { name: "ca-pri", location: "Sweden Central", tags: { "procurement-region-role": "primary" } },
      { name: "ca-sby", location: "France Central", tags: { "procurement-region-role": "warm-standby" } }],
    "containerapp job list": [
      { name: "job-pri-journey", tags: { "procurement-region-role": "primary" }, properties: { template: { containers: [{ name: "private-journey" }] } } },
      { name: "job-sby-journey", tags: { "procurement-region-role": "warm-standby" }, properties: { template: { containers: [{ name: "private-journey" }] } } },
      { name: "job-migrate", tags: { "procurement-store-job": "migrate" } }],
    "sql server list": [
      { name: "sql-pri", tags: { "procurement-datastore-role": "primary" } }, { name: "sql-sby", tags: { "procurement-datastore-role": "secondary" } }],
    "sql failover-group list": [{ name: "fog" }],
    "monitor log-analytics workspace": [{ customerId: "ws" }],
    "containerapp revision list": [{ name: "ca-pri--r1", properties: { active: true } }, { name: "ca-pri--r0", properties: { active: false } }],
    "containerapp job start": { name: "job-sby-journey-x1" },
    "containerapp job execution": { properties: { status: "Succeeded" } },
  })[key];
  let logReads = 0;
  const runner = async (command, args) => {
    calls.push([command, ...args].join(" "));
    if (args[0] === "rest") {
      const { query } = JSON.parse(readFileSync(args[args.indexOf("--body") + 1].slice(1), "utf8"));
      assert.match(query, /JobName == 'job-sby-journey' and ContainerGroupName startswith 'job-sby-journey-x1-'/);
      // The first read finds nothing yet: completed job output reaches the workspace late.
      const rows = ++logReads === 1 ? [] : [["starting"], [JSON.stringify(journey)]];
      return { exitCode: 0, stdout: JSON.stringify({ tables: [{ rows }] }), stderr: "" };
    }
    const body = list(args.slice(0, 3).join(" ")) ?? list(args.slice(0, 2).join(" "));
    return { exitCode: 0, stdout: JSON.stringify(body ?? {}), stderr: "" };
  };
  const platform = await containerAppsPlatform({ runner, subscriptionId: "sub", resourceGroup: "rg", sleep: async () => {} });
  assert.deepEqual(platform.servers, { primary: "sql-pri", standby: "sql-sby", failoverGroup: "fog" });
  assert.deepEqual([platform.primaryRegion, platform.standbyRegion], ["swedencentral", "francecentral"]);
  assert.deepEqual(await platform.runJourney("standby"), { execution: "job-sby-journey-x1", status: "Succeeded", output: journey });
  assert.equal(logReads, 2);
  await platform.injectOutage();
  await platform.restorePrimaryTier();
  const changes = calls.filter((call) => /revision (de)?activate/.test(call));
  assert.deepEqual(changes.map((call) => call.split(" --resource-group")[0]), [
    "az containerapp revision deactivate --name ca-pri --revision ca-pri--r1",
    "az containerapp revision activate --name ca-pri --revision ca-pri--r1",
  ]);
  assert.ok(calls.filter((call) => !call.startsWith("az rest")).every((call) => call.includes("--resource-group rg --subscription sub")));
});

test("the drill's evidence can be laid out as a one-run campaign whose recorded hashes match the files", async () => {
  const { recoveryCampaignEvidence } = await import("../../src/deployment/recovery-observations.ts");
  const { createHash } = await import("node:crypto");
  const { log, input } = sandbox();
  await runRegionalRecoveryExercise(input);
  const logText = log.map((event) => JSON.stringify(event)).join("\n");
  const options = { campaignId: "DEPLOY-002-LIVE", operator: "recovery-operator-002", operatorType: "human", environment: "qualification", applicationVersion: "test", logText };
  const files = recoveryCampaignEvidence(log, { ...options, restored: true, reason: "" });
  const run = "campaigns/DEPLOY-002-LIVE/tenders/deploy-002-regional-recovery-exercise/scripted";
  const summary = JSON.parse(files["campaigns/DEPLOY-002-LIVE/summary.json"]);
  const record = JSON.parse(files[`${run}/run-record.json`]);
  const observations = JSON.parse(files[`${run}/oracle-observations.json`]);
  assert.equal(record.status, "completed");
  assert.equal(record.contract_id, "DEPLOY-002");
  assert.equal(observations.format, "campaign-oracle-observations/v1");
  const sha = (text) => createHash("sha256").update(text).digest("hex");
  assert.equal(summary.runs[0].evidence.oracle_observations.sha256, sha(files[`${run}/oracle-observations.json`]));
  assert.equal(summary.runs[0].evidence.observations.sha256, sha(files[`${run}/observations.json`]));
  assert.equal(observations.observations.find((item) => item.evidence === "recovery.report.ledger_digest.sla_backed_15_minute_guarantee").value, false);
  const stopped = JSON.parse(recoveryCampaignEvidence(log, { ...options, restored: false, reason: "the standby region did not serve the journey" })[`${run}/run-record.json`]);
  assert.equal(stopped.status, "incomplete");
});

test("a release whose journey does not report the evidence check is not failed over at all", async () => {
  const { calls, log, input } = sandbox();
  const older = { ...input.platform, runJourney: async (role) => {
    const run = await input.platform.runJourney(role);
    delete run.output.evidence_consistency;
    return run;
  } };
  const result = await runRegionalRecoveryExercise({ ...input, platform: older });
  assert.equal(result.status, "aborted-before-outage");
  assert.ok(!calls.some((call) => call.includes("set-primary") || call === "platform outage"));
  assert.equal(buildRegionalRecoveryEvidence(log)["recovery.exercise.outcome"], null);
});
