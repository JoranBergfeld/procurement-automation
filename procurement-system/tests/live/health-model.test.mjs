import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFile } from "node:fs/promises";

const workspace = process.env.AZURE_LOG_ANALYTICS_WORKSPACE_ID;
const template = await readFile(new URL("../../infrastructure/modules/health-model.kql", import.meta.url), "utf8");

test("regional health KQL preserves threshold, isolation and rollup semantics", { skip: !workspace }, async () => {
  const az = process.platform === "win32" ? "az.cmd" : "az";
  const token = execFileSync(az, ["account", "get-access-token", "--resource", "https://api.loganalytics.io", "--query", "accessToken", "-o", "tsv"], {
    encoding: "utf8", shell: process.platform === "win32",
  }).trim();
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
    const requestFixture = `let requestFixture = range i from 1 to ${fixture.requests} step 1
| extend TimeGenerated=now(), _ResourceId="fixture", Name="POST /cases",
  Properties=pack("deployment.environment", "${fixture.environment ?? "test"}", "monitoring.drill", "${fixture.drill ? "true" : "false"}",
                  "request.outcome", iff(i <= ${fixture.failures}, "failed", "completed"));`;
    const dependencyFixture = `let dependencyFixture = union
  (range i from 1 to ${fixture.heartbeat ?? 1} step 1 | extend Name="workload.heartbeat", outcome="completed"),
  (range i from 1 to ${fixture.modelFailures ?? 0} step 1 | extend Name="model.dependency", outcome="failed")
| extend TimeGenerated=now(), _ResourceId="fixture",
  Properties=pack("deployment.environment", "test", "monitoring.drill", "false", "dependency.outcome", outcome);`;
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
    const states = new Map(result.tables[0].rows.map((row) => [`${row[1]}:${row[2]}`, row[3]]));
    assert.equal(states.get("component:container-app"), fixture.expected, JSON.stringify(fixture));
    assert.equal(states.get("region:system"), fixture.region, JSON.stringify(fixture));
    assert.equal(states.get("component:foundry"), fixture.foundry ?? "unknown", JSON.stringify(fixture));
    assert.equal(states.get("flow:clarify"), fixture.region === "unhealthy" ? "unhealthy" : fixture.region, JSON.stringify(fixture));
    assert.equal(states.get("component:sql"), "unknown");
  }
});
