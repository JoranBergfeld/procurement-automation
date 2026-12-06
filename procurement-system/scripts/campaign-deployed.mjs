#!/usr/bin/env node
// deployed profile: starts the private campaign job of one promoted environment, waits for it and retrieves its
// evidence artifact from the protected evidence registry. Prints a content-free result.
//   node scripts/campaign-deployed.mjs --environment prod-sim --subscription <id> --registry <login server> --evidence <dir> --result <file>
//     [--scenarios <selection>] [--execution <earlier execution name: retrieve its evidence, start nothing>]
import { writeFile } from "node:fs/promises";
import { parseArgs } from "node:util";
import { keepAzureLoginFresh, refreshAzureLogin, run } from "./campaign-azure.mjs";
import { runDeployedCampaign } from "../src/campaign/deployed.ts";
import { pullEvidence } from "../src/campaign/oci.ts";
import { registryTokenProvider } from "../src/campaign/model.ts";

const { values } = parseArgs({ options: {
  environment: { type: "string" }, subscription: { type: "string" }, registry: { type: "string" },
  evidence: { type: "string" }, result: { type: "string" }, "timeout-minutes": { type: "string" }, scenarios: { type: "string" }, execution: { type: "string" },
} });
for (const name of ["environment", "subscription", "registry", "evidence", "result"]) {
  if (!values[name]) throw new Error(`--${name} is required`);
}

const stopRefresh = keepAzureLoginFresh();
try {
  // Retrieval uses the Azure CLI sign-in of the environment's release identity, never a managed identity or a key.
  const getAadToken = registryTokenProvider({ FOUNDRY_AZURE_SUBSCRIPTION_ID: values.subscription });
  const result = await runDeployedCampaign({
    environment: values.environment, subscriptionId: values.subscription, registry: values.registry, output: values.evidence,
    runner: run, log: (message) => console.error(message), ...(values.scenarios ? { scenarios: values.scenarios } : {}),
    ...(values.execution ? { execution: values.execution } : {}),
    timeoutMinutes: Number(values["timeout-minutes"] ?? 200),
    // The registry exchange needs a token the Azure CLI has not cached, and by now the job may have run for a long
    // time: GitHub's sign-in assertion is only valid for minutes, so sign in again right before retrieving.
    pull: async (options) => { await refreshAzureLogin(); return pullEvidence({ ...options, getAadToken, tenantId: process.env.AZURE_TENANT_ID }); },
  });
  await writeFile(values.result, JSON.stringify(result, null, 2));
  console.log(JSON.stringify(result));
  process.exitCode = result.status === "evidence-retrieved" ? 0 : 1;
} finally {
  stopRefresh();
}
