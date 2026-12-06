import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { runCampaign } from "../../src/campaign/runner.ts";
import { scenarioById } from "../../src/campaign/registry.ts";
import { DirectoryEvidenceStore } from "../../src/campaign/evidence.ts";
import { fakePersonModel, withProduct } from "./support.mjs";

const scenario = scenarioById("deploy-002");

async function campaign(run, fixtures) {
  if (fixtures) process.env.CONTROLLED_RECOVERY_FIXTURES = fixtures; else delete process.env.CONTROLLED_RECOVERY_FIXTURES;
  const directory = await mkdtemp(join(tmpdir(), "campaign-recovery-"));
  try {
    await withProduct(async (target) => {
      const summary = await runCampaign({
        campaignId: "RECOVERYTEST", profile: "ci-local", target: { target, simulatedSecondaryConfirmation: "positive", warmupSeconds: 0 },
        environmentProfile: "local-loopback", applicationVersion: "test", release: null, scenarios: [scenario],
        modes: ["scripted", "model-driven"], model: fakePersonModel([scenario]), evidence: new DirectoryEvidenceStore(directory),
      });
      const read = async (mode, name) => JSON.parse(await readFile(join(directory, "campaigns", "RECOVERYTEST", "tenders", "deploy-002", mode, name), "utf8"));
      await run({ summary, read });
    });
  } finally {
    delete process.env.CONTROLLED_RECOVERY_FIXTURES;
    await rm(directory, { recursive: true, force: true });
  }
}

test("DEPLOY-002 runs the controlled-clock exercise in both modes and observes every check from the product's own record", async () => {
  const contract = JSON.parse(await readFile(new URL("../../../oracle/contracts/DEPLOY-002.json", import.meta.url), "utf8"));
  assert.deepEqual(scenario.profiles, ["ci-local"], "a controlled clock is not run in a deployed environment");
  await campaign(async ({ summary, read }) => {
    for (const mode of ["scripted", "model-driven"]) {
      const record = await read(mode, "run-record.json");
      assert.equal(summary.runs.find((run) => run.mode === mode).status, "completed", JSON.stringify(record.stages.filter((stage) => stage.status !== "completed")));
      const file = await read(mode, "oracle-observations.json");
      assert.equal(file.contract_id, "DEPLOY-002");
      assert.deepEqual(file.observations.map((item) => [item.surface, item.evidence]).sort(), contract.checks.map((check) => [check.surface, check.evidence]).sort());
      const acting = record.stages.map((stage) => stage.actor.identity);
      for (const item of file.observations) {
        assert.equal(item.available, true, item.evidence);
        assert.equal(acting.includes(item.source.identity), false);
      }
      const value = (evidence) => file.observations.find((item) => item.evidence === evidence).value;
      // The test's own definition: outage 07:00, failover 07:20, restored 10:30, so 210 minutes against a 240-minute target.
      assert.deepEqual(value("recovery.exercise.timestamps"),
        { outage_start: "2026-04-07T07:00:00Z", failover_initiated: "2026-04-07T07:20:00Z", workflow_restored: "2026-04-07T10:30:00Z" });
      assert.deepEqual(value("recovery.report.recovery_time"), { measured_minutes_from_outage: 210, target_minutes: 240, status: "met" });
      assert.equal(value("recovery.report.recovery_time.status"), "met");
      assert.deepEqual(value("recovery.submission.recovered"), { submission: "TEST-FIXTURE-OFFER", present_after_failover: true });
      assert.equal(value("recovery.exercise.failover_authority").actor_id, "recovery-operator-002");
      assert.equal(value("recovery.report.other_records_and_supporting_evidence_rpo.status"), "unknown");
    }
  }, fileURLToPath(new URL("./fixtures", import.meta.url)));
});

test("without a prepared exercise definition no exercise exists and every observation is unavailable", async () => {
  await campaign(async ({ read }) => {
    const record = await read("scripted", "run-record.json");
    assert.equal(record.stages[0].actions.length, 1, "the controller tried to open the exercise once");
    const file = await read("scripted", "oracle-observations.json");
    assert.equal(file.observations.length, 13);
    assert.equal(file.observations.every((item) => item.available === false && !("value" in item)), true);
  }, join(tmpdir(), "no-such-controlled-recovery-fixtures"));
});
