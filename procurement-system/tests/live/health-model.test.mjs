import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFile } from "node:fs/promises";

const workspace = process.env.AZURE_LOG_ANALYTICS_WORKSPACE_ID;
const template = await readFile(new URL("../../infrastructure/modules/health-model.kql", import.meta.url), "utf8");
const FLOWS = ["create-approve", "publish", "submit-offer", "clarify", "negotiate", "evaluate", "award"];

let token;
async function states(fixture) {
  if (!token) {
    const az = process.platform === "win32" ? "az.cmd" : "az";
    token = execFileSync(az, ["account", "get-access-token", "--resource", "https://api.loganalytics.io", "--query", "accessToken", "-o", "tsv"], {
      encoding: "utf8", shell: process.platform === "win32",
    }).trim();
  }
  const probes = (fixture.probes ?? []).flatMap(([kind, entity, outcome, count = 1, drill = false]) =>
    Array.from({ length: count }, () => `"${kind}.probe", "${entity}", "${outcome}", "${drill}"`));
  const requestFixture = `let requestFixture = range i from 1 to ${fixture.requests} step 1
| extend TimeGenerated=now(), _ResourceId="fixture", Name="POST /cases",
  Properties=pack("deployment.environment", "${fixture.environment ?? "test"}", "monitoring.drill", "${fixture.drill ? "true" : "false"}",
                  "request.outcome", iff(i <= ${fixture.failures}, "failed", "completed"));`;
  const dependencyFixture = `let dependencyFixture = union
  (range i from 1 to ${fixture.heartbeat ?? 1} step 1 | extend Name="workload.heartbeat", outcome="completed", entity="", drill="false"),
  (range i from 1 to ${fixture.modelFailures ?? 0} step 1 | extend Name="model.dependency", outcome="failed", entity="", drill="false"),
  (range i from 1 to ${fixture.modelCompleted ?? 0} step 1 | extend Name="model.dependency", outcome="completed", entity="", drill="false"),
  (datatable(Name:string, entity:string, outcome:string, drill:string)[${probes.join(", ")}])
| extend TimeGenerated=now(), _ResourceId="fixture",
  Properties=pack("deployment.environment", "test", "monitoring.drill", drill, "dependency.outcome", outcome,
                  "component.name", entity, "flow.name", entity, "probe.outcome", outcome);`;
  const query = `${requestFixture}\n${dependencyFixture}\n${template
    .replaceAll("__REQUESTS__", "requestFixture")
    .replaceAll("__DEPENDENCIES__", "dependencyFixture")
    .replaceAll("__INSIGHTS__", "fixture")
    .replaceAll("__ENVIRONMENT__", "test")
    .replaceAll("__REGION__", "swedencentral")
    .replaceAll("__HEARTBEAT_EXPECTED__", "true")}`;
  const response = await fetch(`https://api.loganalytics.io/v1/workspaces/${encodeURIComponent(workspace)}/query`, {
    method: "POST", headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
    body: JSON.stringify({ query }),
  });
  const result = await response.json();
  assert.ok(response.ok, JSON.stringify(result));
  return new Map(result.tables[0].rows.map((row) => [`${row[1]}:${row[2]}`, row[3]]));
}

test("regional health KQL preserves threshold, isolation and rollup semantics", { skip: !workspace }, async () => {
  const cases = [
    { requests: 19, failures: 19, expected: "unknown", region: "unknown" },
    { requests: 20, failures: 2, expected: "healthy", region: "unknown" },
    { requests: 20, failures: 3, expected: "degraded", region: "degraded" },
    { requests: 20, failures: 20, expected: "unhealthy", region: "unhealthy" },
    { requests: 20, failures: 0, heartbeat: 0, expected: "unknown", region: "unknown" },
    { requests: 20, failures: 0, drill: true, expected: "unknown", region: "unknown" },
    { requests: 20, failures: 0, environment: "other", expected: "unknown", region: "unknown" },
    { requests: 20, failures: 0, modelFailures: 20, expected: "healthy", region: "unhealthy", foundry: "unhealthy" },
  ];
  for (const fixture of cases) {
    const result = await states(fixture);
    assert.equal(result.get("component:container-app"), fixture.expected, JSON.stringify(fixture));
    assert.equal(result.get("region:system"), fixture.region, JSON.stringify(fixture));
    assert.equal(result.get("component:foundry"), fixture.foundry ?? "unknown", JSON.stringify(fixture));
    assert.equal(result.get("flow:clarify"), fixture.region === "unhealthy" ? "unhealthy" : fixture.region, JSON.stringify(fixture));
    assert.equal(result.get("component:sql"), "unknown");
  }
});

test("probe signals decide component and flow health, and undeployed components never do", { skip: !workspace }, async () => {
  const healthy = [
    ["component", "sql", "completed"], ["component", "key-vault", "completed"], ["component", "evidence-registry", "completed"],
    ["component", "sql-failover-group", "not-configured"], ["component", "x-road", "not-configured"], ["component", "fabric-refresh", "not-configured"],
    ...FLOWS.map((flow) => ["flow", flow, "completed"]),
  ];
  const base = { requests: 20, failures: 0, modelCompleted: 20 };
  const cases = [
    { probes: healthy, expect: { "component:sql": "healthy", "component:x-road": "not-deployed", "component:sql-failover-group": "not-deployed",
      "flow:submit-offer": "healthy", "flow:award": "healthy", "region:system": "healthy" } },
    { probes: healthy.filter(([kind]) => kind === "component"), expect: { "flow:award": "unknown", "region:system": "unknown" } },
    { probes: [...healthy, ["component", "key-vault", "failed"]], expect: { "component:key-vault": "degraded", "flow:publish": "degraded", "region:system": "degraded" } },
    { probes: [...healthy, ["component", "key-vault", "failed", 2]], expect: { "component:key-vault": "unhealthy", "flow:publish": "unhealthy", "region:system": "unhealthy" } },
    { probes: [...healthy, ["flow", "negotiate", "failed", 2]], expect: { "flow:negotiate": "unhealthy", "flow:award": "healthy", "region:system": "unhealthy" } },
    { probes: [...healthy, ["component", "sql-failover-group", "failed", 2]], expect: { "component:sql-failover-group": "unhealthy", "flow:submit-offer": "unhealthy", "flow:publish": "healthy" } },
    { probes: [...healthy, ["component", "sql", "failed", 2, true]], expect: { "component:sql": "healthy", "region:system": "healthy" } },
    { probes: [...healthy, ["component", "container-app", "failed", 2], ["component", "foundry", "failed", 2]],
      expect: { "component:container-app": "unhealthy", "component:foundry": "unhealthy", "flow:publish": "unhealthy" } },
    { requests: 3, probes: [...healthy, ["component", "container-app", "completed"]], expect: { "component:container-app": "healthy", "flow:publish": "healthy" } },
    { requests: 3, probes: healthy, expect: { "component:container-app": "unknown", "flow:publish": "unknown" } },
  ];
  for (const fixture of cases) {
    const result = await states({ ...base, ...fixture });
    for (const [key, state] of Object.entries(fixture.expect)) assert.equal(result.get(key), state, `${key} in ${JSON.stringify(fixture.probes.slice(-1))}`);
  }
});
