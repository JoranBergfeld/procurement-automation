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

// The release scope the split deploys; the default single-stage shape is main's template, frozen in single-stage/.
const template = compile("release.bicep");
// The data scope: SQL, the SQL-capable identities, the storage jobs and the officer-workspace app.
const data = compile("data.bicep");

test("a datastore-phase provision creates everything the migration needs but no application revision", async () => {
  assert.equal(template.parameters.deploymentPhase, undefined, "the release scope has no SQL phase");
  assert.deepEqual(data.parameters.deploymentPhase.allowedValues, ["datastore", "application"]);
  assert.equal(data.parameters.deploymentPhase.defaultValue, "application");
  const parameters = await readFile(resolve(root, "infrastructure", "data.bicepparam"), "utf8");
  assert.match(parameters, /param deploymentPhase = readEnvironmentVariable\('PROCUREMENT_DEPLOYMENT_PHASE', 'application'\)/);
  const deployments = nestedDeployments(data);
  const find = (label, key) => {
    const matches = deployments.filter((deployment) => deployment.key === key);
    assert.equal(matches.length, 1, label);
    return matches[0].deployment;
  };
  assert.equal(find("apps", "apps").condition, "[equals(parameters('deploymentPhase'), 'application')]");
  for (const key of ["identities", "registryAccess", "datastore", "runtimeGrants", "storageJobs"]) {
    assert.equal(find(key, key).condition, undefined, `${key} must deploy in both phases`);
  }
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
  for (const scope of [template, data]) {
    assert.deepEqual(scope.parameters.frontDoorOriginMode.allowedValues, ["disabled", "enabled"]);
    assert.equal(scope.parameters.frontDoorOriginMode.defaultValue, "disabled");
  }
  const parameters = JSON.parse(await readFile(resolve(root, "infrastructure", "main.parameters.json"), "utf8")).parameters;
  assert.equal(parameters.frontDoorOriginMode.value, "${PROCUREMENT_FRONT_DOOR_ORIGIN_MODE=disabled}");
  const dataParameters = await readFile(resolve(root, "infrastructure", "data.bicepparam"), "utf8");
  assert.match(dataParameters, /param frontDoorOriginMode = readEnvironmentVariable\('PROCUREMENT_FRONT_DOOR_ORIGIN_MODE', 'disabled'\)/);
  assert.match(dataParameters, /param frontDoorId = readEnvironmentVariable\('PROCUREMENT_FRONT_DOOR_ID', ''\)/);
  assert.deepEqual(moduleParameterValues(data, "frontDoorOriginMode"), ["[parameters('frontDoorOriginMode')]"]);
  assert.deepEqual(moduleParameterValues(data, "ingressExternal"), ["[equals(parameters('frontDoorOriginMode'), 'enabled')]"]);
  assert.deepEqual(moduleParameterValues(template, "ingressExternal"), [], "the release scope exposes no app");
  assert.equal(data.parameters.frontDoorId.defaultValue, "");
  const compiled = JSON.stringify(data);
  assert.match(compiled, /"frontDoorId":"\[if\(and\(equals\(parameters\('frontDoorOriginMode'\), 'enabled'\), empty\(parameters\('frontDoorId'\)\)\), createObject\('value', fail\(/);
  // The origin restriction reaches the app only with the opt-in, so a disabled deployment keeps the revision unchanged.
  assert.match(compiled, /"frontDoorOriginEnv":"\[if\(equals\(parameters\('frontDoorOriginMode'\), 'enabled'\), createArray\(createObject\('name', 'FRONT_DOOR_ORIGIN_MODE', 'value', 'enabled'\), createObject\('name', 'FRONT_DOOR_ID', 'value', parameters\('frontDoorId'\)\)\), createArray\(\)\)\]"/);
  assert.match(compiled, /concat\(variables\('runtimeEnv'\), variables\('authEnv'\), variables\('frontDoorOriginEnv'\)\)/);
  assert.deepEqual(moduleParameterValues(template, "internal"), [true]);
  assert.deepEqual(moduleParameterValues(template, "publicNetworkAccess"), ["Disabled", "Disabled"]);
  assert.deepEqual(moduleParameterValues(template, "enableRbacAuthorization"), [true]);
  // Inside the VNet an external app's own name resolves to the disabled public endpoint, so jobs keep the .internal name.
  assert.match(JSON.stringify(template), /format\('https:\/\/\{0\}', format\('\{0\}\.internal\.\{1\}', parameters\('resourceNames'\)\.app, reference\('containerEnvironment'\)/);
  assert.match(compiled, /if\(equals\(parameters\('frontDoorOriginMode'\), 'enabled'\), replace\(reference\('app'\)\.outputs\.fqdn\.value, format\('\{0\}\.', parameters\('appName'\)\), format\('\{0\}\.internal\.', parameters\('appName'\)\)\)/);
});
test("Entra sign-in is opt-in, secretless, and keeps the fixture-identity harness port inside the environment", async () => {
  for (const scope of [template, data]) {
    assert.deepEqual(scope.parameters.authMode.allowedValues, ["mock", "entra"]);
    assert.equal(scope.parameters.authMode.defaultValue, "mock");
  }
  assert.deepEqual(data.parameters.entraPrivilegedMfa.allowedValues, ["require-amr", "tenant-policy"]);
  const parameters = JSON.parse(await readFile(resolve(root, "infrastructure", "main.parameters.json"), "utf8")).parameters;
  assert.equal(parameters.authMode.value, "${PROCUREMENT_AUTH_MODE=mock}");
  assert.match(await readFile(resolve(root, "infrastructure", "data.bicepparam"), "utf8"), /param authMode = readEnvironmentVariable\('PROCUREMENT_AUTH_MODE', 'mock'\)/);
  // The tenant's Conditional Access enforces multifactor, so deployments default to tenant-policy.
  assert.equal(parameters.entraPrivilegedMfa.value, "${PROCUREMENT_ENTRA_PRIVILEGED_MFA=tenant-policy}");
  assert.match(await readFile(resolve(root, "infrastructure", "data.bicepparam"), "utf8"), /param entraPrivilegedMfa = readEnvironmentVariable\('PROCUREMENT_ENTRA_PRIVILEGED_MFA', 'tenant-policy'\)/);
  const app = JSON.stringify(data);
  const mappings = app.match(/"additionalPortMappings":"(\[if\(variables\('entraSignIn'\)[^"]*)"/)?.[1] ?? "";
  assert.match(mappings, /createObject\('external', false\(\), 'targetPort', variables\('harnessPort'\)/, "the harness port is never external");
  assert.doesNotMatch(mappings, /'external', true\(\)/);
  assert.match(app, /ENTRA_CLIENT_ASSERTION_MI_CLIENT_ID/, "the runtime identity signs the client assertion");
  for (const compiled of [app, JSON.stringify(template)]) assert.doesNotMatch(compiled, /ENTRA_CLIENT_SECRET/, "no client secret is ever deployed");
  assert.match(JSON.stringify(template), /'http:\/\/\{0\}:\{1\}', parameters\('resourceNames'\)\.app, variables\('harnessPort'\)/, "jobs reach the named app through the private harness port in entra mode");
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

test("no deployed identity carries a federated credential, so no workflow can sign in as a workload identity", () => {
  // The legacy id-procurement-<abbr>-deployment identity was created here with a GitHub credential and is retired: the
  // release and data custodian identities are bootstrapped by the owner outside these templates (README bootstrap).
  for (const scope of [template, data]) {
    assert.deepEqual(moduleParameterValues(scope, "federatedIdentityCredentials"), []);
    assert.doesNotMatch(JSON.stringify(scope), /oidcSubject|token\.actions\.githubusercontent\.com|githubRepository/);
  }
});
test("compiled SQL and job identities stay in the data scope and grant no deployment identity database or registry access", async () => {
  const find = (scope, name) => {
    const matches = nestedDeployments(scope).filter((deployment) => deployment.name === name);
    assert.equal(matches.length, 1, name);
    return matches[0].deployment;
  };
  for (const [scope, name] of [[template, "[format('procurement-{0}-identities', parameters('environmentName'))]"], [data, "[format('procurement-{0}-sql-identities', parameters('environmentName'))]"]]) {
    assert.ok(!Object.values(find(scope, name).properties.template.resources).some((resource) =>
      resource.type === "Microsoft.Authorization/roleAssignments"), "no Contributor or RBAC Administrator assignment");
  }
  const pulls = (scope, name) => {
    const value = find(scope, name).properties.parameters.pullPrincipalIds.value;
    return (Array.isArray(value) ? value : [value]).flatMap((entry) => [...entry.matchAll(/outputs\.(\w+)\.value/g)].map((match) => match[1]));
  };
  assert.deepEqual(pulls(template, "[format('procurement-{0}-registry-access', parameters('environmentName'))]"), ["journeyPrincipalId", "costPrincipalId"]);
  assert.deepEqual(pulls(data, "[format('procurement-{0}-data-registry-access', parameters('environmentName'))]"),
    ["runtimePrincipalId", "bootstrapPrincipalId", "migrationPrincipalId", "retentionPrincipalId"]);
  const datastore = find(data, "sql-datastore");
  assert.equal(datastore.properties.parameters.administratorPrincipalId.value, "[parameters('sqlAdminGroupId')]");
  const server = Object.values(datastore.properties.template.resources).find((resource) => resource.type === "Microsoft.Sql/servers");
  assert.equal(server.properties.administrators.principalType, "Group");
  assert.equal(server.properties.administrators.sid, "[parameters('administratorPrincipalId')]");
  const jobs = find(data, "sql-jobs").properties.template.variables.configurations;
  assert.equal(jobs.find((job) => job.command === "bootstrap").identity, "[parameters('bootstrapIdentityId')]");
  assert.equal(jobs.find((job) => job.command === "migrate").identity, "[parameters('migrationIdentityId')]");
  assert.ok(jobs.every((job) => !/deployment|journey/i.test(job.identity)));
  // Case-key retention is opt-in: no schedule deploys no identity or job, and the job holds only the retention identity.
  const storageJobs = find(data, "sql-jobs").properties.template;
  assert.equal(storageJobs.resources.retentionJob.condition, "[and(variables('retentionEnabled'), variables('retentionIdentityGuard'))]");
  const retention = storageJobs.resources.retentionJob.properties.parameters;
  assert.deepEqual(retention.managedIdentities.value.userAssignedResourceIds, ["[parameters('retentionIdentityId')]"]);
  assert.equal(retention.containers.value[0].command.at(-1), "src/storage/case-retention-job.ts");
  assert.ok(retention.containers.value[0].env.some((entry) => entry.name === "DATA_HANDLING_MODE" && entry.value === "synthetic-only"));
  assert.equal(find(data, "[format('procurement-{0}-sql-identities', parameters('environmentName'))]").properties.parameters.deployRetention.value, "[variables('deployRetention')]");
  assert.equal(data.parameters.caseRetentionSchedule.defaultValue, "");
  const parameters = await readFile(resolve(root, "infrastructure", "data.bicepparam"), "utf8");
  assert.match(parameters, /param sqlAdminGroupId = readEnvironmentVariable\('PROCUREMENT_SQL_ADMIN_GROUP_ID'\)/);
  assert.match(parameters, /param sqlAdminGroupName = readEnvironmentVariable\('PROCUREMENT_SQL_ADMIN_GROUP_NAME'\)/);
  const releaseParameters = JSON.parse(await readFile(resolve(root, "infrastructure", "main.parameters.json"), "utf8")).parameters;
  assert.equal(releaseParameters.sqlAdminGroupId, undefined);
});
test("the release role is an explicit allowlist for the synthetic release scopes and carries no RBAC or data grants", async () => {
  const role = JSON.parse(await readFile(resolve(root, "infrastructure", "release-role.json"), "utf8"));
  assert.deepEqual(role.DataActions, []);
  assert.deepEqual(role.NotActions, []);
  assert.deepEqual(role.NotDataActions, []);
  assert.deepEqual(role.Actions.filter((action) => action.includes("*")), ["*/read", "Microsoft.Resources/deployments/*"]);
  assert.deepEqual(role.AssignableScopes.map((scope) => scope.split("/").at(-1)),
    ["rg-procurement-test-synthetic", "rg-procurement-qualification-synthetic", "rg-procurement-prod-sim-synthetic"]);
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
  assert.equal(drill.condition, "[equals(parameters('environmentName'), 'test')]");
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
  // The probe carries the runtime (SQL) identity, so it lives in the owner-gated data scope with the app (#158).
  assert.ok(!nestedDeployments(template).some(({ name }) => /health-probe/.test(name)), "no health probe in the release scope");
  const probe = nestedDeployments(data).find(({ name }) => name === "[format('health-probe-{0}', parameters('location'))]").deployment;
  const parameters = probe.properties.parameters;
  assert.equal(parameters.triggerType.value, "Schedule");
  assert.equal(parameters.scheduleTriggerConfig.value.cronExpression, "*/5 * * * *");
  assert.equal(parameters.name.value, "[parameters('healthJobName')]");
  assert.deepEqual(parameters.managedIdentities.value.userAssignedResourceIds, ["[parameters('runtimeIdentityId')]", "[parameters('journeyIdentityId')]"]);
  const [container] = parameters.containers.value;
  assert.deepEqual(container.command, ["node", "src/monitoring/probe.ts"]);
  const env = Object.fromEntries(container.env.map(({ name, value, secretRef }) => [name, value ?? `secret:${secretRef}`]));
  assert.match(env.HEALTH_PROBE_FLOWS, /greater\(parameters\('minReplicas'\), 0\)/, "flows are probed on the schedule only when the app is always on");
  // Where it isn't, an awake replica reads its own flows over loopback instead, so exactly one source reads them.
  const selfProbe = /"name":"HEALTH_PROBE_SELF_FLOWS","value":"\[if\(greater\(parameters\('minReplicas'\), 0\), 'false', 'true'\)\]"/;
  assert.match(JSON.stringify(data), selfProbe, "a scale-to-zero app probes its own flows while awake");
  assert.equal(env.HEALTH_PROBE_FAULT, undefined, "faults are injected only by a manual drill start");
  assert.equal(env.AZURE_CLIENT_ID, "[parameters('runtimeClientId')]");
  assert.equal(env.PROBE_REGISTRY_CLIENT_ID, "[parameters('journeyClientId')]");
  assert.match(env.SYNTHETIC_ACCESS_KEY, /^secret:/);
  for (const required of ["PROBE_TARGET_URL", "AZURE_SQL_SERVER", "AZURE_SQL_GEO_PARTNERS", "PROBE_VAULT_URI", "PROBE_REGISTRY", "APPLICATIONINSIGHTS_CONNECTION_STRING"]) assert.ok(env[required], required);
  const names = await readFile(resolve(root, "infrastructure/modules/resource-names.bicep"), "utf8");
  assert.match(names, /healthJob: .*'job-h'/, "fresh job names stay within the 32-character limit like job-c and job-m");
  assert.ok(data.outputs.HEALTH_PROBE_JOB_NAMES);
  assert.equal(template.outputs.HEALTH_PROBE_JOB_NAMES, undefined);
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
  })([template, data]);
  assert.equal(jobs.length, 7, "expected journey, campaign, test monitoring drill and gated cost collector (release) plus health probe, looped storage and opt-in retention (data) job deployments");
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
  })(data);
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
  })(data);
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
