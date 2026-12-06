import { appendFileSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { environmentResourceGroup } from "./environment-resources.mjs";

const manifestPath = fileURLToPath(new URL("../infrastructure/shared-resources.json", import.meta.url));

export function resolveSharedResourceConfig(manifest, overrides = {}) {
  const registry = (targetName) => {
    const target = manifest.targets?.find((item) => item.name === targetName);
    const matches = target?.expected?.filter((item) => item.type === "Microsoft.ContainerRegistry/registries") ?? [];
    if (matches.length !== 1 || !matches[0].mustExist) throw new Error(`Invalid ${targetName} adoption target`);
    return { name: matches[0].name, resourceGroup: target.resourceGroup };
  };
  const image = registry("shared-registry");
  const evidence = registry("evidence-registry");
  const imageName = overrides.PROCUREMENT_IMAGE_REGISTRY_NAME || image.name;
  const imageGroup = overrides.PROCUREMENT_IMAGE_REGISTRY_RESOURCE_GROUP || image.resourceGroup;
  const evidenceName = overrides.PROCUREMENT_EVIDENCE_REGISTRY_NAME || evidence.name;
  const foundryName = overrides.PROCUREMENT_FOUNDRY_ACCOUNT_NAME || manifest.foundry?.accountName;
  if (!/^[a-z0-9]{5,50}$/.test(imageName) || !/^[a-z0-9]{5,50}$/.test(evidenceName)) {
    throw new Error("Registry names must contain 5-50 lowercase letters or digits");
  }
  if (!/^[a-z0-9][a-z0-9-]{0,62}[a-z0-9]$/.test(foundryName ?? "")) {
    throw new Error("Invalid Foundry account name");
  }
  if (!/^[A-Za-z0-9_.()-]{1,89}[A-Za-z0-9_()-]$/.test(imageGroup ?? "")) {
    throw new Error("Invalid image registry resource group");
  }
  return {
    IMAGE_REGISTRY_NAME: imageName,
    IMAGE_REGISTRY_RESOURCE_GROUP: imageGroup,
    IMAGE_NAME: `${imageName}.azurecr.io/procurement/officer-workspace`,
    EVIDENCE_REGISTRY: `${evidenceName}.azurecr.io`,
    FOUNDRY_OPENAI_ENDPOINT: `https://${foundryName}.openai.azure.com/`,
    CAMPAIGN_MODEL_ENDPOINT: `https://${foundryName}.openai.azure.com/`,
    ORACLE_JUDGE_ENDPOINT: `https://${foundryName}.cognitiveservices.azure.com`,
  };
}

if (process.argv[1] && resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url))) {
  try {
    if (!process.env.GITHUB_ENV) throw new Error("GITHUB_ENV is required");
    const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
    const values = resolveSharedResourceConfig(manifest, process.env);
    if (process.env.TARGET_ENVIRONMENT) {
      values.TARGET_RESOURCE_GROUP = environmentResourceGroup(
        process.env.TARGET_ENVIRONMENT, process.env.AZURE_SUBSCRIPTION_ID, process.env.PROCUREMENT_RESOURCE_GROUP,
      );
    }
    appendFileSync(process.env.GITHUB_ENV, Object.entries(values).map(([key, value]) => `${key}=${value}\n`).join(""));
  } catch (error) {
    console.error(`Shared resource configuration: ${error.message}`);
    process.exitCode = 1;
  }
}
