import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { runHealthDrills } from "../../src/monitoring/health-drill.ts";

const job = {
  id: "/subscriptions/sub/resourceGroups/rg-procurement-test-synthetic/providers/Microsoft.App/jobs/job-procurement-tst-pri-health",
  name: "job-procurement-tst-pri-health", tags: { "procurement-region-role": "primary" },
  properties: { template: { containers: [{ name: "health-probe", image: "cr.azurecr.io/p@sha256:abc", command: ["node", "src/monitoring/probe.ts"],
    env: [{ name: "DEPLOYMENT_ENVIRONMENT", value: "test" }, { name: "SYNTHETIC_ACCESS_KEY", secretRef: "synthetic-access-key" }, { name: "HEALTH_PROBE_FLOWS", value: "false" }] }] } },
};
const ruleId = "/subscriptions/sub/resourceGroups/rg/providers/Microsoft.Insights/scheduledQueryRules/alert-procurement-tst-zycb3j-health-unhealthy";

// A fake Azure where each started fault raises the signal on the next poll, fires the alert on the one after, and
// resolves it on the next read.
function azure({ baselineFired = false, fires = true } = {}) {
  const calls = [], bodies = [];
  let clock = Date.parse("2026-01-01T00:00:00Z"), alert;
  const respond = (value) => ({ exitCode: 0, stdout: JSON.stringify(value), stderr: "" });
  const runner = async (command, args) => {
    const line = args.join(" ");
    calls.push(line);
    const body = args[args.indexOf("--body") + 1];
    if (args.includes("--body")) bodies.push(JSON.parse(readFileSync(body.slice(1), "utf8")));
    if (line.startsWith("containerapp job list")) return respond([job, { ...job, name: "job-procurement-tst-pri-journey", properties: { template: { containers: [{ name: "private-journey" }] } } }]);
    if (line.startsWith("monitor log-analytics workspace list")) return respond([{ customerId: "ws", location: "swedencentral" }]);
    if (line.startsWith("resource list")) return respond([{ id: ruleId, name: "alert-procurement-tst-zycb3j-health-unhealthy" }, { id: "x", name: "alert-procurement-tst-zycb3j-health-degraded" }]);
    if (line.includes("/start?")) { alert = { stage: 0, start: clock }; return respond({ name: "job-procurement-tst-pri-health-abc12" }); }
    if (line.includes("api.loganalytics.io")) return respond({ tables: [{ rows: [[alert ? 2 : 0]] }] });
    if (line.includes("Microsoft.AlertsManagement/alerts?")) {
      const value = [];
      if (baselineFired) value.push({ id: "/alerts/old", properties: { essentials: { monitorCondition: "Fired", startDateTime: "2025-12-31T00:00:00Z" } } });
      if (alert && fires && alert.stage++ >= 1 && !alert.resolved) value.push({ id: "/alerts/a1", properties: { essentials: { monitorCondition: "Fired", startDateTime: new Date(clock).toISOString() } } });
      return respond({ value });
    }
    if (line.includes("/alerts/a1?")) { alert.resolved = true; return respond({ id: "/alerts/a1", properties: { essentials: { monitorCondition: "Resolved", monitorConditionResolvedDateTime: new Date(clock).toISOString() } } }); }
    if (line.includes("Microsoft.App/jobs/") && args.includes("get")) return respond(job);
    return { exitCode: 1, stdout: "", stderr: `unexpected ${line}` };
  };
  return { runner, calls, bodies, now: () => new Date(clock), sleep: async (ms) => { clock += ms; } };
}
const input = (fake, extra) => ({ runner: fake.runner, now: fake.now, sleep: fake.sleep, subscriptionId: "sub",
  resourceGroup: "rg-procurement-test-synthetic", environment: "test", pollMs: 60_000, ...extra });

test("drills are test-only, name health-model entities, and plan without starting anything", async () => {
  const fake = azure();
  await assert.rejects(runHealthDrills(input(fake, { environment: "qualification", entities: ["sql"], execute: true })), /test environment only/);
  await assert.rejects(runHealthDrills(input(fake, { entities: ["database"], execute: true })), /Not a health-model entity/);
  const plan = await runHealthDrills(input(fake, { entities: ["sql", "award"], execute: false }));
  assert.deepEqual(plan.map((r) => [r.entity, r.status]), [["sql", "planned"], ["award", "planned"]]);
  assert.match(plan[0].reason, /job-procurement-tst-pri-health.*HEALTH_PROBE_FAULT=sql.*health-unhealthy/);
  assert.ok(!fake.calls.some((c) => /start|post/.test(c)), "planning only reads");
});

test("each drill starts the deployed probe with the fault, and passes when the alert fires and then resolves", async () => {
  const fake = azure();
  const events = [];
  const results = await runHealthDrills(input(fake, { entities: ["key-vault", "negotiate"], execute: true, log: (e) => events.push(e) }));
  assert.deepEqual(results.map((r) => [r.entity, r.status]), [["key-vault", "passed"], ["negotiate", "passed"]]);
  const starts = fake.bodies.filter((b) => b.containers);
  const env = (i) => Object.fromEntries(starts[i].containers[0].env.map(({ name, value, secretRef }) => [name, value ?? `secret:${secretRef}`]));
  assert.deepEqual(env(0), { DEPLOYMENT_ENVIRONMENT: "test", SYNTHETIC_ACCESS_KEY: "secret:synthetic-access-key", HEALTH_PROBE_FLOWS: "false", HEALTH_PROBE_FAULT: "key-vault", HEALTH_PROBE_ROUNDS: "2" });
  assert.equal(env(1).HEALTH_PROBE_FLOWS, "true", "a flow drill wakes the app");
  assert.equal(starts[0].containers[0].image, job.properties.template.containers[0].image, "the start keeps the deployed container");
  assert.ok(fake.bodies.some((b) => /component\.name"\]\) == "key-vault"/.test(b.query ?? "")));
  assert.deepEqual(events.map((e) => e.type).filter((t) => t !== "drills-opened"),
    ["fault-started", "signal-observed", "alert-fired", "drill-passed", "fault-started", "signal-observed", "alert-fired", "drill-passed"]);
});

test("a drill fails when the alert never fires, and none runs while the region is already alerting", async () => {
  const silent = await runHealthDrills(input(azure({ fires: false }), { entities: ["sql", "x-road"], execute: true, detectTimeoutMs: 5 * 60_000 }));
  assert.deepEqual(silent.map((r) => [r.entity, r.status, r.reason]), [["sql", "failed", "alert-not-fired"]], "later drills don't run after a failure");
  const busy = azure({ baselineFired: true });
  const blocked = await runHealthDrills(input(busy, { entities: ["sql"], execute: true }));
  assert.deepEqual(blocked.map((r) => [r.status, r.reason]), [["failed", "baseline-alert-already-fired"]]);
  assert.ok(!busy.calls.some((c) => c.includes("/start?")));
});
