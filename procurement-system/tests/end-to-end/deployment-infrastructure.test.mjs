import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFile } from "node:fs/promises";
import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "../..");

function compile(file) {
  const az = process.platform === "win32" ? "az.cmd" : "az";
  return JSON.parse(execFileSync(az, ["bicep", "build", "--file", resolve(root, "infrastructure", file), "--stdout"], { encoding: "utf8", shell: process.platform === "win32", maxBuffer: 64 * 1024 * 1024 }));
}

// Collects every literal value passed to a module parameter with this name, anywhere in the compiled template.
function moduleParameterValues(template, name) {
  const found = [];
  (function walk(node) {
    if (Array.isArray(node)) return node.forEach(walk);
    if (!node || typeof node !== "object") return;
    if (node.type === "Microsoft.Resources/deployments" && node.properties?.parameters?.[name]) found.push(node.properties.parameters[name].value);
    Object.values(node).forEach(walk);
  })(template);
  return found;
}

const template = compile("main.bicep");

test("the environment template requires a digest image and synthetic environment name", () => {
  assert.deepEqual(template.parameters.environmentName.allowedValues, ["test", "qualification", "prod-sim"]);
  assert.equal(template.parameters.imageReference.defaultValue, undefined);
  assert.equal(template.parameters.syntheticAccessKey.type, "securestring");
  assert.equal(template.parameters.primaryLocation.defaultValue, "swedencentral");
  assert.equal(template.parameters.standbyLocation.defaultValue, "westeurope");
});

test("the single-region test environment scales to zero while standby environments stay warm", () => {
  const fallback = template.parameters.minReplicas.defaultValue;
  assert.equal(typeof fallback, "string");
  assert.match(fallback, /equals\(parameters\('environmentName'\), 'test'\), 0, 1\)/);
});

test("app ingress, container environments and vaults are private", () => {
  assert.deepEqual(moduleParameterValues(template, "ingressExternal"), [false]);
  assert.deepEqual(moduleParameterValues(template, "internal"), [true]);
  assert.deepEqual(moduleParameterValues(template, "publicNetworkAccess"), ["Disabled", "Disabled"]);
  assert.deepEqual(moduleParameterValues(template, "enableRbacAuthorization"), [true]);
});

test("registry pull grants exist before any app or job pulls the image, without a dependency cycle", () => {
  const deployments = Object.values(template.resources).filter((resource) => resource.type === "Microsoft.Resources/deployments");
  const named = (fragment) => deployments.filter((deployment) => JSON.stringify(deployment.name).includes(fragment));
  const [registryAccess] = named("-registry-access");
  const [identities] = named("-identities");
  const [environment] = deployments.filter((deployment) => deployment !== registryAccess && deployment !== identities);
  assert.ok(registryAccess && identities && environment, "expected identities, registry-access and environment deployments");
  const dependsOn = (deployment, other) => (deployment.dependsOn ?? []).some((entry) => entry.includes(`'Microsoft.Resources/deployments', ${other.name.slice(1, -1)})`));
  assert.ok(dependsOn(registryAccess, identities), "AcrPull grants must use the pre-created identities");
  assert.ok(!dependsOn(registryAccess, environment), "AcrPull grants must not wait for the apps and jobs");
  assert.ok(dependsOn(environment, registryAccess), "apps and jobs must wait for the AcrPull grants");
  assert.ok(!dependsOn(identities, registryAccess) && !dependsOn(identities, environment));
});

test("the deployment identity trusts only its own GitHub environment", () => {
  const [credentials] = moduleParameterValues(template, "federatedIdentityCredentials");
  assert.equal(credentials.length, 1);
  assert.equal(credentials[0].issuer, "https://token.actions.githubusercontent.com");
  assert.equal(credentials[0].subject, "[variables('oidcSubject')]");
  const subjects = [];
  (function walk(node) {
    if (!node || typeof node !== "object") return;
    if (node.variables?.oidcSubject) subjects.push(node.variables.oidcSubject);
    Object.values(node).forEach(walk);
  })(template);
  assert.deepEqual(subjects, ["[format('repo:{0}:environment:{1}', parameters('githubRepository'), parameters('environmentName'))]"]);
  assert.deepEqual(credentials[0].audiences, ["api://AzureADTokenExchange"]);
});

test("azd never builds or pushes images by tag and validates the digest before provisioning", async () => {
  const azureYaml = await readFile(resolve(root, "azure.yaml"), "utf8");
  assert.doesNotMatch(azureYaml, /^services:/m);
  assert.match(azureYaml, /preprovision:/);
  const parameters = JSON.parse(await readFile(resolve(root, "infrastructure/main.parameters.json"), "utf8")).parameters;
  assert.equal(parameters.imageReference.value, "${PROCUREMENT_IMAGE_REFERENCE}");
  assert.equal(parameters.containerRegistryResourceId.value, "${PROCUREMENT_REGISTRY_RESOURCE_ID}");
});

test("the shared registry is Premium with admin user and anonymous pull disabled", () => {
  const registry = compile("shared-registry.bicep");
  assert.deepEqual(moduleParameterValues(registry, "acrSku"), ["Premium"]);
  assert.deepEqual(moduleParameterValues(registry, "acrAdminUserEnabled"), [false]);
  assert.deepEqual(moduleParameterValues(registry, "anonymousPullEnabled"), [false]);
});

test("the preprovision hook refuses tag images, unknown environments and unexpected resource groups", () => {
  const digestImage = "crprocurementsyn.azurecr.io/procurement/officer-workspace@sha256:" + "a".repeat(64);
  const check = (env) => {
    try {
      execFileSync(process.execPath, [resolve(root, "scripts/preprovision-check.mjs")], { env: { ...process.env, ...env }, encoding: "utf8", stdio: "pipe" });
      return 0;
    } catch (error) {
      return error.status;
    }
  };
  const valid = { AZURE_ENV_NAME: "test", AZURE_RESOURCE_GROUP: "rg-procurement-test-synthetic", PROCUREMENT_IMAGE_REFERENCE: digestImage, PROCUREMENT_AGENT_VERSION: "DEPLOY-001-AGENT-V1" };
  assert.equal(check(valid), 0);
  assert.notEqual(check({ ...valid, PROCUREMENT_IMAGE_REFERENCE: "crprocurementsyn.azurecr.io/procurement/officer-workspace:latest" }), 0);
  assert.notEqual(check({ ...valid, AZURE_ENV_NAME: "production" }), 0);
  assert.notEqual(check({ ...valid, AZURE_RESOURCE_GROUP: "rg-shared" }), 0);
  assert.notEqual(check({ ...valid, PROCUREMENT_AGENT_VERSION: "" }), 0);
});
