import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const az = process.platform === "win32" ? "az.cmd" : "az";
const template = JSON.parse(execFileSync(az, ["bicep", "build", "--file", resolve(root, "infrastructure", "foundry.bicep"), "--stdout"],
  { encoding: "utf8", shell: process.platform === "win32", maxBuffer: 64 * 1024 * 1024 }));
const resources = Object.values(template.resources);
const ofType = (type) => resources.filter((resource) => resource.type === type);

test("the Foundry account is Entra-only with keys disabled and hosts a project", () => {
  const [account] = ofType("Microsoft.CognitiveServices/accounts");
  assert.equal(account.kind, "AIServices");
  assert.equal(account.properties.disableLocalAuth, true);
  assert.equal(account.properties.allowProjectManagement, true);
  assert.equal(ofType("Microsoft.CognitiveServices/accounts/projects").length, 1);
});

test("the model deployment is pinned to a centrally chosen version, never auto-upgraded or globally routed", () => {
  const [deployment] = ofType("Microsoft.CognitiveServices/accounts/deployments");
  assert.equal(deployment.properties.versionUpgradeOption, "NoAutoUpgrade");
  assert.match(deployment.properties.model.version, /modelVersion/);
  assert.equal(template.parameters.modelVersion.defaultValue, undefined, "model version must be chosen explicitly");
  assert.deepEqual(template.parameters.deploymentSku.allowedValues, ["DataZoneStandard"]);
  assert.deepEqual(template.parameters.location.allowedValues, ["swedencentral"]);
});

test("callers get only inference rights on the account, not management or key access", () => {
  const assignments = ofType("Microsoft.Authorization/roleAssignments");
  assert.ok(assignments.length >= 1);
  for (const assignment of assignments) {
    const roleId = assignment.properties.roleDefinitionId.replace(/variables\('(\w+)'\)/g, (_, name) => `'${template.variables[name]}'`);
    assert.match(roleId, /5e0bd9bd-7b93-4f28-af87-19fc36ad61bd/);
  }
  assert.ok(template.outputs.openAiEndpoint && template.outputs.modelDeployment && template.outputs.modelVersion);
});

test("the SRE agent explicitly selects OpenAI rather than a global provider", () => {
  const sre = JSON.parse(execFileSync(az, ["bicep", "build", "--file", resolve(root, "infrastructure", "modules", "sre-agent.bicep"), "--stdout"],
    { encoding: "utf8", shell: process.platform === "win32", maxBuffer: 64 * 1024 * 1024 }));
  const agent = Object.values(sre.resources).find((resource) => resource.type === "Microsoft.App/agents");
  assert.equal(agent.properties.defaultModel.provider, "OpenAI");
});
