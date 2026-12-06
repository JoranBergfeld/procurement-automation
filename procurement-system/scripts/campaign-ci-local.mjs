#!/usr/bin/env node
// ci-local profile: starts an ephemeral product on loopback with the labelled local simulation and runs the
// contract scenarios against it in both modes. The product's agents and the model-driven actors use the real
// Foundry deployment through the signed-in Azure CLI identity. Evidence goes to a local directory for the oracle step.
//   node scripts/campaign-ci-local.mjs --evidence <dir> [--scenarios contracts]
import { once } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { keepAzureLoginFresh, refreshAzureLogin, start } from "./campaign-azure.mjs";

const { values } = parseArgs({ options: { evidence: { type: "string" }, scenarios: { type: "string" } } });
if (!values.evidence) throw new Error("--evidence <directory> is required");

const required = ["FOUNDRY_OPENAI_ENDPOINT", "FOUNDRY_MODEL_DEPLOYMENT", "FOUNDRY_MODEL_NAME", "FOUNDRY_MODEL_VERSION", "CAMPAIGN_MODEL_ENDPOINT", "CAMPAIGN_MODEL_DEPLOYMENT", "CAMPAIGN_MODEL_NAME", "CAMPAIGN_MODEL_VERSION", "AZURE_TENANT_ID", "FOUNDRY_AZURE_SUBSCRIPTION_ID"];
const missing = required.filter((name) => !process.env[name]);
if (missing.length) throw new Error(`Missing ${missing.join(", ")}`);
if (process.env.CAMPAIGN_MODEL_ENDPOINT === process.env.FOUNDRY_OPENAI_ENDPOINT &&
    process.env.CAMPAIGN_MODEL_DEPLOYMENT === process.env.FOUNDRY_MODEL_DEPLOYMENT) {
  console.error("Campaign actors are using the existing product deployment; dedicated quota isolation is not enabled.");
}
// The managed-identity path must not be selected on a runner: both processes use the Azure CLI sign-in.
const { AZURE_CLIENT_ID: _unused, ...base } = process.env;

const directory = await mkdtemp(join(tmpdir(), "campaign-ci-local-"));
await refreshAzureLogin();
const stopRefresh = keepAzureLoginFresh();
const server = start(process.execPath, ["src/officer-workspace/server.ts"], {
  env: { ...base, PORT: "0", HARNESS_PORT: "0", CASE_DB: join(directory, "workspace.sqlite") }, stdio: ["ignore", "pipe", "inherit"],
});
let exitCode = 1;
try {
  const [line] = await once(server.stdout, "data");
  const target = `http://127.0.0.1:${JSON.parse(String(line).split("\n")[0]).harness_port}`;
  const job = start(process.execPath, ["src/campaign/job.ts"], {
    stdio: "inherit",
    env: {
      ...base, CAMPAIGN_PROFILE: "ci-local", CAMPAIGN_ENVIRONMENT: "ci-local-loopback", CAMPAIGN_TARGET_URL: target,
      CAMPAIGN_SIMULATED_SECONDARY_CONFIRMATION: "positive", CAMPAIGN_EVIDENCE_DIR: values.evidence,
      CAMPAIGN_APPLICATION_VERSION: process.env.GITHUB_SHA ?? "unversioned-local",
      ...(values.scenarios ? { CAMPAIGN_SCENARIOS: values.scenarios } : {}),
    },
  });
  [exitCode] = await once(job, "exit");
} finally {
  stopRefresh();
  server.kill();
  await once(server, "exit").catch(() => {});
  await rm(directory, { recursive: true, force: true }).catch(() => {});
}
process.exitCode = exitCode ?? 1;
