// Runs this release's own application on loopback against the configured checkpoint datastore and submits one
// recovery marker offer through it. It is the smallest live check that the deployed identity, the failover group
// and the offer confirmation boundary work together; it never listens beyond 127.0.0.1.
import { once } from "node:events";
import { connectCheckpointRepository } from "../storage/azure-sql.ts";
import { openCheckpointWorkspace } from "../storage/checkpoint.ts";
import { initializeWorkspace } from "../storage/initialize.ts";
import { runJourney } from "./journey.ts";

if (process.env.WORKSPACE_STORAGE !== "azure-sql-checkpoint") throw new Error("WORKSPACE_STORAGE=azure-sql-checkpoint is required");
const { createOfficerServer } = await import("../officer-workspace/server.ts");
const store = await openCheckpointWorkspace(await connectCheckpointRepository(process.env), initializeWorkspace);
const server = createOfficerServer(store);
server.listen(0, "127.0.0.1");
await once(server, "listening");
const address = server.address();
if (!address || typeof address === "string") throw new Error("Server did not bind a TCP port");
try {
  const identity = process.env.JOURNEY_IDENTITY;
  const recoveryIdentity = process.env.JOURNEY_RECOVERY_OPERATOR;
  if (!identity || !recoveryIdentity) throw new Error("JOURNEY_IDENTITY and JOURNEY_RECOVERY_OPERATOR are required");
  const result = await runJourney({
    target: `http://127.0.0.1:${address.port}`, accessKey: process.env.SYNTHETIC_ACCESS_KEY ?? "",
    expectedImage: process.env.RELEASE_IMAGE ?? "", identity, recoveryIdentity,
    checkRelease: false, warmupSeconds: 0, attemptTimeoutMs: 60_000, requireOfferConfirmation: true,
  });
  console.log(JSON.stringify({ check: "offer-confirmation-boundary", status: result.status, at: new Date().toISOString(),
    confirmation_mode: process.env.OFFER_CONFIRMATION_MODE ?? null, synthetic_only: true, ...result.details }));
  process.exitCode = result.status === "succeeded" ? 0 : 1;
} catch (error) {
  console.log(JSON.stringify({ check: "offer-confirmation-boundary", status: "failed", reason: (error as Error).message }));
  process.exitCode = 1;
} finally {
  server.closeAllConnections();
  await new Promise((done) => server.close(done));
  await store.close();
}
