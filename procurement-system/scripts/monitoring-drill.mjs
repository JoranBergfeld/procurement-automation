#!/usr/bin/env node
// Runs one controlled monitoring drill scenario in the test environment and waits for its twin alert to fire and resolve.
// Usage: npm run monitoring:drill -- --subscription <id> --scenario agent-latency [--resource-group <rg>] --execute
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DRILL_SCENARIOS, drillScenario } from "../src/monitoring/drill-scenarios.ts";
import { DRILL_TWINS, alertInstances, drillLifecycle, drillStartBody } from "../src/monitoring/drill-verification.ts";
import { args, clock, confirmSubscription, fail, runner } from "./cli.mjs";
import { environmentResourceGroup } from "./environment-resources.mjs";

const ARM = "https://management.azure.com";
const options = args({
  scenario: { type: "string" }, "resource-group": { type: "string" }, job: { type: "string" },
  "timeout-minutes": { type: "string", default: "45" }, "fire-only": { type: "boolean", default: false },
});
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function arm(method, path, body) {
  const dir = body ? mkdtempSync(join(tmpdir(), "monitoring-drill-")) : null;
  try {
    const commandArgs = ["rest", "--method", method, "--url", `${ARM}${path}`];
    if (body) {
      writeFileSync(join(dir, "body.json"), JSON.stringify(body));
      commandArgs.push("--body", `@${join(dir, "body.json")}`, "--headers", "content-type=application/json");
    }
    const result = await runner("az", commandArgs);
    if (result.exitCode !== 0) throw new Error(`az rest ${method} failed: ${result.stderr.trim()}`);
    return result.stdout.trim() ? JSON.parse(result.stdout) : {};
  } finally {
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
}

async function main() {
  const scenario = drillScenario(options.scenario);
  await confirmSubscription(options.subscription);
  const group = environmentResourceGroup("test", options.subscription, options["resource-group"]);
  const base = `/subscriptions/${options.subscription}/resourceGroups/${group}`;
  const jobs = (await arm("get", `${base}/providers/Microsoft.App/jobs?api-version=2024-03-01`)).value ?? [];
  const job = jobs.find((candidate) => options.job ? candidate.name === options.job : candidate.name.endsWith("-monitor"));
  if (!job) throw new Error("No monitoring drill job found; it exists only in test with the application deployed");
  const rules = (await arm("get", `${base}/providers/Microsoft.Insights/scheduledQueryRules?api-version=2023-12-01`)).value ?? [];
  const twins = rules.filter((rule) => rule.tags?.signal === DRILL_TWINS[scenario]);
  if (twins.length === 0) throw new Error(`Twin rule ${DRILL_TWINS[scenario]} is not deployed`);
  const body = drillStartBody(job.properties.template.containers[0], scenario);
  const plan = { scenario, job: job.name, twinRules: twins.map((rule) => rule.name) };
  if (!options.execute) {
    process.stdout.write(`${JSON.stringify({ ...plan, dryRun: true })}\n`);
    return;
  }

  const startedAt = clock();
  const execution = await arm("post", `${job.id}/start?api-version=2024-03-01`, body);
  process.stdout.write(`${JSON.stringify({ event: "drill.started", ...plan, execution: execution.name, startedAt })}\n`);
  const deadline = Date.now() + Number(options["timeout-minutes"]) * 60_000;
  const twinId = twins[0].id;
  let last = "waiting";
  while (Date.now() < deadline) {
    await sleep(60_000);
    const alerts = alertInstances((await arm("get",
      `/subscriptions/${options.subscription}/providers/Microsoft.AlertsManagement/alerts?api-version=2019-05-05-preview&targetResourceGroup=${group}&timeRange=1d&includeContext=false`)).value ?? []);
    const lifecycle = drillLifecycle(alerts, twinId, startedAt);
    if (lifecycle.state !== last) process.stdout.write(`${JSON.stringify({ event: `drill.${lifecycle.state}`, rule: twins[0].name, ...lifecycle })}\n`);
    last = lifecycle.state;
    if (lifecycle.state === "resolved" || (lifecycle.state === "fired" && options["fire-only"])) return;
  }
  throw new Error(`Twin alert ${twins[0].name} did not ${last === "fired" ? "resolve" : "fire"} within ${options["timeout-minutes"]} minutes`);
}

if (options.scenario === undefined) fail(new Error(`--scenario is required: ${DRILL_SCENARIOS.join(", ")}`));
main().catch(fail);
