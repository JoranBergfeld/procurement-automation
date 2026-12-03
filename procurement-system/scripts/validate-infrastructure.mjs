import { readFile } from "node:fs/promises";
import { resolve } from "node:path";

const root = resolve(import.meta.dirname, "..");
const azureYaml = await readFile(resolve(root, "azure.yaml"), "utf8");
const bicep = await readFile(resolve(root, "infrastructure/main.bicep"), "utf8");

const required = [
  ["azure.yaml", /name:\s+procurement-synthetic/],
  ["azure.yaml", /infra:\s*\n\s+provider:\s+bicep/],
  ["main.bicep", /targetScope\s*=\s*'subscription'/],
  ["main.bicep", /Sweden Central/],
  ["main.bicep", /West Europe/],
  ["main.bicep", /Microsoft.App\/containerApps/],
];

for (const [file, pattern] of required) {
  const content = file === "azure.yaml" ? azureYaml : bicep;
  if (!pattern.test(content)) {
    throw new Error(`Local infrastructure validation failed: ${file} missing ${pattern}`);
  }
}

process.stdout.write("Local static azd/Bicep validation passed. This does not validate Azure resources, identity, regions or deployment evidence.\n");
