#!/usr/bin/env node
// Confirms that healthy or idle operation stays quiet: every enabled live alert rule's own query returns no rows
// over its window, and no live rule fired in the look-back period. Drill twins are excluded.
// Usage: npm run monitoring:noise-check -- --subscription <id> --environment test [--time-range 1d]
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { alertInstances, isDrillSignal, noiseFindings } from "../src/monitoring/drill-verification.ts";
import { args, clock, confirmSubscription, fail, runner } from "./cli.mjs";
import { environmentResourceGroup } from "./environment-resources.mjs";

const RANGES = { "1h": 3_600_000, "1d": 86_400_000, "7d": 7 * 86_400_000 };
const options = args({ environment: { type: "string" }, "resource-group": { type: "string" }, "time-range": { type: "string", default: "1d" } });

async function rest(method, url, body, resource) {
  const dir = body ? mkdtempSync(join(tmpdir(), "monitoring-noise-")) : null;
  try {
    const commandArgs = ["rest", "--method", method, "--url", url];
    if (resource) commandArgs.push("--resource", resource);
    if (body) {
      writeFileSync(join(dir, "body.json"), JSON.stringify(body));
      commandArgs.push("--body", `@${join(dir, "body.json")}`, "--headers", "content-type=application/json");
    }
    const result = await runner("az", commandArgs);
    if (result.exitCode !== 0) throw new Error(result.stderr.trim() || `az rest ${method} failed`);
    return JSON.parse(result.stdout);
  } finally {
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
}

async function main() {
  if (!RANGES[options["time-range"]]) throw new Error(`--time-range must be one of ${Object.keys(RANGES).join(", ")}`);
  await confirmSubscription(options.subscription);
  const group = environmentResourceGroup(options.environment, options.subscription, options["resource-group"]);
  const arm = `https://management.azure.com/subscriptions/${options.subscription}`;
  const rules = (await rest("get", `${arm}/resourceGroups/${group}/providers/Microsoft.Insights/scheduledQueryRules?api-version=2023-12-01`)).value ?? [];
  const workspaces = new Map();
  const evaluations = [];
  for (const rule of rules) {
    const signal = rule.tags?.signal ?? "";
    const enabled = rule.properties.enabled;
    if (!enabled || isDrillSignal(signal)) {
      evaluations.push({ ruleId: rule.id, signal, enabled, rows: 0 });
      continue;
    }
    const scope = rule.properties.scopes[0];
    if (!workspaces.has(scope)) workspaces.set(scope, (await rest("get", `https://management.azure.com${scope}?api-version=2023-09-01`)).properties.customerId);
    try {
      const result = await rest("post", `https://api.loganalytics.io/v1/workspaces/${workspaces.get(scope)}/query`,
        { query: rule.properties.criteria.allOf[0].query, timespan: rule.properties.windowSize }, "https://api.loganalytics.io");
      evaluations.push({ ruleId: rule.id, signal, enabled, rows: result.tables?.[0]?.rows?.length ?? 0 });
    } catch (error) {
      evaluations.push({ ruleId: rule.id, signal, enabled, rows: null, error: error.message });
    }
  }
  const since = new Date(Date.now() - RANGES[options["time-range"]]).toISOString();
  const alerts = alertInstances((await rest("get",
    `${arm}/providers/Microsoft.AlertsManagement/alerts?api-version=2019-05-05-preview&targetResourceGroup=${group}&timeRange=${options["time-range"]}&includeContext=false`)).value ?? []);
  const findings = noiseFindings(evaluations, alerts, since);
  const name = (id) => id.split("/").pop();
  process.stdout.write(`${JSON.stringify({
    event: "monitoring.noise-check", environment: options.environment, checkedAt: clock(), since,
    liveRulesEvaluated: evaluations.filter((rule) => rule.enabled && !isDrillSignal(rule.signal)).map((rule) => ({ rule: name(rule.ruleId), rows: rule.rows })),
    findings: findings.map((finding) => ({ rule: name(finding.ruleId), reason: finding.reason })),
  }, null, 2)}\n`);
  if (findings.length) process.exitCode = 1;
}

main().catch(fail);
