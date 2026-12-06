#!/usr/bin/env node
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { resolve } from "node:path";
import { validateManifest } from "./shared-resources.mjs";

export function checkInventory(manifest, shared, legacy, sre) {
  const expected = manifest.targets.filter((target) => target.template === "foundry");
  if (shared.location?.toLowerCase() !== "swedencentral" || legacy.location?.toLowerCase() !== "swedencentral" ||
      sre.location?.toLowerCase() !== "swedencentral") throw new Error("Model accounts and SRE agent must be in Sweden Central");
  if (!Array.isArray(shared.deployments) || !Array.isArray(legacy.deployments)) throw new Error("Model inventory is incomplete");
  for (const deployment of [...shared.deployments, ...legacy.deployments]) {
    if (deployment.sku?.name !== "DataZoneStandard") throw new Error(`${deployment.name}: non-EU data-zone SKU`);
  }
  if (shared.deployments.length !== expected.length) throw new Error("Shared deployment inventory does not match the manifest");
  for (const target of expected) {
    const matches = shared.deployments.filter((item) => item.name === target.parameters.deploymentName);
    if (matches.length !== 1) throw new Error(`${target.name}: deployment is missing or duplicated`);
    const model = matches[0].properties?.model;
    if (model?.name !== target.parameters.modelName || model?.version !== target.parameters.modelVersion) {
      throw new Error(`${target.name}: model or version differs from the manifest`);
    }
  }
  if (sre.properties?.aoaiDeploymentSku !== "DataZoneStandard" ||
      sre.properties?.defaultModel?.provider !== "OpenAI" || sre.properties?.byoModel) {
    throw new Error("SRE agent is not using the EU data-zone OpenAI model");
  }
}

function az(args) {
  const windows = process.platform === "win32";
  const argumentsForAz = [...args, "--output", "json", "--only-show-errors"];
  const command = windows ? [
    "-NoProfile", "-NonInteractive", "-Command",
    "$OutputEncoding = [Console]::OutputEncoding = [Text.UTF8Encoding]::new(); " +
      "[object[]]$azArguments = ConvertFrom-Json ([Console]::In.ReadToEnd()); & az @azArguments; exit $LASTEXITCODE",
  ] : argumentsForAz;
  return JSON.parse(execFileSync(windows ? "powershell.exe" : "az", command, {
    encoding: "utf8", input: windows ? JSON.stringify(argumentsForAz) : undefined,
  }));
}

function account(subscription, resourceGroup, name) {
  const common = ["--subscription", subscription, "--resource-group", resourceGroup, "--name", name];
  return {
    ...az(["cognitiveservices", "account", "show", ...common]),
    deployments: az(["cognitiveservices", "account", "deployment", "list", ...common]),
  };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const subscription = process.argv[2];
  if (!/^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(subscription ?? "")) {
    throw new Error("Supply the Azure subscription UUID");
  }
  const manifest = validateManifest(JSON.parse(readFileSync(new URL("../infrastructure/shared-resources.json", import.meta.url), "utf8")));
  const shared = account(subscription, manifest.foundry.resourceGroup, manifest.foundry.accountName);
  const retired = manifest.retirements?.find((retirement) => retirement.name === "legacy-global-persona");
  if (!retired) throw new Error("The shared manifest no longer lists the legacy Global Standard account");
  const legacy = account(subscription, retired.resourceGroup, retired.accountName);
  const sreParameters = JSON.parse(readFileSync(new URL("../infrastructure/sre-agent.parameters.json", import.meta.url), "utf8")).parameters;
  const id = `/subscriptions/${subscription}/resourceGroups/${sreParameters.resourceGroupName.value}/providers/Microsoft.App/agents/${sreParameters.agentName.value}`;
  const sre = az(["resource", "show", "--ids", id, "--api-version", "2026-07-01"]);
  checkInventory(manifest, shared, legacy, sre);
  console.log("Model inventory uses DataZoneStandard in Sweden Central");
}
