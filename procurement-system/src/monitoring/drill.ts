import { createServer } from "node:http";
import { FoundryInferenceClient, InferenceUnavailable } from "../agent-runtime/inference.ts";
import { initializeTelemetry, flushTelemetry, shutdownTelemetry, signal } from "./telemetry.ts";

if (process.env.DEPLOYMENT_ENVIRONMENT !== "test" || process.env.MONITORING_DRILL !== "true") {
  throw new Error("The controlled monitoring drill is permitted only in test");
}
await initializeTelemetry();
const stub = createServer((_req, res) => {
  res.writeHead(503, { "content-type": "application/json" });
  res.end('{"error":{"code":"controlled-outage"}}');
});
await new Promise<void>((resolve) => stub.listen(0, "127.0.0.1", resolve));
const address = stub.address();
if (!address || typeof address === "string") throw new Error("Drill stub did not bind");
try {
  const client = new FoundryInferenceClient({
    endpoint: `http://127.0.0.1:${address.port}`, deployment: "controlled-drill",
    modelName: "controlled-drill", modelVersion: "1", getToken: async () => "non-secret-loopback-drill",
  });
  for (let i = 0; i < 20; i++) {
    try { await client.complete({ messages: [{ role: "user", content: "synthetic monitoring drill" }] }); }
    catch (error) {
      if (!(error instanceof InferenceUnavailable) || error.message !== "Foundry returned HTTP 503") throw error;
    }
  }
  signal("monitoring.drill", { "drill.failures": 20 });
  await flushTelemetry();
  console.log(JSON.stringify({ event: "monitoring.drill.completed", expectedFailures: 20, businessEndpointsCalled: false }));
} finally {
  await new Promise<void>((resolve, reject) => stub.close((error) => error ? reject(error) : resolve()));
  await shutdownTelemetry();
}
