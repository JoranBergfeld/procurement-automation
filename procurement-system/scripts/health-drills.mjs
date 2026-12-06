// Health fault drills against the test environment (issue #162). Without --execute it prints the plan after reading the
// deployed health-probe job, workspace and unhealthy alert rule. With --execute it runs each drill in turn: it starts the
// probe job once with the fault, waits for the injected signal and for the unhealthy alert to fire, then for it to resolve.
//   node scripts/health-drills.mjs --subscription <id> [--entities sql,key-vault] [--flows] [--execute] [--log health-drills.jsonl]
import { appendFileSync } from "node:fs";
import { COMPONENTS, FLOWS } from "../src/monitoring/probe.ts";
import { runHealthDrills } from "../src/monitoring/health-drill.ts";
import { args, confirmSubscription, fail, runner } from "./cli.mjs";
import { environmentResourceGroup } from "./environment-resources.mjs";

const options = args({
  environment: { type: "string", default: "test" }, "resource-group": { type: "string", default: process.env.AZURE_RESOURCE_GROUP ?? "" },
  entities: { type: "string" }, flows: { type: "boolean", default: false }, log: { type: "string", default: "health-drills.jsonl" },
});

try {
  await confirmSubscription(options.subscription);
  const resourceGroup = environmentResourceGroup(options.environment, options.subscription, options["resource-group"]);
  const entities = options.entities ? options.entities.split(",").map((e) => e.trim()).filter(Boolean)
    : [...COMPONENTS, ...(options.flows ? Object.keys(FLOWS) : [])];
  const results = await runHealthDrills({
    runner, subscriptionId: options.subscription, resourceGroup, environment: options.environment, entities, execute: options.execute,
    log: (event) => { appendFileSync(options.log, `${JSON.stringify(event)}\n`); process.stderr.write(`${event.type} ${event.entity ?? ""}\n`); },
  });
  process.stdout.write(`${JSON.stringify({ environment: options.environment, resourceGroup, executed: options.execute, synthetic_only: true, results }, null, 2)}\n`);
  if (options.execute && results.some((r) => r.status !== "passed")) process.exitCode = 1;
} catch (error) {
  fail(error);
}
