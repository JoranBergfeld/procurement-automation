import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";

const inventory = JSON.parse(readFileSync(new URL("../../infrastructure/resource-adoptions.json", import.meta.url), "utf8"));
const subscription = "00000000-0000-0000-0000-000000000000";
const sqlAdminGroup = { sqlAdminGroupId: "00112233-4455-6677-8899-aabbccddeeff", sqlAdminGroupName: "sql-admins-snapshot" };
const bicepString = (value) => value.replaceAll("\\", "\\\\").replaceAll("'", "\\'");

function templateSnapshot(t, templateName, parameters, subscriptionId = subscription, resourceGroup = "rg-fresh") {
  const directory = mkdtempSync(join(tmpdir(), "resource-naming-"));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const template = fileURLToPath(new URL(`../../infrastructure/${templateName}`, import.meta.url));
  const file = join(directory, "names.bicepparam");
  writeFileSync(file, `using '${bicepString(relative(directory, template).replaceAll("\\", "/"))}'\n` + Object.entries(parameters)
    .map(([name, value]) => `param ${name} = json('${bicepString(JSON.stringify(value))}')\n`).join(""));
  const az = process.platform === "win32" ? "az.cmd" : "az";
  execFileSync(az, ["bicep", "snapshot", "--file", file, "--subscription-id", subscriptionId,
    "--tenant-id", subscription, "--resource-group", resourceGroup, "--location", "swedencentral"],
  { encoding: "utf8", shell: process.platform === "win32", maxBuffer: 64 * 1024 * 1024, stdio: ["ignore", "pipe", "pipe"] });
  return JSON.parse(readFileSync(join(directory, "names.snapshot.json"), "utf8"));
}

const common = (environmentName, subscriptionId) => ({
  environmentName, primaryLocation: "swedencentral", standbyLocation: "francecentral",
  imageReference: `crexample.azurecr.io/procurement@sha256:${"a".repeat(64)}`,
  containerRegistryResourceId: `/subscriptions/${subscriptionId}/resourceGroups/shared/providers/Microsoft.ContainerRegistry/registries/crexample`,
  agentVersion: "snapshot", minReplicas: 0, frontDoorOriginMode: "disabled",
  foundryOpenAiEndpoint: "https://example.invalid/", authMode: "mock",
});
const releaseParameters = {
  evidenceRegistryLoginServer: "crexample.azurecr.io", monitoringOwnerEmail: "snapshot@example.invalid", monitoringActionGroupId: "",
  syntheticAccessKey: "snapshot-placeholder-key-not-a-credential",
};

// With PROCUREMENT_SQL_IDENTITY_SPLIT=enabled an environment is two templates: the release scope (release.bicep) and the
// data scope (data.bicep) in <group>-data. Both must resolve the same names, so the snapshot is their union.
function snapshot(t, environmentName, subscriptionId = subscription, resourceGroup = "rg-fresh") {
  const release = templateSnapshot(t, "release.bicep", { ...common(environmentName, subscriptionId), ...releaseParameters }, subscriptionId, resourceGroup);
  const data = templateSnapshot(t, "data.bicep", { ...common(environmentName, subscriptionId), ...sqlAdminGroup, frontDoorId: "", releaseResourceGroupName: resourceGroup },
    subscriptionId, `${resourceGroup}-data`);
  return { predictedResources: [...release.predictedResources, ...data.predictedResources], release, data };
}
test("a fresh environment parameter set produces four-character resource names", (t) => {
  const result = snapshot(t, "qualification");
  const types = new Set([
    "Microsoft.ManagedIdentity/userAssignedIdentities", "Microsoft.OperationalInsights/workspaces",
    "Microsoft.Insights/components", "Microsoft.Insights/actionGroups", "Microsoft.Insights/scheduledQueryRules",
    "Microsoft.Network/virtualNetworks", "Microsoft.Network/privateEndpoints",
    "Microsoft.KeyVault/vaults", "Microsoft.App/managedEnvironments", "Microsoft.App/containerApps", "Microsoft.App/jobs",
    "Microsoft.Sql/servers",
  ]);
  const resources = result.predictedResources.filter((resource) => types.has(resource.type));
  assert.ok(resources.length >= 30, "the compiled main template must include both regions and the identities");
  const suffixes = new Set();
  for (const resource of resources) {
    const suffix = /-([a-z0-9]{4})$/.exec(resource.name)?.[1] ??
      (resource.type === "Microsoft.KeyVault/vaults" || resource.name.startsWith("pe-kvproc") ? resource.name.slice(-4) : undefined);
    assert.ok(suffix, `${resource.type}: ${resource.name}`);
    suffixes.add(suffix);
    if (resource.type === "Microsoft.App/jobs") {
      assert.ok(resource.name.length <= 32, resource.name);
      assert.match(resource.name, /^[a-z](?!.*--)[a-z0-9-]*[a-z0-9]$/);
    }
    if (resource.type === "Microsoft.KeyVault/vaults") assert.ok(resource.name.length <= 24, resource.name);
    if (resource.type === "Microsoft.Sql/servers") assert.ok(resource.name.length <= 63, resource.name);
  }
  assert.equal(suffixes.size, 1, "all workload resource names share the same deterministic environment suffix");
});

for (const [scope, adoption] of Object.entries(inventory.environments)) {
  const [subscriptionId, resourceGroup] = scope.split("/");
  test(`${adoption.environmentName} resolves its adopted names in the existing scope`, (t) => {
    const result = snapshot(t, adoption.environmentName, subscriptionId, resourceGroup);
    const names = new Set(result.predictedResources.map((resource) => resource.name));
    const abbreviation = { test: "tst", qualification: "qual", "prod-sim": "psim" }[adoption.environmentName];
    const expected = adoptedNames(adoption, abbreviation, "bootstrap");
    for (const name of expected) assert.ok(names.has(name), `missing adopted name ${name}`);
    assert.ok(!names.has(`id-procurement-${abbreviation}-deployment`), "the legacy deployment identity is not redeployed");
  });

  test(`${adoption.environmentName} keeps every adopted name, deployment identity included, while the split is disabled`, (t) => {
    // The azd entry point with its default PROCUREMENT_SQL_IDENTITY_SPLIT=disabled: today's single-stage template.
    const result = templateSnapshot(t, "main.bicep", { ...common(adoption.environmentName, subscriptionId), ...releaseParameters, frontDoorId: "" },
      subscriptionId, resourceGroup);
    const names = new Set(result.predictedResources.map((resource) => resource.name));
    const abbreviation = { test: "tst", qualification: "qual", "prod-sim": "psim" }[adoption.environmentName];
    for (const name of adoptedNames(adoption, abbreviation, "deployment")) assert.ok(names.has(name), `missing adopted name ${name}`);
  });
}

function adoptedNames(adoption, abbreviation, sqlAdministrator) {
  const [primarySuffix, secondarySuffix] = {
    test: ["zycb3j", ""], qualification: ["pcx3je", "dmo5ko"], "prod-sim": ["iy5p6g", "g6ggbp"],
  }[adoption.environmentName];
  assert.equal(adoption.suffix, primarySuffix, "the adoption record must pin the live name, not a recalculated hash");
  assert.equal(adoption.secondarySqlSuffix, secondarySuffix);
  const expected = [
    `log-procurement-${abbreviation}-${adoption.suffix}`,
    `ai-procurement-${abbreviation}-${adoption.suffix}`,
    `kvproc${abbreviation}pri${adoption.suffix}`,
    `pep-kvproc${abbreviation}pri${adoption.suffix}-vault-0`,
    `sql-procurement-${abbreviation}-pri-${adoption.suffix}`,
    `vnet-procurement-${abbreviation}-swedencentral`,
    `cae-procurement-${abbreviation}-pri`, `ca-procurement-${abbreviation}-pri`,
    `job-procurement-${abbreviation}-pri-journey`, `job-procurement-${abbreviation}-pri-tenders`,
    ...["runtime", "journey", "migration", sqlAdministrator].map((role) => `id-procurement-${abbreviation}-${role}`),
    ...["bootstrap", "migrate", "probe-rt", "probe-mig"].map((role) => `job-procurement-${abbreviation}-${role}`),
  ];
  if (adoption.environmentName !== "test") expected.push(
    `log-procurement-${abbreviation}-${adoption.suffix}-sby`,
    `sql-procurement-${abbreviation}-sby-${adoption.secondarySqlSuffix}`,
    `cae-procurement-${abbreviation}-sby`, `ca-procurement-${abbreviation}-sby`,
    `job-procurement-${abbreviation}-sby-journey`, `job-procurement-${abbreviation}-sby-tenders`,
  );
  return expected;
}

test("the same group in a different subscription does not adopt legacy names", (t) => {
  const result = snapshot(t, "test", subscription, "rg-procurement-test-synthetic");
  const identities = result.predictedResources.filter((resource) => resource.type === "Microsoft.ManagedIdentity/userAssignedIdentities");
  for (const identity of identities) assert.match(identity.name, /^id-procurement-tst-\w+-[a-z0-9]{4}$/);
});

for (const [template, parameters, type] of [
  ["shared-registry.bicep", {}, "Microsoft.ContainerRegistry/registries"],
  ["evidence-registry.bicep", {}, "Microsoft.ContainerRegistry/registries"],
  ["foundry.bicep", { modelName: "gpt-4.1-mini", modelVersion: "2025-04-14" }, "Microsoft.CognitiveServices/accounts"],
]) {
  test(`${template} defaults to a four-character name for a fresh shared resource`, (t) => {
    const result = templateSnapshot(t, template, parameters);
    const resource = result.predictedResources.find((item) => item.type === type);
    assert.ok(resource, type);
    assert.match(resource.name, /(?:^crproc[a-z]*|^aif-procurement-syn-)[a-z0-9]{4}$/);
    if (template === "foundry.bicep") {
      for (const child of result.predictedResources.filter((item) =>
        ["Microsoft.CognitiveServices/accounts/projects", "Microsoft.CognitiveServices/accounts/deployments"].includes(item.type))) {
        assert.match(child.name, /-[a-z0-9]{4}$/);
      }
    }
  });
}

test("datastore validation retains its existing SQL, identity and network names", (t) => {
  const result = templateSnapshot(t, "datastore-validation.bicep", sqlAdminGroup, "fa68ebb3-c4c4-4b3f-8c91-cbef4c119d77", "rg-procurement-datastore-synthetic");
  const names = new Set(result.predictedResources.map((resource) => resource.name));
  for (const name of ["sql-procurement-durable-pri-fzhudo", "sql-procurement-durable-sby-he6qev",
    "id-procurement-datastore-runtime", "id-procurement-datastore-migration", "vnet-procurement-datastore-0", "vnet-procurement-datastore-1"]) {
    assert.ok(names.has(name), name);
  }
});
