import { test } from "node:test";
import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

// Each test file is its own process, so this selects the two-region storage mode for these runs only.
process.env.WORKSPACE_STORAGE = "azure-sql-checkpoint";
process.env.OFFER_CONFIRMATION_MODE = "geo-secondary";

const { regionalDatastore } = await import("../support/regional-datastore.mjs");
const { openCheckpointWorkspace } = await import("../../src/storage/checkpoint.ts");
const { initializeWorkspace } = await import("../../src/storage/initialize.ts");
const { createOfficerServer } = await import("../../src/officer-workspace/server.ts");
const { runCampaign } = await import("../../src/campaign/runner.ts");
const { scenarioById } = await import("../../src/campaign/registry.ts");
const { DirectoryEvidenceStore } = await import("../../src/campaign/evidence.ts");
const { fakeProductInference } = await import("./support.mjs");
const { verdicts } = await import("./geo-support.mjs");

// The scenario runs against the product on a modelled two-region datastore whose secondary confirms at once, so the
// timing under test comes only from the exercise schedule, as it does against a real failover group.
async function twoRegionRun(scenarioId, contractId, timeoutMs) {
  process.env.OFFER_CONFIRMATION_TIMEOUT_MS = String(timeoutMs);
  const directory = await mkdtemp(join(tmpdir(), "campaign-geo-"));
  const seed = join(directory, "seed.sqlite");
  const db = new DatabaseSync(seed);
  initializeWorkspace(db);
  db.close();
  const store = await openCheckpointWorkspace(regionalDatastore(await readFile(seed)).repository, initializeWorkspace);
  const server = createOfficerServer(store, fakeProductInference(), { syntheticHarness: true });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  try {
    const summary = await runCampaign({
      campaignId: "GEOTWO", profile: "developer-local", target: { target: `http://127.0.0.1:${server.address().port}`, warmupSeconds: 0 },
      environmentProfile: "modelled-two-region", applicationVersion: "test", release: null, scenarios: [scenarioById(scenarioId)],
      modes: ["scripted"], model: null, evidence: new DirectoryEvidenceStore(directory),
    });
    const read = async (name) => JSON.parse(await readFile(join(directory, "campaigns", "GEOTWO", "tenders", scenarioId, "scripted", name), "utf8"));
    const record = await read("run-record.json");
    assert.equal(summary.runs[0].status, "completed", JSON.stringify(record.stages.filter((stage) => stage.status !== "completed")));
    const file = await read("oracle-observations.json");
    const contract = JSON.parse(await readFile(new URL(`../../../oracle/contracts/${contractId}.json`, import.meta.url), "utf8"));
    return { file, judged: verdicts(contract, file) };
  } finally {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
    await store.close();
    await rm(directory, { recursive: true, force: true });
  }
}

const notPassing = (judged) => Object.fromEntries(Object.entries(judged).filter(([, verdict]) => verdict !== "pass"));

test("GEO-001 against a two-region datastore observes the pending snapshot, the confirmation order and the timely outcome", async () => {
  const { file, judged } = await twoRegionRun("geo-001", "GEO-001", 30_000);
  assert.deepEqual(notPassing(judged), { "recovered-after-failover": "inconclusive" }, JSON.stringify(file.observations, null, 1));
});

test("GEO-002 against a two-region datastore observes the permanent timeout failure, the late confirmation and the accepted retry", async () => {
  const { file, judged } = await twoRegionRun("geo-002", "GEO-002", 1_000);
  assert.deepEqual(notPassing(judged), { "recovered-after-failover": "inconclusive" }, JSON.stringify(file.observations, null, 1));
});
