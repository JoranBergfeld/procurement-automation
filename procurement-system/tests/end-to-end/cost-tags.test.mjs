import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

const infrastructure = fileURLToPath(new URL("../../infrastructure/", import.meta.url));
const read = (file) => readFileSync(resolve(infrastructure, file), "utf8");

test("each resource-producing entry point propagates configurable interim cost allocation tags", () => {
  for (const file of [
    "release.bicep", "single-stage/main.bicep", "data.bicep", "shared-registry.bicep", "foundry.bicep", "evidence-registry.bicep",
    "fabric-capacity.bicep", "sre-agent.bicep", "datastore-validation.bicep", "datastore-runner.bicep",
  ]) {
    const source = read(file);
    assert.match(source, /@minLength\(1\)\s+param costCenter string = 'procurement-synthetic'/, file);
    assert.match(source, /@minLength\(1\)\s+param owner string = 'JoranBergfeld'/, file);
    assert.match(source, /'cost-center': costCenter/, file);
    assert.match(source, /owner: owner/, file);
  }
  // The azd entry point creates nothing itself; it forwards the tag parameters to whichever shape it deploys.
  const dispatcher = read("main.bicep");
  assert.match(dispatcher, /@minLength\(1\)\s+param costCenter string = 'procurement-synthetic'/);
  assert.match(dispatcher, /@minLength\(1\)\s+param owner string = 'JoranBergfeld'/);
  for (const module of ["singleStage", "release"]) {
    const body = dispatcher.split(new RegExp(`\\nmodule ${module} `))[1].split(/\n\}/)[0];
    assert.match(body, /costCenter: costCenter\s+owner: owner/, module);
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
    "Microsoft.AlertsManagement/smartDetectorAlertRules",
  ]);
  const nonTaggableTypes = new Set([
    "Microsoft.Authorization/roleAssignments", "Microsoft.Network/virtualNetworks/virtualNetworkPeerings",
    "Microsoft.Network/privateEndpoints/privateDnsZoneGroups", "Microsoft.Insights/components/CurrentBillingFeatures",
    "Microsoft.CostManagement/scheduledActions", "Microsoft.Resources/tags",
  ]);
  for (const file of ["", "modules/", "single-stage/", "single-stage/modules/"].flatMap((directory) =>
    readdirSync(resolve(infrastructure, directory)).filter((f) => f.endsWith(".bicep")).map((f) => `${directory}${f}`))) {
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
      if (file === "main.bicep") continue; // the entry point forwards costCenter and owner, asserted above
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

test("promotion merges cost tags onto the resource group and the named release identity", () => {
  for (const source of [read("release.bicep"), read("single-stage/main.bicep")]) {
    assert.match(source, /resource groupTags 'Microsoft\.Resources\/tags@[^']+' = \{\s+name: 'default'\s+properties: \{ tags: union\(resourceGroup\(\)\.tags \?\? \{\}, tags\) \}/);
    assert.match(source, /resource releaseIdentity 'Microsoft\.ManagedIdentity\/userAssignedIdentities@[^']+' existing = if \(!empty\(releaseIdentityName\)\)/);
    assert.match(source, /resource releaseIdentityTags 'Microsoft\.Resources\/tags@[^']+' = if \(!empty\(releaseIdentityName\)\) \{\s+name: 'default'\s+scope: releaseIdentity\s+properties: \{ tags: union\(releaseIdentity\.\?tags \?\? \{\}, tags\) \}/);
  }
  assert.equal(JSON.parse(read("main.parameters.json")).parameters.releaseIdentityName.value, "${PROCUREMENT_RELEASE_IDENTITY_NAME=}");
  const workflow = readFileSync(resolve(infrastructure, "../../.github/workflows/promote-environment.yml"), "utf8");
  assert.match(workflow, /azd env set PROCUREMENT_RELEASE_IDENTITY_NAME "id-procurement-\$\{TARGET_ENVIRONMENT\}-release"/);
});

test("resources Azure creates for our private endpoints and Application Insights carry the cost tags", () => {
  const nicTags = read("modules/network-interface-tags.bicep");
  assert.match(nicTags, /resource networkInterfaceTags 'Microsoft\.Resources\/tags@[^']+' = \{\s+name: 'default'\s+scope: networkInterface\s+properties: \{ tags: union\(networkInterface\.\?tags \?\? \{\}, tags\) \}/);
  assert.match(read("modules/datastore.bicep"), /module endpointInterfaceTags 'network-interface-tags\.bicep' = \[for \(location, i\) in locations: \{[\s\S]*?networkInterfaceId: endpoints\[i\]\.properties\.networkInterfaces\[0\]\.id, tags: tags/);
  assert.match(read("modules/region.bicep"), /module vaultEndpointInterfaceTags 'network-interface-tags\.bicep'[\s\S]*?networkInterfaceId: vault\.outputs\.privateEndpoints\[0\]\.networkInterfaceResourceIds\[0\], tags: regionTags/);

  const monitoring = read("modules/monitoring.bicep");
  const rule = monitoring.match(/resource failureAnomalies 'Microsoft\.AlertsManagement\/smartDetectorAlertRules@[^']+' = \{[\s\S]*?\n\}/)?.[0];
  assert.ok(rule, "the auto-created Failure Anomalies rule is declared");
  assert.match(rule, /name: 'Failure Anomalies - \$\{insights\.name\}'/, "same name as the rule Application Insights creates");
  assert.match(rule, /tags: tags/);
  assert.match(rule, /detector: \{ id: 'FailureAnomaliesDetector' \}/);
  assert.match(rule, /actionGroups: \{ groupIds: \[actionGroupId\] \}/);
});

test("cost alerts stay off by default and, when enabled, every rule notifies the action group", () => {
  const main = read("main.bicep");
  assert.match(main, /@allowed\(\['disabled', 'enabled'\]\)\s+param costAlertsMode string = 'disabled'/);
  const parameters = JSON.parse(read("main.parameters.json")).parameters;
  assert.equal(parameters.costAlertsMode.value, "${PROCUREMENT_COST_ALERTS_MODE=disabled}");
  for (const name of ["costCurrency", "costDailyThreshold", "costAnomalyPercent", "costAnomalyFloor"]) assert.match(parameters[name].value, /^\$\{PROCUREMENT_COST_[A-Z_]+=\}$/, name);
  const workflow = readFileSync(resolve(infrastructure, "../../.github/workflows/promote-environment.yml"), "utf8");
  assert.match(workflow, /PROCUREMENT_COST_ALERTS_MODE: \$\{\{ vars\.PROCUREMENT_COST_ALERTS_MODE \|\| 'disabled' \}\}/);
  assert.match(read("modules/environment.bicep"), /module costAlertRules 'cost-alerts\.bicep' = if \(costAlerts\.enabled\)/);
  assert.match(read("modules/identities.bicep"), /param costCollection bool = false/);

  const alerts = read("modules/cost-alerts.bicep");
  assert.match(alerts, /72fafb9e-0641-4937-9268-a91bfd8191a3/, "Cost Management Reader");
  assert.match(alerts, /3913510d-42f4-4e42-8a64-420c390055eb/, "Monitoring Metrics Publisher");
  assert.deepEqual([...alerts.matchAll(/id: '(cost-[a-z-]+)'/g)].map((match) => match[1]), ["cost-daily-threshold", "cost-anomaly", "cost-collection"]);
  assert.match(alerts, /resource alerts 'Microsoft\.Insights\/scheduledQueryRules@[^']+' = \[for rule in rules:[\s\S]*actions: \{ actionGroups: \[actionGroupId\] \}/);
  assert.match(alerts, /thresholds: 'provisional'/);
  assert.match(alerts, /application-insights\.md#cost-alerts/);
  assert.doesNotMatch(alerts, /Microsoft\.Consumption\/budgets/);
});

test("the preprovision hook rejects an incomplete enabled cost-alert configuration", () => {
  const base = { AZURE_ENV_NAME: "test", AZURE_RESOURCE_GROUP: "rg-procurement-test-synthetic", PROCUREMENT_AGENT_VERSION: "v1",
    PROCUREMENT_IMAGE_REFERENCE: `example.azurecr.io/procurement@sha256:${"a".repeat(64)}` };
  const check = (extra) => spawnSync(process.execPath, [fileURLToPath(new URL("../../scripts/preprovision-check.mjs", import.meta.url))],
    { env: { ...process.env, AZURE_SUBSCRIPTION_ID: "", ...base, ...extra }, encoding: "utf8" });
  const enabled = { PROCUREMENT_COST_ALERTS_MODE: "enabled", PROCUREMENT_COST_CURRENCY: "EUR", PROCUREMENT_COST_DAILY_THRESHOLD: "20",
    PROCUREMENT_COST_ANOMALY_PERCENT: "150", PROCUREMENT_COST_ANOMALY_FLOOR: "5" };
  assert.equal(check({}).status, 0, check({}).stderr);
  assert.equal(check(enabled).status, 0, check(enabled).stderr);
  assert.match(check({ ...enabled, PROCUREMENT_COST_DAILY_THRESHOLD: "" }).stderr, /PROCUREMENT_COST_DAILY_THRESHOLD/);
  assert.match(check({ ...enabled, PROCUREMENT_COST_ANOMALY_PERCENT: "90" }).stderr, /must exceed 100/);
  assert.match(check({ ...enabled, PROCUREMENT_COST_CURRENCY: "EURO" }).stderr, /ISO 4217/);
  assert.match(check({ PROCUREMENT_COST_ALERTS_MODE: "on" }).stderr, /disabled or enabled/);
});
