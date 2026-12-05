import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runCampaign } from "../../src/campaign/runner.ts";
import { scenarioById } from "../../src/campaign/registry.ts";
import { DirectoryEvidenceStore } from "../../src/campaign/evidence.ts";
import { fakePersonModel, withProduct } from "./support.mjs";
import { verdicts } from "./geo-support.mjs";

async function contract(id) {
  return JSON.parse(await readFile(new URL(`../../../oracle/contracts/${id}.json`, import.meta.url), "utf8"));
}

for (const [scenarioId, contractId, unobserved] of [
  // Locally the confirmation is the labelled simulation: it has no receipt and no pending state, so the checks that
  // need an actual secondary confirmation stay unobserved rather than being read off the simulation.
  ["geo-001", "GEO-001", ["confirmation-order", "pending-at-deadline", "premature-success", "recovered-after-failover"]],
  ["geo-002", "GEO-002", ["failed-replay-after-late-confirmation", "false-success", "new-retry", "recovered-after-failover"]],
]) {
  test(`${contractId} runs locally in both modes on the labelled simulation and leaves receipt-dependent checks unobserved`, async () => {
    const scenario = scenarioById(scenarioId);
    const expected = await contract(contractId);
    const directory = await mkdtemp(join(tmpdir(), "campaign-geo-"));
    try {
      await withProduct(async (target) => {
        const summary = await runCampaign({
          campaignId: "GEOLOCAL", profile: "developer-local", target: { target, simulatedSecondaryConfirmation: "positive", warmupSeconds: 0 },
          environmentProfile: "local-loopback", applicationVersion: "test", release: null, scenarios: [scenario],
          modes: ["scripted", "model-driven"], model: fakePersonModel([scenario]), evidence: new DirectoryEvidenceStore(directory),
        });
        for (const mode of ["scripted", "model-driven"]) {
          const read = async (name) => JSON.parse(await readFile(join(directory, "campaigns", "GEOLOCAL", "tenders", scenarioId, mode, name), "utf8"));
          const record = await read("run-record.json");
          assert.equal(summary.runs.find((run) => run.mode === mode).status, "completed", JSON.stringify(record.stages.filter((stage) => stage.status !== "completed")));
          const file = await read("oracle-observations.json");
          assert.equal(file.contract_id, contractId);
          assert.deepEqual(file.observations.map((item) => [item.surface, item.evidence]).sort(), expected.checks.map((check) => [check.surface, check.evidence]).sort());
          const acting = record.stages.map((stage) => stage.actor.identity);
          for (const item of file.observations.filter((entry) => entry.source)) assert.equal(acting.includes(item.source.identity), false, item.source.identity);
          const judged = verdicts(expected, file);
          assert.deepEqual(Object.keys(judged).filter((id) => judged[id] === "inconclusive").sort(), unobserved);
          assert.deepEqual(Object.keys(judged).filter((id) => judged[id] === "fail"), [], JSON.stringify(file.observations.filter((item) => item.available), null, 1));
        }
      });
    } finally { await rm(directory, { recursive: true, force: true }); }
  });
}
