import { createServer, type Server } from "node:http";
import { DatabaseSync } from "node:sqlite";
import { FoundryInferenceClient, InferenceUnavailable } from "../agent-runtime/inference.ts";
import { runAgent, type AgentDefinition } from "../agent-runtime/runtime.ts";
import { initializeWorkspace } from "../storage/initialize.ts";
import { flushTelemetry, observeRequest } from "./telemetry.ts";

// Each scenario drives the real instrumented code path (inference client, agent runtime or request wrapper)
// against a loopback stub, so the drill twin rule evaluates the same span shape as its live rule.
// No business endpoint, real model or persisted procurement state is touched.
export const DRILL_SCENARIOS = ["dependency-failures", "agent-latency", "agent-stuck", "request-failures"] as const;
export type DrillScenario = typeof DRILL_SCENARIOS[number];

export function drillScenario(value: string | undefined): DrillScenario {
  const scenario = value?.trim() || "dependency-failures";
  if (!(DRILL_SCENARIOS as readonly string[]).includes(scenario)) {
    throw new Error(`MONITORING_DRILL_SCENARIO must be one of ${DRILL_SCENARIOS.join(", ")}`);
  }
  return scenario as DrillScenario;
}

export type DrillOptions = { count?: number; latencyMs?: number; stuckTimeoutMs?: number };
export type DrillResult = {
  scenario: DrillScenario;
  signals: number;
  // true when a run was deliberately left without its agent.run completion; the caller must exit without
  // ending it, as a crashed replica would.
  abandoned: boolean;
  close(): Promise<void>;
};

const COMPLETION = JSON.stringify({ choices: [{ finish_reason: "stop", message: { content: '{"summary":"synthetic drill"}' } }],
  usage: { prompt_tokens: 1, completion_tokens: 1 }, model: "controlled-drill" });

const drillAgent: AgentDefinition<Record<string, never>, { summary: string }> = {
  agentId: "monitoring-drill", agentVersion: "monitoring-drill@1",
  instructions: "Synthetic monitoring drill. Respond with JSON only.",
  permittedActions: ["prepare-monitoring-drill"],
  outputSchema: { type: "object", additionalProperties: false, required: ["summary"], properties: { summary: { type: "string" } } },
  renderInput: () => "synthetic monitoring drill",
  proposeActions: (output) => [{ action: "prepare-monitoring-drill", summary: "Synthetic drill proposal", payload: output }],
};

async function listen(server: Server): Promise<string> {
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("Drill stub did not bind");
  return `http://127.0.0.1:${address.port}`;
}

const closer = (server: Server) => async () => {
  server.closeAllConnections();
  await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
};

function client(endpoint: string): FoundryInferenceClient {
  return new FoundryInferenceClient({
    endpoint, deployment: "controlled-drill", modelName: "controlled-drill", modelVersion: "1",
    getToken: async () => "non-secret-loopback-drill",
  });
}

function drillDatabase(): DatabaseSync {
  const db = new DatabaseSync(":memory:");
  initializeWorkspace(db);
  db.prepare("INSERT INTO cases VALUES (?, ?, ?, 1, ?)").run(
    "MONITORING-DRILL-SYNTHETIC", "synthetic monitoring drill", "monitoring-drill-operator", new Date().toISOString());
  return db;
}

const agentContext = (db: DatabaseSync, inference: FoundryInferenceClient, timeoutMs: number) => ({
  db, inference, timeoutMs, requesterAuthorised: true,
  caseReference: "MONITORING-DRILL-SYNTHETIC", requestedBy: "monitoring-drill-operator",
});

export async function runDrillScenario(scenario: DrillScenario, options: DrillOptions = {}): Promise<DrillResult> {
  const count = options.count ?? 20;
  if (scenario === "dependency-failures") {
    const stub = createServer((_req, res) => {
      res.writeHead(503, { "content-type": "application/json" });
      res.end('{"error":{"code":"controlled-outage"}}');
    });
    const inference = client(await listen(stub));
    for (let i = 0; i < count; i++) {
      try { await inference.complete({ messages: [{ role: "user", content: "synthetic monitoring drill" }] }); }
      catch (error) {
        if (!(error instanceof InferenceUnavailable) || error.message !== "Foundry returned HTTP 503") throw error;
      }
    }
    return { scenario, signals: count, abandoned: false, close: closer(stub) };
  }

  if (scenario === "agent-latency") {
    // Valid completions that arrive after the live rule's 60-second p95 threshold.
    const latencyMs = options.latencyMs ?? 62_000;
    const stub = createServer((_req, res) => {
      const timer = setTimeout(() => { res.setHeader("content-type", "application/json"); res.end(COMPLETION); }, latencyMs);
      res.once("close", () => clearTimeout(timer));
    });
    const inference = client(await listen(stub));
    const db = drillDatabase();
    const runs = await Promise.all(Array.from({ length: count }, () =>
      runAgent(drillAgent, {}, agentContext(db, inference, latencyMs + 30_000))));
    db.close();
    const unexpected = runs.filter((run) => run.status !== "proposed");
    if (unexpected.length) throw new Error(`Latency drill expected proposed runs, got ${unexpected.map((run) => run.status).join(",")}`);
    return { scenario, signals: count, abandoned: false, close: closer(stub) };
  }

  if (scenario === "agent-stuck") {
    // The model call never answers. Once agent.started is exported the caller exits without ending agent.run,
    // which is the telemetry a crashed or killed replica leaves behind.
    let received!: () => void;
    const requested = new Promise<void>((resolve) => { received = resolve; });
    const stub = createServer(() => received());
    const inference = client(await listen(stub));
    const db = drillDatabase();
    const settled = runAgent(drillAgent, {}, agentContext(db, inference, options.stuckTimeoutMs ?? 20_000))
      .catch(() => undefined).finally(() => db.close());
    await requested;
    await flushTelemetry();
    return { scenario, signals: 1, abandoned: true, close: async () => { await closer(stub)(); await settled; } };
  }

  const app = createServer((req, res) => observeRequest(req, res, () => {
    res.writeHead(503, { "content-type": "text/plain" });
    res.end("controlled outage");
  }));
  const url = await listen(app);
  for (let i = 0; i < count; i++) {
    const response = await fetch(`${url}/cases`);
    await response.arrayBuffer();
    if (response.status !== 503) throw new Error("Availability drill stub did not fail");
  }
  return { scenario, signals: count, abandoned: false, close: closer(app) };
}
