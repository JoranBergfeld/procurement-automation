// Runs the GEO-001 and GEO-002 campaign scenarios, scripted, against this release on loopback with the configured
// checkpoint datastore, and prints what each run observed. It is a live check of the scenarios against a real
// failover group; it does not judge them and is not a campaign. It never listens beyond 127.0.0.1.
import { once } from "node:events";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { connectCheckpointRepository } from "../storage/azure-sql.ts";
import { openCheckpointWorkspace } from "../storage/checkpoint.ts";
import { initializeWorkspace } from "../storage/initialize.ts";
import { runCampaign } from "../campaign/runner.ts";
import { scenarioById } from "../campaign/registry.ts";
import { DirectoryEvidenceStore } from "../campaign/evidence.ts";

if (process.env.WORKSPACE_STORAGE !== "azure-sql-checkpoint") throw new Error("WORKSPACE_STORAGE=azure-sql-checkpoint is required");
const { createOfficerServer } = await import("../officer-workspace/server.ts");
const store = await openCheckpointWorkspace(await connectCheckpointRepository(process.env), initializeWorkspace);
const server = createOfficerServer(store);
server.listen(0, "127.0.0.1");
await once(server, "listening");
const address = server.address();
if (!address || typeof address === "string") throw new Error("Server did not bind a TCP port");
const directory = await mkdtemp(join(tmpdir(), "geo-scenario-check-"));
const campaignId = `GEOCHECK${Date.now().toString(36).toUpperCase()}`;
let failed = false;
try {
  const ids = ["geo-001", "geo-002"];
  const scenarios = ids.map((id) => {
    const scenario = scenarioById(id);
    if (!scenario) throw new Error(`Scenario ${id} is not registered`);
    return scenario;
  });
  const summary = await runCampaign({
    campaignId, profile: "developer-local", target: { target: `http://127.0.0.1:${address.port}`, warmupSeconds: 0 },
    environmentProfile: "loopback-release-on-configured-datastore", applicationVersion: process.env.RELEASE_IMAGE ?? "unknown", release: null,
    scenarios, modes: ["scripted"], model: null, evidence: new DirectoryEvidenceStore(directory),
  });
  for (const id of ids) {
    const run = summary.runs.find((item: { scenario_id: string }) => item.scenario_id === id);
    const path = join(directory, "campaigns", campaignId, "tenders", id, "scripted", "oracle-observations.json");
    const observations = await readFile(path, "utf8").then((text) => JSON.parse(text), () => null);
    failed ||= run?.status !== "completed";
    console.log(JSON.stringify({ check: "geo-scenario", scenario: id, at: new Date().toISOString(), confirmation_mode: process.env.OFFER_CONFIRMATION_MODE ?? null,
      journey_status: run?.status ?? "unknown", reason: run?.reason ?? null, synthetic_only: true, oracle_observations: observations }));
  }
} catch (error) {
  failed = true;
  console.log(JSON.stringify({ check: "geo-scenario", status: "failed", reason: (error as Error).message }));
} finally {
  server.closeAllConnections();
  await new Promise((done) => server.close(done));
  await store.close();
  await rm(directory, { recursive: true, force: true });
}
process.exitCode = failed ? 1 : 0;
