import { test, after } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { DatabaseSync } from "node:sqlite";
import { spawnSync } from "node:child_process";
import { cpSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { InMemorySpanExporter } from "@opentelemetry/sdk-trace-node";
import { SpanKind, SpanStatusCode } from "@opentelemetry/api";
import { configureTelemetry, observeRequest, flushTelemetry, shutdownTelemetry, requestLabel, signal } from "../../src/monitoring/telemetry.ts";
import { initializeWorkspace } from "../../src/storage/initialize.ts";
import { runAgent } from "../../src/agent-runtime/runtime.ts";
import { FoundryInferenceClient, InferenceUnavailable } from "../../src/agent-runtime/inference.ts";

const exporter = new InMemorySpanExporter();
await configureTelemetry(exporter, {
  DEPLOYMENT_ENVIRONMENT: "test", DEPLOYMENT_REGION: "swedencentral",
  RELEASE_IMAGE: `registry.invalid/app@sha256:${"a".repeat(64)}`, AGENT_VERSION: "b".repeat(40),
});
after(shutdownTelemetry);
const secret = "private-prompt-bid-user-cookie";
const definition = {
  agentId: "requirement-structuring", agentVersion: "fixture-1", instructions: secret,
  permittedActions: ["prepare-test-draft"], outputSchema: { type: "object", required: ["summary"], properties: { summary: { type: "string" } } },
  renderInput: () => secret,
  proposeActions: (output) => [{ action: "prepare-test-draft", summary: secret, payload: output }],
};
function database() {
  const db = new DatabaseSync(":memory:");
  initializeWorkspace(db);
  db.prepare("INSERT OR IGNORE INTO cases VALUES (?, ?, ?, 1, ?)").run(
    "CASE-001-SYNTHETIC", "synthetic monitoring fixture", "officer-case-001", new Date().toISOString());
  return db;
}
function runContext(db, inference, requesterAuthorised = true) {
  return { db, inference, requesterAuthorised, caseReference: "CASE-001-SYNTHETIC", requestedBy: "officer-case-001" };
}
async function listen(server) {
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  return `http://127.0.0.1:${server.address().port}`;
}
const close = (server) => new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
const spans = async () => { await flushTelemetry(); return exporter.getFinishedSpans(); };
const serialise = (values) => JSON.stringify((Array.isArray(values) ? values : [values]).map((span) => ({
  name: span.name, attributes: span.attributes, events: span.events, resource: span.resource.attributes, status: span.status,
})));

test("a real HTTP request, agent lifecycle and model dependency correlate without exporting payloads or caller identifiers", async () => {
  const db = database();
  const model = createServer((_req, res) => {
    res.setHeader("content-type", "application/json");
    res.end(JSON.stringify({ choices: [{ finish_reason: "stop", message: { content: JSON.stringify({ summary: secret }) } }],
      usage: { prompt_tokens: 12, completion_tokens: 7, prompt_tokens_details: { cached_tokens: 3 } }, model: secret }));
  });
  const endpoint = await listen(model);
  const client = new FoundryInferenceClient({ endpoint, deployment: "test", modelName: "gpt-4.1-mini", modelVersion: "1", getToken: async () => secret });
  let result;
  const app = createServer((req, res) => observeRequest(req, res, () => {
    runAgent(definition, { content: secret }, runContext(db, client)).then((value) => {
      result = value;
      res.end(secret);
    }).catch(() => { res.statusCode = 500; res.end(); });
  }));
  const url = await listen(app);
  try {
    await (await fetch(`${url}/cases/${secret}?password=${secret}`, {
      headers: { authorization: `Bearer ${secret}`, cookie: secret, traceparent: `00-${"c".repeat(32)}-${"d".repeat(16)}-01` },
    })).text();
    assert.equal(result.status, "proposed");
    const recorded = await spans();
    const request = recorded.find((span) => span.kind === SpanKind.SERVER);
    const run = recorded.find((span) => span.name === "agent.run");
    const dependency = recorded.find((span) => span.name === "model.dependency");
    assert.equal(request.name, "GET /cases");
    assert.equal(run.spanContext().traceId, request.spanContext().traceId);
    assert.equal(dependency.spanContext().traceId, request.spanContext().traceId);
    assert.notEqual(request.spanContext().traceId, "c".repeat(32));
    assert.equal(dependency.parentSpanContext.spanId, run.spanContext().spanId);
    assert.equal(run.attributes["action.applied"], false);
    assert.equal(run.attributes["approval.waiting"], true);
    assert.equal(dependency.attributes["model.input_tokens"], 12);
    assert.equal(dependency.attributes["model.cached_input_tokens"], 3);
    assert.equal(run.attributes["release.digest"], "a".repeat(64));
    assert.ok(recorded.some((span) => span.name === "agent.started" && span.attributes["run.id"] === result.runId));
    assert.ok(!serialise(recorded).includes(secret));
    assert.ok(recorded.every((span) => span.events.length === 0));
    // Verify the Azure export wire shape, not just the OpenTelemetry in-memory representation.
    process.env.APPLICATIONINSIGHTS_STATSBEAT_DISABLED = "true";
    const { AzureMonitorTraceExporter } = await import("@azure/monitor-opentelemetry-exporter");
    const { createHttpHeaders } = await import("@azure/core-rest-pipeline");
    let envelopes;
    const azure = new AzureMonitorTraceExporter({
      connectionString: "InstrumentationKey=00000000-0000-0000-0000-000000000001;IngestionEndpoint=https://monitor.invalid",
      disableOfflineStorage: true,
      httpClient: { async sendRequest(request) {
        envelopes = JSON.parse(request.body);
        return { request, status: 200, headers: createHttpHeaders({ "content-type": "application/json" }),
          bodyAsText: JSON.stringify({ itemsReceived: envelopes.length, itemsAccepted: envelopes.length, errors: [] }) };
      } },
    });
    try {
      const exported = await new Promise((resolve) => azure.export(recorded, resolve));
      assert.equal(exported.code, 0, exported.error?.message);
      const wireRun = envelopes.find((item) => item.data.baseData.name === "agent.run");
      const wireDependency = envelopes.find((item) => item.data.baseData.name === "model.dependency");
      assert.equal(wireRun.data.baseType, "RemoteDependencyData");
      assert.equal(wireRun.data.baseData.properties["agent.outcome"], "proposed");
      assert.equal(wireDependency.data.baseData.properties["model.input_tokens"], "12");
      assert.equal(wireRun.tags["ai.operation.id"], request.spanContext().traceId);
      assert.ok(envelopes.some((item) => item.data.baseType === "RequestData"));
      assert.ok(!JSON.stringify(envelopes).includes(secret));
    } finally { await azure.shutdown(); }
  } finally { await close(app); await close(model); db.close(); exporter.reset(); }
});

test("safe refusals, policy holds, approval waits and execution failures have distinct operational outcomes", async () => {
  const db = database();
  const binding = { provider: "fake", deployment: "fixture", modelName: "fixture", modelVersion: "1", endpointHost: "fixture.invalid" };
  const client = (reply) => ({ binding, complete: async () => {
    if (reply instanceof Error) throw reply;
    return { content: JSON.stringify(reply), servedModel: null, usage: null };
  } });
  try {
    await runAgent(definition, {}, runContext(db, client({ summary: secret }), false));
    await runAgent({ ...definition, proposeActions: () => [] }, {}, runContext(db, client({ summary: secret })));
    await runAgent(definition, {}, runContext(db, client(new InferenceUnavailable("Foundry content filter blocked the request"))));
    await runAgent(definition, {}, runContext(db, client(new Error(secret))));
    const runs = (await spans()).filter((span) => span.name === "agent.run");
    assert.deepEqual(runs.map((span) => span.attributes["agent.outcome"]), ["blocked", "held", "refused", "failed"]);
    assert.deepEqual(runs.map((span) => span.status.code), [SpanStatusCode.OK, SpanStatusCode.OK, SpanStatusCode.OK, SpanStatusCode.ERROR]);
    assert.ok(!serialise(runs).includes(secret));
  } finally { db.close(); exporter.reset(); }
});

test("retry and exhausted-throttle signals remain separate and contain no provider response body", async () => {
  let attempts = 0;
  const server = createServer((_req, res) => {
    attempts++;
    res.writeHead(429, { "content-type": "application/json", "retry-after-ms": "1" });
    res.end(JSON.stringify({ error: { code: secret } }));
  });
  const endpoint = await listen(server);
  try {
    const client = new FoundryInferenceClient({ endpoint, deployment: "fixture", modelName: "fixture", modelVersion: "1", getToken: async () => secret });
    await assert.rejects(client.complete({ messages: [{ role: "user", content: secret }] }), /HTTP 429/);
    assert.equal(attempts, 3);
    const [dependency] = (await spans()).filter((span) => span.name === "model.dependency");
    assert.equal(dependency.attributes["dependency.throttle_count"], 3);
    assert.equal(dependency.attributes["dependency.outcome"], "failed");
    assert.equal(dependency.attributes["dependency.http_status"], 429);
    assert.ok(!serialise(dependency).includes(secret));
  } finally { await close(server); exporter.reset(); }
});

test("unrecognised request methods and routes collapse to a bounded label", () => {
  assert.equal(requestLabel({ method: secret, url: `/${secret}?${secret}` }), "OTHER /other");
});

test("export failure is visible without logging the exporter error payload or retrying business work", async () => {
  const messages = [];
  const originalExport = exporter.export;
  const originalError = console.error;
  exporter.export = (_spans, callback) => callback({ code: 1, error: new Error(secret) });
  console.error = (message) => messages.push(String(message));
  try {
    signal("workload.heartbeat");
    await assert.rejects(flushTelemetry());
    assert.ok(messages.some((message) => message.includes("monitoring.export.failed")));
    assert.ok(messages.some((message) => message.includes('"retryBusinessOperation":false')));
    assert.ok(messages.every((message) => !message.includes(secret)));
  } finally { exporter.export = originalExport; console.error = originalError; exporter.reset(); }
});

test("unconfigured agent modules load without node_modules in the isolated seeded source tree", () => {
  const isolated = mkdtempSync(join(tmpdir(), "procurement-monitoring-import-"));
  try {
    cpSync(new URL("../../src", import.meta.url), join(isolated, "src"), { recursive: true });
    writeFileSync(join(isolated, "package.json"), '{"type":"module"}');
    const imports = ["agent-runtime/inference.ts", "agent-runtime/runtime.ts", "monitoring/telemetry.ts"]
      .map((file) => `await import(${JSON.stringify(pathToFileURL(join(isolated, "src", file)).href)});`).join("\n");
    const result = spawnSync(process.execPath, ["--input-type=module", "-e", imports], {
      encoding: "utf8", timeout: 20_000,
    });
    assert.equal(result.status, 0, result.stderr);
  } finally { rmSync(isolated, { recursive: true, force: true }); }
});
