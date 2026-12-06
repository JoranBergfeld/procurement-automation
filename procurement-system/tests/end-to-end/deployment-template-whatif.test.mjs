// Validates and what-ifs the infrastructure against Azure for the single-region test environment and the two-region qualification
// environment. Top-level checks never validate nested deployments, so environment.bicep is also checked directly: that is where a
// reference to a missing standby copy fails (promotion run 47642186088). Read-only; opt in with PROCUREMENT_TEMPLATE_WHATIF=1
// after `az login`, and set PROCUREMENT_REGISTRY_RESOURCE_ID to the shared registry.
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { mkdtemp, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { environmentAdoption, environmentResourceGroup } from "../../scripts/environment-resources.mjs";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const registryId = process.env.PROCUREMENT_REGISTRY_RESOURCE_ID ?? "";
const skip = process.env.PROCUREMENT_TEMPLATE_WHATIF !== "1" ? "set PROCUREMENT_TEMPLATE_WHATIF=1 and sign in with az to run"
  : !registryId ? "set PROCUREMENT_REGISTRY_RESOURCE_ID" : false;
const az = process.platform === "win32" ? "az.cmd" : "az";
const run = promisify(execFile);

const loginServer = `${registryId.split("/").pop()}.azurecr.io`;
const subscriptionId = registryId.split("/")[2];
const imageReference = `${loginServer}/procurement@sha256:${"a".repeat(64)}`;
const placeholderKey = "whatif-placeholder-".padEnd(40, "k");
const identity = "/subscriptions/00000000-0000-0000-0000-000000000000/resourceGroups/rg-whatif/providers/Microsoft.ManagedIdentity/userAssignedIdentities/id-whatif";
const principal = "00000000-0000-0000-0000-000000000001";

const environments = [
  { name: "test", abbreviation: "tst", locations: ["swedencentral"] },
  { name: "qualification", abbreviation: "qual", locations: ["swedencentral", "francecentral"] },
  { name: "prod-sim", abbreviation: "psim", locations: ["swedencentral", "francecentral"] },
];

// environment.bicep always passes the selected SQL names to datastore.bicep. Nested validation does not reach that module, and a
// single-region list once made the inactive secondary database resolve to the primary's ID (promotion run 47649629079).
const datastoreNameSets = (environment) => {
  const adoption = environmentAdoption(environment.name, subscriptionId);
  const regions = environment.locations.map((_, i) => (i === 0 ? "pri" : "sby"));
  return [
    ...(adoption ? [{ label: "adopted", servers: regions.map((region, i) => `sql-procurement-${environment.abbreviation}-${region}-${i === 0 ? adoption.suffix : adoption.secondarySqlSuffix}`),
      failoverGroup: `sql-procurement-${environment.abbreviation}-fog` }] : []),
    { label: "fresh", servers: regions.map((region) => `sql-procurement-${environment.abbreviation}-${region}-wxyz`), failoverGroup: `sql-procurement-${environment.abbreviation}-fog-wxyz` },
  ];
};

const datastoreParameters = (environment, names) => {
  const group = `/subscriptions/${subscriptionId}/resourceGroups/${environmentResourceGroup(environment.name, subscriptionId)}`;
  const networks = environment.locations.map((location) => `${group}/providers/Microsoft.Network/virtualNetworks/vnet-procurement-${environment.abbreviation}-${location}`);
  return {
    locations: environment.locations, namePrefix: `sql-procurement-${environment.abbreviation}`, serverNameOverrides: names.servers,
    failoverGroupNameOverride: names.failoverGroup, privateEndpointSubnetIds: networks.map((network) => `${network}/subnets/data`),
    virtualNetworkIds: networks, administratorPrincipalId: principal, tags: {},
  };
};

const mainParameters = (environment) => ({
  environmentName: environment.name, imageReference, agentVersion: "whatif", containerRegistryResourceId: registryId,
  deploymentPhase: "datastore", monitoringOwnerEmail: "monitoring-example@example.invalid", syntheticAccessKey: placeholderKey,
});

const environmentParameters = (environment) => ({
  environmentName: environment.name, locations: environment.locations, imageReference, registryLoginServer: loginServer,
  agentVersion: "whatif", minReplicas: environment.locations.length > 1 ? 1 : 0, frontDoorOriginMode: "disabled", frontDoorId: "",
  deployApplication: false, runtimeIdentityId: identity, runtimePrincipalId: principal, runtimeClientId: principal,
  migrationIdentityId: identity, migrationClientId: principal, deploymentIdentityId: identity, deploymentClientId: principal,
  deploymentPrincipalId: principal, journeyIdentityId: identity, journeyPrincipalId: principal, journeyClientId: principal,
  foundry: { endpoint: "https://example.invalid/", deployment: "whatif", modelName: "whatif", modelVersion: "whatif",
    campaignDeployment: "whatif-actors", campaignModelName: "whatif", campaignModelVersion: "whatif" },
  evidenceRegistryLoginServer: loginServer, monitoringOwnerEmail: "monitoring-example@example.invalid", monitoringActionGroupId: "",
  syntheticAccessKey: placeholderKey,
  namingAdoption: environmentAdoption(environment.name, subscriptionId) ?? {},
  auth: { mode: "mock", clientId: "", publicBaseUrl: "", bootstrapPlatformAdminOid: "", privilegedMfa: "require-amr" }, tags: {},
});

async function deploymentCheck(command, directory, environment, file, parameters) {
  const parameterFile = join(directory, `${environment.name}-${command}-${file.replace(/\W/g, "-")}.json`);
  await writeFile(parameterFile, JSON.stringify({
    $schema: "https://schema.management.azure.com/schemas/2019-04-01/deploymentParameters.json#", contentVersion: "1.0.0.0",
    parameters: Object.fromEntries(Object.entries(parameters).map(([key, value]) => [key, { value }])),
  }));
  try {
    const { stdout } = await run(az, ["deployment", "group", command, "--resource-group", environmentResourceGroup(environment.name, subscriptionId),
      "--template-file", resolve(root, "infrastructure", file), "--parameters", `@${parameterFile}`, ...(command === "what-if" ? ["--no-pretty-print"] : []), "--output", "json"],
    { shell: process.platform === "win32", maxBuffer: 256 * 1024 * 1024 });
    return JSON.parse(stdout);
  } catch (error) {
    assert.fail(`${environment.name} ${command} of ${file} failed: ${error.stderr || error.message}`);
  }
}

for (const environment of environments) {
  test(`the ${environment.name} environment (${environment.locations.length} region) compiles, validates and what-ifs, including its nested environment template`, { skip, timeout: 900_000 }, async () => {
    const directory = await mkdtemp(join(tmpdir(), "procurement-whatif-"));
    try {
      // what-if alone does not check template references, so preflight validation runs as well.
      const [mainValidation, nestedValidation, main, nested] = await Promise.all([
        deploymentCheck("validate", directory, environment, "main.bicep", mainParameters(environment)),
        deploymentCheck("validate", directory, environment, "modules/environment.bicep", environmentParameters(environment)),
        deploymentCheck("what-if", directory, environment, "main.bicep", mainParameters(environment)),
        deploymentCheck("what-if", directory, environment, "modules/environment.bicep", environmentParameters(environment)),
      ]);
      for (const result of [mainValidation, nestedValidation]) assert.equal(result.properties.provisioningState, "Succeeded", JSON.stringify(result.error));
      for (const result of [main, nested]) assert.equal(result.status, "Succeeded", JSON.stringify(result.error));
      const standby = new RegExp(`/workspaces/log-procurement-${environment.abbreviation}-\\w+-sby$`, "i");
      assert.equal(nested.changes.some((change) => standby.test(change.resourceId)), environment.locations.length > 1, "standby workspace present only with two regions");
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });

  for (const names of datastoreNameSets(environment)) {
    test(`the ${environment.name} datastore validates with ${names.label} SQL names`, { skip, timeout: 600_000 }, async () => {
      const directory = await mkdtemp(join(tmpdir(), "procurement-datastore-"));
      try {
        const result = await deploymentCheck("validate", directory, environment, "modules/datastore.bicep", datastoreParameters(environment, names));
        assert.equal(result.properties.provisioningState, "Succeeded", JSON.stringify(result.error));
      } finally {
        await rm(directory, { recursive: true, force: true });
      }
    });
  }
}
