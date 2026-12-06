import { test, after } from "node:test";
import assert from "node:assert/strict";
import { InMemorySpanExporter } from "@opentelemetry/sdk-trace-node";
import { SpanKind } from "@opentelemetry/api";
import { configureTelemetry, flushTelemetry, shutdownTelemetry } from "../../src/monitoring/telemetry.ts";
import { drillScenario, runDrillScenario, DRILL_SCENARIOS } from "../../src/monitoring/drill-scenarios.ts";
import { DRILL_TWINS, drillLifecycle, drillStartBody, noiseFindings } from "../../src/monitoring/drill-verification.ts";

// Each scenario must produce the span shape its live alert rule evaluates, marked as drill telemetry, and must
// not produce the shape another twin evaluates; otherwise one drill would fire several twins.
const exporter = new InMemorySpanExporter();
await configureTelemetry(exporter, {
  DEPLOYMENT_ENVIRONMENT: "test", DEPLOYMENT_REGION: "swedencentral", MONITORING_DRILL: "true",
  RELEASE_IMAGE: `registry.invalid/app@sha256:${"a".repeat(64)}`, AGENT_VERSION: "b".repeat(40),
});
after(shutdownTelemetry);

async function drill(scenario, options) {
  await flushTelemetry();
  exporter.reset();
  const result = await runDrillScenario(scenario, options);
  await flushTelemetry();
  const spans = exporter.getFinishedSpans();
  assert.ok(spans.length > 0);
  assert.ok(spans.every((span) => span.attributes["monitoring.drill"] === true), "every drill span must be excluded from live rules");
  assert.ok(spans.every((span) => span.attributes["deployment.environment"] === "test"));
  return { result, spans, named: (name) => spans.filter((span) => span.name === name) };
}

test("the drill scenario defaults to dependency failures and rejects unknown scenarios", () => {
  assert.equal(drillScenario(undefined), "dependency-failures");
  assert.equal(drillScenario(" agent-stuck "), "agent-stuck");
  assert.throws(() => drillScenario("missing-heartbeat"), /MONITORING_DRILL_SCENARIO/);
});

test("dependency-failures drives failed model dependencies with no agent run", async () => {
  const { result, named } = await drill("dependency-failures", { count: 20 });
  await result.close();
  const dependencies = named("model.dependency");
  assert.equal(dependencies.length, 20);
  assert.ok(dependencies.every((span) => span.attributes["dependency.outcome"] === "failed"));
  assert.equal(named("agent.run").length, 0);
});

test("agent-latency completes real agent runs above the live p95 threshold without failing dependencies", async () => {
  const { result, named } = await drill("agent-latency", { count: 20, latencyMs: 300 });
  await result.close();
  const runs = named("agent.run");
  assert.equal(runs.length, 20);
  assert.ok(runs.every((span) => span.attributes["agent.outcome"] === "proposed"));
  assert.ok(runs.every((span) => Number(span.attributes["agent.duration_ms"]) >= 300));
  const dependencies = named("model.dependency");
  assert.equal(dependencies.length, 20);
  assert.ok(dependencies.every((span) => span.attributes["dependency.outcome"] !== "failed"), "must not trip the dependency twin");
  assert.equal(named("agent.started").length, 20);
});

test("agent-stuck leaves a started run without its completion, as a killed replica would", async () => {
  const { result, named } = await drill("agent-stuck", { stuckTimeoutMs: 200 });
  assert.equal(result.abandoned, true);
  const [started] = named("agent.started");
  assert.ok(started.attributes["run.id"]);
  assert.equal(started.attributes["execution.timeout_ms"], 3 * 200 + 40_000);
  assert.equal(named("agent.run").length, 0, "the stuck rule needs a started run with no agent.run");
  assert.equal(named("model.dependency").length, 0);
  // The test process does not exit, so release the hung call to let the run settle.
  await result.close();
});

test("request-failures records failed server requests on a business-shaped route", async () => {
  const { result, spans } = await drill("request-failures", { count: 20 });
  await result.close();
  const requests = spans.filter((span) => span.kind === SpanKind.SERVER);
  assert.equal(requests.length, 20);
  assert.ok(requests.every((span) => span.name === "GET /cases" && span.attributes["request.outcome"] === "failed"));
  assert.equal(spans.filter((span) => span.name === "agent.run" || span.name === "model.dependency").length, 0);
});

test("every drill scenario has a twin and the start body only adds the scenario to the drill job", () => {
  assert.deepEqual(Object.keys(DRILL_TWINS).sort(), [...DRILL_SCENARIOS].sort());
  const container = { name: "monitoring-drill", image: "x", env: [{ name: "MONITORING_DRILL", value: "true" }, { name: "MONITORING_DRILL_SCENARIO", value: "old" }] };
  assert.deepEqual(drillStartBody(container, "agent-stuck").containers[0].env,
    [{ name: "MONITORING_DRILL", value: "true" }, { name: "MONITORING_DRILL_SCENARIO", value: "agent-stuck" }]);
  assert.throws(() => drillStartBody({ name: "app", env: [] }, "agent-stuck"), /not the test-only monitoring drill/);
});

test("the drill lifecycle ignores earlier instances and reports fired then resolved", () => {
  const rule = "/x/alert-twin";
  const old = { ruleId: rule, condition: "Resolved", firedAt: "2026-01-01T09:00:00Z", resolvedAt: "2026-01-01T09:10:00Z" };
  assert.equal(drillLifecycle([old], rule, "2026-01-01T10:00:00Z").state, "waiting");
  assert.equal(drillLifecycle([old, { ruleId: rule.toUpperCase(), condition: "Fired", firedAt: "2026-01-01T10:05:00Z" }], rule, "2026-01-01T10:00:00Z").state, "fired");
  assert.deepEqual(drillLifecycle([{ ruleId: rule, condition: "Resolved", firedAt: "2026-01-01T10:05:00Z", resolvedAt: "2026-01-01T10:20:00Z" }], rule, "2026-01-01T10:00:00Z"),
    { state: "resolved", firedAt: "2026-01-01T10:05:00Z", resolvedAt: "2026-01-01T10:20:00Z" });
});

test("the noise check flags live rules with rows, errors or fired alerts and ignores drill twins and disabled rules", () => {
  const since = "2026-01-01T00:00:00Z";
  const evaluations = [
    { ruleId: "/r/quiet", signal: "agent-failures", enabled: true, rows: 0 },
    { ruleId: "/r/rows", signal: "request-failures", enabled: true, rows: 2 },
    { ruleId: "/r/error", signal: "agent-stuck", enabled: true, rows: null, error: "bad query" },
    { ruleId: "/r/fired", signal: "missing-heartbeat", enabled: true, rows: 0 },
    { ruleId: "/r/twin", signal: "controlled-drill-latency", enabled: true, rows: 5 },
    { ruleId: "/r/off", signal: "cross-region-failures", enabled: false, rows: 3 },
  ];
  const alerts = [
    { ruleId: "/r/fired", condition: "Resolved", firedAt: "2026-01-01T01:00:00Z", resolvedAt: "2026-01-01T01:15:00Z" },
    { ruleId: "/r/twin", condition: "Fired", firedAt: "2026-01-01T02:00:00Z" },
  ];
  assert.deepEqual(noiseFindings(evaluations, alerts, since), [
    { ruleId: "/r/rows", reason: "violating-rows" }, { ruleId: "/r/error", reason: "query-error" }, { ruleId: "/r/fired", reason: "fired" },
  ]);
});
