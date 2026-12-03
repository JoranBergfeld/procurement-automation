import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "../..");

test("azd selects Bicep and models isolated synthetic regions", async () => {
  const azureYaml = await readFile(resolve(root, "azure.yaml"), "utf8");
  const bicep = await readFile(resolve(root, "infrastructure/main.bicep"), "utf8");

  assert.match(azureYaml, /provider:\s+bicep/);
  assert.match(bicep, /targetScope\s*=\s*'subscription'/);
  assert.match(bicep, /param environmentName string/);
  assert.match(bicep, /@allowed\([\s\S]*test[\s\S]*qualification[\s\S]*prod-sim/);
  assert.match(bicep, /'Sweden Central'/);
  assert.match(bicep, /'West Europe'/);
  assert.match(bicep, /runtimeIdentity/);
  assert.match(bicep, /migrationIdentity/);
  assert.match(bicep, /primaryVault/);
  assert.match(bicep, /standbyVault/);
  assert.match(bicep, /Microsoft\.App\/containerApps/);
  assert.match(bicep, /image:\s+imageDigest/);
});
