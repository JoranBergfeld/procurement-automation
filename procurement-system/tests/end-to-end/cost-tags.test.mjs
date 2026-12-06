import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

const infrastructure = fileURLToPath(new URL("../../infrastructure/", import.meta.url));
const read = (file) => readFileSync(resolve(infrastructure, file), "utf8");

test("each resource-producing entry point propagates configurable interim cost allocation tags", () => {
  for (const file of [
    "main.bicep", "data.bicep", "shared-registry.bicep", "foundry.bicep", "evidence-registry.bicep",
    "fabric-capacity.bicep", "sre-agent.bicep", "datastore-validation.bicep", "datastore-runner.bicep",
  ]) {
    const source = read(file);
    assert.match(source, /@minLength\(1\)\s+param costCenter string = 'procurement-synthetic'/, file);
    assert.match(source, /@minLength\(1\)\s+param owner string = 'JoranBergfeld'/, file);
    assert.match(source, /'cost-center': costCenter/, file);
    assert.match(source, /owner: owner/, file);
  }
  const parameters = JSON.parse(read("main.parameters.json")).parameters;
  assert.equal(parameters.costCenter.value, "${PROCUREMENT_COST_CENTER=procurement-synthetic}");
  assert.equal(parameters.owner.value, "${PROCUREMENT_RESOURCE_OWNER=JoranBergfeld}");
});

test("resource and module declarations pass tags without overriding owner", () => {
  const resourceTypes = new Set([
    "Microsoft.ContainerInstance/containerGroups", "Microsoft.ContainerRegistry/registries",
    "Microsoft.CognitiveServices/accounts", "Microsoft.CognitiveServices/accounts/projects", "Microsoft.CognitiveServices/accounts/deployments",
    "Microsoft.Fabric/capacities", "Microsoft.ManagedIdentity/userAssignedIdentities",
    "Microsoft.Network/virtualNetworks", "Microsoft.Network/privateDnsZones", "Microsoft.Network/privateDnsZones/virtualNetworkLinks",
    "Microsoft.Network/privateEndpoints", "Microsoft.Sql/servers", "Microsoft.Sql/servers/databases", "Microsoft.Sql/servers/failoverGroups",
    "Microsoft.OperationalInsights/workspaces", "Microsoft.Insights/components",
    "Microsoft.Insights/actionGroups", "Microsoft.Insights/scheduledQueryRules",
    "Microsoft.Insights/workbooks", "Microsoft.App/agents", "Microsoft.Resources/resourceGroups",
  ]);
  const nonTaggableTypes = new Set([
    "Microsoft.Authorization/roleAssignments", "Microsoft.Network/virtualNetworks/virtualNetworkPeerings",
    "Microsoft.Network/privateEndpoints/privateDnsZoneGroups", "Microsoft.Insights/components/CurrentBillingFeatures",
    "Microsoft.CostManagement/scheduledActions",
  ]);
  for (const file of [...readdirSync(infrastructure).filter((f) => f.endsWith(".bicep")),
    ...readdirSync(resolve(infrastructure, "modules")).filter((f) => f.endsWith(".bicep")).map((f) => `modules/${f}`)]) {
    const source = read(file);
    const declarations = [...source.matchAll(/^resource\s+\w+\s+'([^@']+)@[^']+'\s+(existing\s+)?=/gm)];
    for (const [index, declaration] of declarations.entries()) {
      if (declaration[2]) continue;
      assert.ok(resourceTypes.has(declaration[1]) || nonTaggableTypes.has(declaration[1]), `${file}: classify new resource type ${declaration[1]}`);
      if (nonTaggableTypes.has(declaration[1])) continue;
      const body = source.slice(declaration.index, declarations[index + 1]?.index ?? source.length).split(/\n(?:resource|module|output|var)\s/)[0];
      assert.match(body, /\btags:\s*(?:tags\b|union\(tags,|\{)/, `${file}: ${declaration[1]}`);
      assert.doesNotMatch(body.split(/\n(?:resource|module|output)\s/)[0], /union\(tags,\s*\{[^}]*\bowner\s*:/s, `${file}: owner must not be overwritten`);
    }
    const modules = [...source.matchAll(/^module\s+(\w+)\s+'([^']+)'\s*=/gm)];
    for (const [index, module] of modules.entries()) {
      if (["registry-access.bicep", "sre-agent-reader.bicep", "runtime-grants.bicep"].some((grantOnly) => module[2].endsWith(grantOnly))) continue;
      const body = source.slice(module.index, modules[index + 1]?.index ?? source.length).split(/\n(?:resource|module|output|var)\s/)[0];
      assert.match(body, /\btags:\s*(?:tags\b|regionTags\b|union\(tags,|\{)/, `${file}: ${module[1]} must receive tags`);
    }
  }
});

test("anomaly notifications are subscription-scoped, email-only, and have an explicit expiry", () => {
  const source = read("cost-anomaly.bicep");
  assert.match(source, /targetScope = 'subscription'/);
  assert.match(source, /kind: 'InsightAlert'/);
  assert.match(source, /to: \[notificationEmail\]/);
  assert.match(source, /endDate: scheduleEnd/);
  assert.doesNotMatch(source, /actionGroups|Microsoft\.Consumption\/budgets/);
});
