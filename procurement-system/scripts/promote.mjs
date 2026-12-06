// Promotes one attested digest through test -> qualification -> prod-sim. Dry run (prints the plan) unless --execute.
import { appendFileSync } from "node:fs";
import { promote, PROMOTION_ORDER, PROMOTION_SIGNER_WORKFLOW, PROMOTION_STAGES, SQL_IDENTITY_SPLIT_MODES, parseImageReference } from "../src/deployment/promotion.ts";
import { args, clock, confirmSubscription, fail, runner } from "./cli.mjs";
import { environmentResourceGroup } from "./environment-resources.mjs";

const options = args({ image: { type: "string" }, "agent-version": { type: "string" }, environments: { type: "string", default: PROMOTION_ORDER.join(",") }, ledger: { type: "string", default: "promotion-ledger.jsonl" }, "sql-identity-split": { type: "string", default: process.env.PROCUREMENT_SQL_IDENTITY_SPLIT || "disabled" }, stages: { type: "string" }, "release-resource-group": { type: "string" } });

// Prints each command and returns placeholders so the whole plan is visible. Nothing runs and nothing is recorded.
// Every placeholder job "succeeds" and every provision reports the requested digest, so the plan shows each stage in full.
const split = options["sql-identity-split"];

const planRunner = async (command, commandArgs) => {
  process.stdout.write(`[dry-run] ${command} ${commandArgs.join(" ")}\n`);
  const environment = commandArgs[commandArgs.indexOf("-e") + 1];
  const jobs = { SQL_BOOTSTRAP_JOB_NAME: "<bootstrap-job>", SQL_MIGRATION_JOB_NAME: "<migration-job>", SQL_RUNTIME_PROBE_JOB_NAME: "<runtime-probe-job>", SQL_MIGRATION_PROBE_JOB_NAME: "<migration-probe-job>", JOURNEY_JOB_NAME: "<journey-job>" };
  // Single-stage provisioning exports the storage job names itself; with the split they come from the data deployment.
  if (commandArgs.includes("get-values")) return { exitCode: 0, stdout: JSON.stringify({ AZURE_RESOURCE_GROUP: `<${environment}-resource-group>`, RELEASE_IMAGE: options.image, ...(split === "enabled" ? { JOURNEY_JOB_NAME: jobs.JOURNEY_JOB_NAME } : jobs) }), stderr: "" };
  if (commandArgs[0] === "deployment") return { exitCode: 0, stdout: JSON.stringify({ properties: { outputs: Object.fromEntries(Object.entries({ RELEASE_IMAGE: options.image, ...jobs }).map(([k, value]) => [k, { value }])) } }), stderr: "" };
  if (commandArgs.includes("start")) return { exitCode: 0, stdout: JSON.stringify({ name: "<execution>" }), stderr: "" };
  if (commandArgs.includes("execution")) return { exitCode: 0, stdout: JSON.stringify({ properties: { status: "Succeeded" } }), stderr: "" };
  return { exitCode: 0, stdout: "[]", stderr: "" };
};

try {
  parseImageReference(options.image ?? "");
  if (!options["agent-version"]) throw new Error("--agent-version is required");
  const environments = options.environments.split(",");
  if (!SQL_IDENTITY_SPLIT_MODES.includes(split)) throw new Error(`--sql-identity-split must be one of ${SQL_IDENTITY_SPLIT_MODES.join(", ")}`);
  // Stages exist only with the split; single-stage promotion rejects them rather than silently ignoring them.
  const staged = split === "enabled" || options.stages !== undefined || options["release-resource-group"] !== undefined;
  const stages = staged ? (options.stages ?? PROMOTION_STAGES.join(",")).split(",") : undefined;
  const releaseResourceGroup = !staged ? undefined : options["release-resource-group"] || (stages.includes("release") ? undefined : environmentResourceGroup(environments[0], options.subscription));
  if (!options.execute) {
    await promote({ image: options.image, agentVersion: options["agent-version"], subscriptionId: options.subscription ?? "<subscription-id>", environments, sqlIdentitySplit: split, stages, releaseResourceGroup, runner: planRunner, clock, record: () => {}, signerWorkflow: PROMOTION_SIGNER_WORKFLOW });
    process.stdout.write("Dry run only: nothing executed, no evidence recorded. Re-run with --execute --subscription <id> after approval.\n");
  } else {
    await confirmSubscription(options.subscription);
    const result = await promote({ image: options.image, agentVersion: options["agent-version"], subscriptionId: options.subscription, environments, sqlIdentitySplit: split, stages, releaseResourceGroup, runner, clock, record: (r) => appendFileSync(options.ledger, `${JSON.stringify(r)}\n`), signerWorkflow: PROMOTION_SIGNER_WORKFLOW });
    process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
    if (result.status !== "promoted") process.exit(1);
  }
} catch (error) {
  fail(error);
}
