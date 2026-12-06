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

// Collects every nested deployment anywhere in the compiled template, with its symbolic name where the template has one.
function nestedDeployments(template) {
  const found = [];
  (function walk(node, key) {
    if (Array.isArray(node)) return node.forEach((item) => walk(item));
    if (!node || typeof node !== "object") return;
    if (node.type === "Microsoft.Resources/deployments") found.push({ key, name: node.name, deployment: node });
    for (const [childKey, value] of Object.entries(node)) walk(value, childKey);
  })(template);
  return found;
}

const template = compile("main.bicep");

test("a datastore-phase provision creates everything the migration needs but no application revision, journey or campaign job", async () => {
  assert.deepEqual(template.parameters.deploymentPhase.allowedValues, ["datastore", "application"]);
  assert.equal(template.parameters.deploymentPhase.defaultValue, "application", "a manual azd provision still deploys the application");
  const parameters = JSON.parse(await readFile(resolve(root, "infrastructure", "main.parameters.json"), "utf8")).parameters;
  assert.equal(parameters.deploymentPhase.value, "${PROCUREMENT_DEPLOYMENT_PHASE=application}");
  const deployments = nestedDeployments(template);
  const find = (label, match) => {
    const matches = deployments.filter(match);
    assert.equal(matches.length, 1, label);
    return matches[0].deployment;
  };
  const named = (name) => ({ name: candidate }) => candidate === name;
  const environment = find("environment", named("[format('procurement-{0}', parameters('environmentName'))]"));
  assert.match(JSON.stringify(environment.properties.parameters.deployApplication), /equals\(parameters\('deploymentPhase'\), 'application'\)/);
  const regions = find("regions", ({ key }) => key === "regions");
  assert.equal(regions.properties.parameters.deployApplication.value, "[parameters('deployApplication')]");
  for (const gated of ["ca", "job", "campaign", "health-probe"]) assert.equal(find(gated, named(`[format('${gated}-{0}', parameters('location'))]`)).condition, "[parameters('deployApplication')]", gated);
  for (const [label, match] of [
    ["vault", named("[format('kv-{0}', parameters('location'))]")], ["container environment", named("[format('cae-{0}', parameters('location'))]")],
    ["storage jobs", ({ key }) => key === "storageJobs"], ["datastore", ({ key }) => key === "datastore"], ["regions", ({ key }) => key === "regions"],
    ["identities", named("[format('procurement-{0}-identities', parameters('environmentName'))]")],
  ]) assert.equal(find(label, match).condition, undefined, `${label} must deploy in both phases`);
});

test("the environment template requires a digest image and synthetic environment name", () => {
  assert.deepEqual(template.parameters.environmentName.allowedValues, ["test", "qualification", "prod-sim"]);
  assert.equal(template.parameters.imageReference.defaultValue, undefined);
  assert.equal(template.parameters.syntheticAccessKey.type, "securestring");
  assert.equal(template.parameters.primaryLocation.defaultValue, "swedencentral");
  assert.equal(template.parameters.standbyLocation.defaultValue, "francecentral", "West Europe SQL is ProvisioningDisabled for the sandbox subscription");
});

test("the single-region test environment scales to zero while standby environments stay warm", () => {
  const fallback = template.parameters.minReplicas.defaultValue;
  assert.equal(typeof fallback, "string");
  assert.match(fallback, /equals\(parameters\('environmentName'\), 'test'\), 0, 1\)/);
});

test("Front Door origin ingress is opt-in and environments and vaults stay private", async () => {
  assert.deepEqual(template.parameters.frontDoorOriginMode.allowedValues, ["disabled", "enabled"]);
  assert.equal(template.parameters.frontDoorOriginMode.defaultValue, "disabled");
  const parameters = JSON.parse(await readFile(resolve(root, "infrastructure", "main.parameters.json"), "utf8")).parameters;
  assert.equal(parameters.frontDoorOriginMode.value, "${PROCUREMENT_FRONT_DOOR_ORIGIN_MODE=disabled}");
  assert.deepEqual(moduleParameterValues(template, "frontDoorOriginMode"), [
    "[parameters('frontDoorOriginMode')]",
    "[parameters('frontDoorOriginMode')]",
  ]);
  assert.deepEqual(moduleParameterValues(template, "ingressExternal"), ["[equals(parameters('frontDoorOriginMode'), 'enabled')]"]);
  assert.equal(template.parameters.frontDoorId.defaultValue, "");
  assert.equal(parameters.frontDoorId.value, "${PROCUREMENT_FRONT_DOOR_ID=}");
  const compiled = JSON.stringify(template);
  assert.match(compiled, /"frontDoorId":"\[if\(and\(equals\(parameters\('frontDoorOriginMode'\), 'enabled'\), empty\(parameters\('frontDoorId'\)\)\), createObject\('value', fail\(/);
  // The origin restriction reaches the app only with the opt-in, so a disabled deployment keeps the revision unchanged.
  assert.match(compiled, /"frontDoorOriginEnv":"\[if\(equals\(parameters\('frontDoorOriginMode'\), 'enabled'\), createArray\(createObject\('name', 'FRONT_DOOR_ORIGIN_MODE', 'value', 'enabled'\), createObject\('name', 'FRONT_DOOR_ID', 'value', parameters\('frontDoorId'\)\)\), createArray\(\)\)\]"/);
  assert.match(compiled, /concat\(variables\('runtimeEnv'\), variables\('authEnv'\), variables\('frontDoorOriginEnv'\)\)/);
  assert.deepEqual(moduleParameterValues(template, "internal"), [true]);
  assert.deepEqual(moduleParameterValues(template, "publicNetworkAccess"), ["Disabled", "Disabled"]);
  assert.deepEqual(moduleParameterValues(template, "enableRbacAuthorization"), [true]);
});

test("Entra sign-in is opt-in, secretless, and keeps the fixture-identity harness port inside the environment", async () => {
  assert.deepEqual(template.parameters.authMode.allowedValues, ["mock", "entra"]);
  assert.equal(template.parameters.authMode.defaultValue, "mock");
  assert.deepEqual(template.parameters.entraPrivilegedMfa.allowedValues, ["require-amr", "tenant-policy"]);
  const parameters = JSON.parse(await readFile(resolve(root, "infrastructure", "main.parameters.json"), "utf8")).parameters;
  assert.equal(parameters.authMode.value, "${PROCUREMENT_AUTH_MODE=mock}");
  const compiled = JSON.stringify(template);
  const mappings = compiled.match(/"additionalPortMappings":"(\[if\(variables\('entraSignIn'\)[^"]*)"/)?.[1] ?? "";
  assert.match(mappings, /createObject\('external', false\(\), 'targetPort', variables\('harnessPort'\)/, "the harness port is never external");
  assert.doesNotMatch(mappings, /'external', true\(\)/);
  assert.match(compiled, /ENTRA_CLIENT_ASSERTION_MI_CLIENT_ID/, "the runtime identity signs the client assertion");
  assert.doesNotMatch(compiled, /ENTRA_CLIENT_SECRET/, "no client secret is ever deployed");
  assert.match(compiled, /'http:\/\/\{0\}:\{1\}', parameters\('resourceNames'\)\.app, variables\('harnessPort'\)/, "jobs reach the named app through the private harness port in entra mode");
});

test("registry pull grants exist before any app or job pulls the image, without a dependency cycle", () => {
  const deployments = Object.values(template.resources).filter((resource) => resource.type === "Microsoft.Resources/deployments");
  const named = (fragment) => deployments.filter((deployment) => JSON.stringify(deployment.name).includes(fragment));
  const [registryAccess] = named("-registry-access");
  const [identities] = named("-identities");
  const [environment] = deployments.filter((deployment) => deployment !== registryAccess && deployment !== identities);
  assert.ok(registryAccess && identities && environment, "expected identities, registry-access and environment deployments");
  const dependsOn = (deployment, other) => {
    const symbol = Object.entries(template.resources).find(([, resource]) => resource === other)?.[0];
    return (deployment.dependsOn ?? []).some((entry) => entry === symbol || entry.includes(`'Microsoft.Resources/deployments', ${other.name.slice(1, -1)})`));
  };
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

test("regional monitoring keeps ingestion controls and local alerts independent of remote workspaces", () => {
  const deployments = nestedDeployments(template);
  const regionalMonitoring = deployments.find(({ key }) => key === "monitoring").deployment;
  const workspaces = deployments.find(({ key }) => key === "workspaces").deployment;
  const regions = deployments.find(({ key }) => key === "regions").deployment;
  const monitoring = regionalMonitoring.properties.template;
  assert.equal(workspaces.copy.count, "[length(parameters('locations'))]");
  assert.equal(regionalMonitoring.copy.count, "[length(parameters('locations'))]");
  assert.equal(workspaces.properties.parameters.dataRetention.value, 30);
  assert.equal(workspaces.properties.parameters.name.value, "[variables('names').regions[copyIndex()].workspace]");
  const workspaceResource = Object.values(workspaces.properties.template.resources).find((resource) => resource.type === "Microsoft.OperationalInsights/workspaces");
  assert.match(workspaceResource.properties.features.disableLocalAuth, /disableLocalAuth.*true\(\)/);
  assert.match(regionalMonitoring.properties.parameters.workspaceId.value, /workspaces.*copyIndex/);
  assert.match(regions.properties.parameters.workspaceId.value, /workspaces.*copyIndex/);
  assert.match(regions.properties.parameters.applicationInsightsConnectionString.value, /monitoring.*copyIndex/);
  assert.match(regionalMonitoring.properties.parameters.alwaysOnRegions, /minReplicas.*locations.*copyIndex/);
  assert.match(regionalMonitoring.properties.parameters.otherWorkspaceIds.value, /take\(variables\('workspaceIds'\), copyIndex\(\)\), skip\(variables\('workspaceIds'\), add\(copyIndex\(\), 1\)\)/);
  assert.doesNotMatch(regionalMonitoring.properties.parameters.otherWorkspaceIds.value, /reference\(/);
  const resources = Object.values(monitoring.resources);
  const insights = resources.find((resource) => resource.type === "Microsoft.Insights/components");
  assert.equal(insights.properties.DisableLocalAuth, true);
  assert.equal(insights.properties.WorkspaceResourceId, "[parameters('workspaceId')]");
  assert.equal(insights.properties.RetentionInDays, 30);
  assert.equal(resources.find((resource) => resource.type === "Microsoft.Insights/components/CurrentBillingFeatures").properties.DataVolumeCap.Cap, 1);
  const alert = resources.find((resource) => resource.type === "Microsoft.Insights/scheduledQueryRules");
  assert.deepEqual(alert.properties.scopes, ["[parameters('workspaceId')]"]);
  assert.deepEqual(alert.properties.actions.actionGroups, ["[parameters('actionGroupId')]"]);
  const catalogue = monitoring.variables.catalogue;
  const query = (id) => catalogue.find((rule) => rule.id === id).query;
  assert.match(query("agent-failures"), /completed >= 20 and 100\.0 \* failed \/ completed > 10/);
  assert.match(query("agent-failures"), /in \("proposed", "failed"\)/, "guardrail blocks and approval waits must not become outages");
  assert.match(monitoring.variables.dependencyFailuresBody, /!= "refused"/);
  assert.match(monitoring.variables.requestFailuresBody, /!endswith "\/healthz/);
  assert.match(monitoring.variables.liveFilter, /monitoring\.drill"\]\) != "true"/);
  assert.match(monitoring.variables.drillFilter, /monitoring\.drill"\]\) == "true"/);
  // Each test-only twin must evaluate exactly its live rule's body, but only over drill-marked telemetry.
  for (const [live, twin, body] of [["dependency-failures", "controlled-drill", "dependencyFailuresBody"],
    ["agent-latency", "controlled-drill-latency", "agentLatencyBody"], ["agent-stuck", "controlled-drill-stuck", "agentStuckBody"],
    ["request-failures", "controlled-drill-availability", "requestFailuresBody"]]) {
    assert.match(query(live), new RegExp(`variables\\('liveFilter'\\), variables\\('${body}'\\)`), live);
    assert.match(query(twin), new RegExp(`variables\\('drillFilter'\\), variables\\('${body}'\\)`), twin);
    assert.equal(catalogue.find((rule) => rule.id === twin).enabled, "[equals(parameters('environmentName'), 'test')]", twin);
  }
  assert.equal(catalogue.find((rule) => rule.id === "controlled-drill-stuck").window, "PT30M", "the stuck twin must age out and resolve");
  assert.equal(monitoring.parameters.deployedAt.defaultValue, "[utcNow('o')]");
  assert.match(query("missing-heartbeat"), /now\(\) > datetime\(\{0\}\) \+ \{1\}m.*parameters\('deployedAt'\).*variables\('heartbeatGraceMinutes'\)/s);
  assert.equal(monitoring.variables.heartbeatGraceMinutes, 30);
  assert.doesNotMatch(JSON.stringify(monitoring.variables), /\$\{/, "KQL must not contain uninterpolated Bicep placeholders");
  assert.match(catalogue.find((rule) => rule.id === "missing-heartbeat").enabled, /alwaysOnRegions/);
  for (const id of ["agent-failures", "agent-latency", "agent-stuck", "dependency-failures", "request-failures", "missing-heartbeat", "ingestion-budget",
    "controlled-drill", "controlled-drill-latency", "controlled-drill-stuck", "controlled-drill-availability"]) {
    assert.doesNotMatch(query(id), /crossDependencies|otherWorkspaceIds|workspace\(/, `${id} must not require the remote workspace`);
  }
  assert.match(query("cross-region-failures"), /crossDependencies/);
  assert.match(query("cross-region-failures"), /affectedRegions >= 2/);
  assert.match(catalogue.find((rule) => rule.id === "cross-region-failures").enabled, /otherWorkspaceIds/);
  assert.match(monitoring.variables.crossDependencies, /workspace\(/);
  assert.match(monitoring.variables.crossFilter, /allInsightsIds/);
  const workbook = resources.find((resource) => resource.type === "Microsoft.Insights/workbooks");
  assert.match(workbook.name, /primary/);
  assert.match(JSON.stringify(workbook.properties.serializedData), /crossDependencies/);
  const drill = deployments.find(({ name }) => String(name).includes("monitoring-drill-")).deployment;
  assert.match(drill.condition, /deployApplication/);
  assert.match(drill.condition, /equals\(parameters\('environmentName'\), 'test'\)/);
  assert.equal(template.parameters.monitoringOwnerEmail.type, "securestring");
  for (const output of ["APPLICATION_INSIGHTS_RESOURCE_ID", "APPLICATION_INSIGHTS_RESOURCE_IDS", "MONITORING_WORKSPACE_RESOURCE_IDS", "MONITORING_ALERT_RESOURCE_IDS", "MONITORING_WORKBOOK_RESOURCE_IDS", "MONITORING_DRILL_JOB_NAMES"]) {
    assert.ok(template.outputs[output], output);
  }
});

test("health alerts use the local model and human action group; workbooks include each region", () => {
  const monitoring = nestedDeployments(template).find(({ key }) => key === "monitoring").deployment.properties.template;
  const alerts = monitoring.resources.healthAlerts;
  assert.equal(alerts.type, "Microsoft.Insights/scheduledQueryRules");
  assert.deepEqual(alerts.properties.scopes, ["[parameters('workspaceId')]"]);
  assert.deepEqual(alerts.properties.actions.actionGroups, ["[parameters('actionGroupId')]"]);
  assert.equal(alerts.properties.autoMitigate, true);
  assert.match(alerts.name, /alert-\{0\}-health-\{1\}/);
  assert.match(alerts.properties.criteria.allOf[0].query, /localHealth/);
  assert.doesNotMatch(monitoring.variables.localHealth, /otherWorkspaceIds|workspace\(/);
  const workbookItems = monitoring.variables.copy.find(({ name }) => name === "healthWorkbookItems");
  assert.match(JSON.stringify(workbookItems), /allLocations/);
  assert.match(JSON.stringify(workbookItems), /allWorkspaceIds/);
  assert.deepEqual(monitoring.variables.healthSeverities.map(({ state, severity }) => [state, severity]), [
    ["unhealthy", 2], ["degraded", 3],
  ]);
});

test("every application region runs a scheduled health probe that feeds the health model without waking a scale-to-zero app", async () => {
  const probe = nestedDeployments(template).find(({ name }) => name === "[format('health-probe-{0}', parameters('location'))]").deployment;
  const parameters = probe.properties.parameters;
  assert.equal(parameters.triggerType.value, "Schedule");
  assert.equal(parameters.scheduleTriggerConfig.value.cronExpression, "*/5 * * * *");
  assert.equal(parameters.name.value, "[parameters('resourceNames').healthJob]");
  assert.deepEqual(parameters.managedIdentities.value.userAssignedResourceIds, ["[parameters('runtimeIdentityId')]", "[parameters('journeyIdentityId')]"]);
  const [container] = parameters.containers.value;
  assert.deepEqual(container.command, ["node", "src/monitoring/probe.ts"]);
  const env = Object.fromEntries(container.env.map(({ name, value, secretRef }) => [name, value ?? `secret:${secretRef}`]));
  assert.match(env.HEALTH_PROBE_FLOWS, /greater\(parameters\('minReplicas'\), 0\)/, "flows are probed on the schedule only when the app is always on");
  assert.equal(env.HEALTH_PROBE_FAULT, undefined, "faults are injected only by a manual drill start");
  assert.equal(env.AZURE_CLIENT_ID, "[parameters('runtimeClientId')]");
  assert.equal(env.PROBE_REGISTRY_CLIENT_ID, "[parameters('journeyClientId')]");
  assert.match(env.SYNTHETIC_ACCESS_KEY, /^secret:/);
  for (const required of ["PROBE_TARGET_URL", "AZURE_SQL_SERVER", "AZURE_SQL_GEO_PARTNERS", "PROBE_VAULT_URI", "PROBE_REGISTRY", "APPLICATIONINSIGHTS_CONNECTION_STRING"]) assert.ok(env[required], required);
  const names = await readFile(resolve(root, "infrastructure/modules/resource-names.bicep"), "utf8");
  assert.match(names, /healthJob: .*'job-h'/, "fresh job names stay within the 32-character limit like job-c and job-m");
  assert.ok(template.outputs.HEALTH_PROBE_JOB_NAMES);
  const kql = await readFile(resolve(root, "infrastructure/modules/health-model.kql"), "utf8");
  assert.match(kql, /"component\.probe", "flow\.probe"/);
  assert.match(kql, /"not-deployed"/);
  assert.doesNotMatch(kql, /max_of\(rank, 1\)/, "flows are decided by their own probe, not floored at unknown");
});

// ARM validates every reference() in an unconditional nested template when the deployment starts, even inside a false if().
// A single-region deployment has only copy index 0, so any other index fails there (promotion run 47642186088).
test("no unconditional template expression references a regional copy other than its own or the primary", () => {
  const violations = [];
  (function scan(scope, path) {
    const regional = new Set(Object.entries(scope.resources ?? {}).filter(([, resource]) => /length\(parameters\('locations'\)\)/.test(String(resource.copy?.count))).map(([symbol]) => symbol));
    (function walk(node, at) {
      if (Array.isArray(node)) return node.forEach((item, i) => walk(item, `${at}[${i}]`));
      if (typeof node === "string") {
        for (const [, symbol, index] of node.matchAll(/reference\('(\w+)\[(\d+)\]'/g)) if (regional.has(symbol) && index !== "0") violations.push(`${at}: ${symbol}[${index}]`);
        for (const [, symbol, index] of node.matchAll(/reference\(format\('(\w+)\[\{0\}\]', ((?:[^()]|\((?:[^()]|\([^()]*\))*\))*)\)/g)) {
          if (regional.has(symbol) && !/^(?:copyIndex\((?:'\w+')?\)|0)$/.test(index)) violations.push(`${at}: ${symbol}[${index}]`);
        }
        return;
      }
      if (!node || typeof node !== "object") return;
      if (node.condition !== undefined) return;
      if (node.type === "Microsoft.Resources/deployments" && node.properties?.template) {
        const { template: inner, ...rest } = node.properties;
        walk({ ...node, properties: rest }, at);
        return scan(inner, `${at}.template`);
      }
      for (const [key, value] of Object.entries(node)) walk(value, `${at}.${key}`);
    })({ resources: scope.resources, outputs: scope.outputs, variables: scope.variables }, path);
  })(template, "main");
  assert.deepEqual(violations, []);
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

// ARM rejects a registry that disables exports while public network access is enabled
// (DisableExport_PublicNetworkAccessMustBeDisabled); AVM 0.13.3 defaults exportPolicyStatus to "disabled"
// and leaves publicNetworkAccess unset (provider default "Enabled"), so both must be explicit and compatible.
test("the shared registry sets an explicit, provider-compatible public endpoint and export policy", () => {
  const registry = compile("shared-registry.bicep");
  const [publicNetworkAccess] = moduleParameterValues(registry, "publicNetworkAccess");
  const [exportPolicyStatus] = moduleParameterValues(registry, "exportPolicyStatus");
  const [defaultAction] = moduleParameterValues(registry, "networkRuleSetDefaultAction");
  assert.equal(publicNetworkAccess, "Enabled", "decision: authenticated public endpoint");
  assert.ok(!(exportPolicyStatus !== "enabled" && publicNetworkAccess !== "Disabled"), "exports may only be disabled when public network access is disabled");
  assert.equal(defaultAction, "Allow", "a Deny default with no IP rules would block every pull and push on the public endpoint");
});

test("the Docker build context excludes local state and secrets but keeps the Dockerfile's inputs", async () => {
  const patterns = (await readFile(resolve(root, ".dockerignore"), "utf8")).split(/\r?\n/).map((l) => l.trim()).filter((l) => l && !l.startsWith("#"));
  for (const required of [".azure", ".env", "node_modules", "*.sqlite", "*.sqlite3", "*.db", "*.db-wal", "*.sqlite3-wal", "*-journal", "*-ledger.jsonl", ".seeded-evidence-*"]) {
    assert.ok(patterns.some((p) => p === required || p === `**/${required}` || p.startsWith(`${required}`)), `missing ${required}`);
  }
  const dockerfile = await readFile(resolve(root, "Dockerfile"), "utf8");
  const copies = [...dockerfile.matchAll(/^COPY\s+(.+?)\s+\S+$/gm)].map((m) => m[1]);
  const inputs = [...new Set(copies.filter((source) => !source.startsWith("--from=")).flatMap((source) => source.split(/\s+/)))];
  assert.deepEqual(inputs.sort(), ["package-lock.json", "package.json", "scripts/prepare-eforms-sdk.mjs", "src", "src/eforms/eforms-sdk.lock.json"]);
  for (const input of inputs) {
    assert.ok(!patterns.some((p) => p.replace(/^\*\*\//, "") === input || p === "*"), `${input} must stay in the build context`);
  }
  // The image's eForms SDK rules are always rebuilt from the pinned lock in a build stage, never copied from a developer machine.
  assert.ok(patterns.includes(".eforms-sdk"), "locally prepared SDK artefacts must stay out of the build context");
  const [build, runtime] = dockerfile.split(/^(?=FROM )/m).filter((stage) => stage.startsWith("FROM "));
  assert.match(build, /^FROM \S+ AS eforms$/m);
  assert.match(build, /^RUN node scripts\/prepare-eforms-sdk\.mjs\b/m);
  assert.deepEqual(copies.filter((source) => source.startsWith("--from=")), ["--from=eforms /app/.eforms-sdk"]);
  assert.match(runtime, /^RUN npm ci --omit=dev$/m);
  assert.doesNotMatch(runtime, /prepare-eforms-sdk|xslt3/);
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
  const valid = { AZURE_ENV_NAME: "test", AZURE_RESOURCE_GROUP: "rg-procurement-test-synthetic", PROCUREMENT_IMAGE_REFERENCE: digestImage, PROCUREMENT_AGENT_VERSION: "DEPLOY-001-AGENT-V1", PROCUREMENT_COST_CENTER: "synthetic", PROCUREMENT_RESOURCE_OWNER: "procurement" };
  assert.equal(check(valid), 0);
  assert.notEqual(check({ ...valid, PROCUREMENT_IMAGE_REFERENCE: "crprocurementsyn.azurecr.io/procurement/officer-workspace:latest" }), 0);
  assert.notEqual(check({ ...valid, AZURE_ENV_NAME: "production" }), 0);
  assert.notEqual(check({ ...valid, AZURE_RESOURCE_GROUP: "rg-shared" }), 0);
  assert.notEqual(check({ ...valid, PROCUREMENT_AGENT_VERSION: "" }), 0);
  assert.equal(check({ ...valid, PROCUREMENT_COST_CENTER: undefined, PROCUREMENT_RESOURCE_OWNER: undefined }), 0);
  assert.equal(check({ ...valid, PROCUREMENT_COST_CENTER: "", PROCUREMENT_RESOURCE_OWNER: "" }), 0);
  assert.notEqual(check({ ...valid, PROCUREMENT_COST_CENTER: " " }), 0);
  assert.notEqual(check({ ...valid, PROCUREMENT_RESOURCE_OWNER: " " }), 0);
  assert.equal(template.parameters.costCenter.defaultValue, "procurement-synthetic");
  assert.equal(template.parameters.owner.defaultValue, "JoranBergfeld");
});

test("the private journey and storage jobs pass container cpu as the string the AVM job module requires", () => {
  const jobs = [];
  (function walk(node) {
    if (Array.isArray(node)) return node.forEach(walk);
    if (!node || typeof node !== "object") return;
    if (node.type === "Microsoft.Resources/deployments" && node.properties?.parameters?.containers &&
      JSON.stringify(node.properties.template ?? {}).includes('"Microsoft.App/jobs"')) jobs.push(node.properties.parameters.containers.value);
    Object.values(node).forEach(walk);
  })(template);
  assert.equal(jobs.length, 6, "expected journey, campaign, health probe, test monitoring drill, looped storage and gated cost collector job deployments");
  // A json() expression compiles to "[json('0.25')]" and reaches ARM as a Float, which the job module rejects.
  for (const containers of jobs) for (const container of containers) assert.match(container.resources.cpu, /^\d+(\.\d+)?$/);
});

test("storage jobs use the environment's resolved resource names", () => {
  const deployments = [];
  (function walk(node) {
    if (Array.isArray(node)) return node.forEach(walk);
    if (!node || typeof node !== "object") return;
    if (node.type === "Microsoft.Resources/deployments") deployments.push(node);
    Object.values(node).forEach(walk);
  })(template);
  const storageJobs = deployments.find((d) => d.properties.template?.variables?.configurations);
  assert.equal(storageJobs.properties.parameters.resourceNames.value, "[variables('names').storageJobs]");
  const jobModule = storageJobs.properties.template.resources.jobs ?? Object.values(storageJobs.properties.template.resources).find((r) => r.copy);
  assert.equal(jobModule.properties.parameters.name.value, "[parameters('resourceNames')[variables('configurations')[copyIndex()].suffix]]");
});

test("container environments ship console logs to the workspace with Entra auth, not the disabled shared key", () => {
  const environments = [];
  (function walk(node) {
    if (Array.isArray(node)) return node.forEach(walk);
    if (!node || typeof node !== "object") return;
    if (node.type === "Microsoft.Resources/deployments" && node.properties?.parameters?.appLogsConfiguration) environments.push(node.properties.parameters);
    Object.values(node).forEach(walk);
  })(template);
  assert.equal(environments.length, 1, "a loop declares the regional container environments");
  const [parameters] = environments;
  // The workspace has local (shared-key) auth disabled, which silently drops the log-analytics destination.
  assert.deepEqual(parameters.appLogsConfiguration.value, { destination: "azure-monitor" });
  const [setting] = parameters.diagnosticSettings.value;
  assert.equal(setting.workspaceResourceId, "[parameters('workspaceId')]");
  assert.equal(setting.logAnalyticsDestinationType, "Dedicated");
  assert.deepEqual(setting.logCategoriesAndGroups, [{ categoryGroup: "allLogs" }]);
});

test("the durable store uses private Entra-only Basic SQL with a manual geo failover group", () => {
  const resources = [];
  (function walk(node) {
    if (!node || typeof node !== "object") return;
    if (typeof node.type === "string") resources.push(node);
    Object.values(node).forEach(walk);
  })(template);
  const servers = resources.filter((resource) => resource.type === "Microsoft.Sql/servers");
  const databases = resources.filter((resource) => resource.type === "Microsoft.Sql/servers/databases");
  assert.equal(servers.length, 1, "a loop declares the regional servers");
  assert.equal(servers[0].properties.publicNetworkAccess, "Disabled");
  assert.equal(servers[0].properties.administrators.azureADOnlyAuthentication, true);
  assert.equal(servers[0].properties.administratorLoginPassword, undefined);
  assert.equal(databases.length, 2);
  for (const db of databases) assert.deepEqual(db.sku, { name: "Basic", tier: "Basic", capacity: 5 });
  const [fog] = resources.filter((resource) => resource.type === "Microsoft.Sql/servers/failoverGroups");
  assert.equal(fog.properties.readWriteEndpoint.failoverPolicy, "Manual");
  assert.ok(resources.some((resource) => resource.type === "Microsoft.Network/privateEndpoints" &&
    resource.properties.privateLinkServiceConnections.some((connection) => connection.properties.groupIds.includes("sqlServer"))));
});

test("the Fabric KPI capacity is limited to the approved F2 SKU in Sweden Central and tagged synthetic", () => {
  const fabric = compile("fabric-capacity.bicep");
  const capacity = fabric.resources.find((r) => r.type === "Microsoft.Fabric/capacities");
  assert.deepEqual(fabric.parameters.skuName.allowedValues, ["F2"]);
  assert.deepEqual(fabric.parameters.location.allowedValues, ["swedencentral"]);
  assert.equal(fabric.parameters.administrators.defaultValue, undefined);
  assert.equal(capacity.tags.data, "synthetic-only");
  assert.equal(capacity.tags.authoritative, "false");
});
