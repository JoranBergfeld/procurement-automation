import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { checkInventory } from "../../scripts/check-model-inventory.mjs";

const manifest = JSON.parse(readFileSync(new URL("../../infrastructure/shared-resources.json", import.meta.url)));
const fixture = () => ({
  shared: {
    location: "swedencentral",
    deployments: manifest.targets.filter((target) => target.template === "foundry").map(({ parameters }) => ({
      name: parameters.deploymentName,
      sku: { name: "DataZoneStandard" },
      properties: { model: { name: parameters.modelName, version: parameters.modelVersion } },
    })),
  },
  legacy: { location: "swedencentral", deployments: [] },
  sre: { location: "swedencentral", properties: { aoaiDeploymentSku: "DataZoneStandard", defaultModel: { provider: "OpenAI" }, byoModel: null } },
});
const check = ({ shared, legacy, sre }) => checkInventory(manifest, shared, legacy, sre);

test("the complete product, actor, persona, judge and SRE inventory must be EU data-zone", () => {
  const valid = fixture();
  assert.doesNotThrow(() => check(valid));
  for (const deployment of valid.shared.deployments) {
    const invalid = structuredClone(valid);
    invalid.shared.deployments.find((item) => item.name === deployment.name).sku.name = "GlobalStandard";
    assert.throws(() => check(invalid), /non-EU data-zone/);
  }
  const legacy = fixture();
  legacy.legacy.deployments.push({ name: "old-persona", sku: { name: "GlobalStandard" } });
  assert.throws(() => check(legacy), /non-EU data-zone/);
  const sre = fixture();
  sre.sre.properties.aoaiDeploymentSku = "GlobalStandard";
  assert.throws(() => check(sre), /SRE agent/);
  sre.sre.properties.aoaiDeploymentSku = "DataZoneStandard";
  sre.sre.properties.defaultModel.provider = "Anthropic";
  assert.throws(() => check(sre), /SRE agent/);
});

test("missing, untracked, wrong-region and wrong-version deployments do not pass", () => {
  const missing = fixture();
  missing.shared.deployments.pop();
  assert.throws(() => check(missing), /inventory/);
  const extra = fixture();
  extra.shared.deployments.push(structuredClone(extra.shared.deployments[0]));
  assert.throws(() => check(extra), /inventory/);
  const region = fixture();
  region.shared.location = "eastus";
  assert.throws(() => check(region), /Sweden Central/);
  const version = fixture();
  version.shared.deployments[0].properties.model.version = "other";
  assert.throws(() => check(version), /version/);
});
