// Proves the release (deployment) identity has no SQL data-plane access, directly or indirectly (#158).
//
// A principal reaches Azure SQL data only through an Entra token for a database principal. The paths are: be (or
// become) the server administrator, become a database user, or obtain a token of an identity that is one. The last
// path is indirect: federated credentials, attaching a SQL-capable identity to a workload you control, changing or
// starting a workload that carries one, exec or auth tokens on it, or granting yourself a role that does any of this.
// These tests check each path against the release role, the release identity's delegated grants, and the resources
// each scope deploys.
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFile } from "node:fs/promises";
import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const infrastructure = (file) => resolve(root, "infrastructure", file);
const json = async (file) => JSON.parse(await readFile(infrastructure(file), "utf8"));

function compile(file) {
  const az = process.platform === "win32" ? "az.cmd" : "az";
  return JSON.parse(execFileSync(az, ["bicep", "build", "--file", infrastructure(file), "--stdout"], { encoding: "utf8", shell: process.platform === "win32", maxBuffer: 64 * 1024 * 1024 }));
}

// ARM action matching: case-insensitive, `*` matches any run of characters.
function grants(actions, operation) {
  return actions.some((action) => new RegExp(`^${action.split("*").map((part) => part.replace(/[.+?^${}()|[\]\\/]/g, "\\$&")).join(".*")}$`, "i").test(operation));
}

function walk(template, visit) {
  (function step(node) {
    if (Array.isArray(node)) return node.forEach(step);
    if (!node || typeof node !== "object") return;
    visit(node);
    Object.values(node).forEach(step);
  })(template);
}

function deployedTypes(template) {
  const types = new Set();
  walk(template, (node) => { if (typeof node.type === "string" && node.type.includes("/") && node.apiVersion) types.add(node.type); });
  return types;
}

// Identity references attached to workloads (jobs and apps) or created as user-assigned identities.
function workloadIdentities(template) {
  const found = new Set();
  walk(template, (node) => {
    for (const ids of [node.userAssignedResourceIds?.value, node.managedIdentities?.value?.userAssignedResourceIds]) {
      if (Array.isArray(ids)) ids.forEach((id) => found.add(id));
    }
  });
  return found;
}

// Names of the nested deployments that directly create a user-assigned identity.
function createdIdentities(template) {
  const names = [];
  walk(template, (node) => {
    const resources = node.type === "Microsoft.Resources/deployments" ? node.properties?.template?.resources : undefined;
    if (resources && Object.values(resources).some((resource) => resource.type === "Microsoft.ManagedIdentity/userAssignedIdentities")) names.push(node.name);
  });
  return names.sort();
}

// Operations that yield SQL data access wherever the principal holds them, regardless of which resources are in scope.
const alwaysSqlReaching = [
  "Microsoft.Sql/servers/write",
  "Microsoft.Sql/servers/administrators/write",
  "Microsoft.Sql/servers/azureADOnlyAuthentications/write",
  "Microsoft.Sql/servers/firewallRules/write",
  "Microsoft.Sql/servers/databases/write",
  "Microsoft.Sql/servers/privateEndpointConnectionsApproval/action",
  "Microsoft.ManagedIdentity/userAssignedIdentities/federatedIdentityCredentials/write",
  "Microsoft.Authorization/roleAssignments/write",
  "Microsoft.Authorization/roleDefinitions/write",
  "Microsoft.Authorization/elevateAccess/action",
  "Microsoft.App/containerApps/write",
  "Microsoft.App/containerApps/getAuthToken/action",
  "Microsoft.App/containerApps/exec/action",
  "Microsoft.App/containerApps/listSecrets/action",
  "Microsoft.App/jobs/exec/action",
  "Microsoft.App/jobs/listSecrets/action",
  "Microsoft.App/managedEnvironments/getAuthToken/action",
  "Microsoft.App/managedEnvironments/daprComponents/write",
  "Microsoft.App/managedEnvironments/storages/write",
  "Microsoft.Web/sites/write",
  "Microsoft.Compute/virtualMachines/write",
  "Microsoft.ContainerInstance/containerGroups/write",
];

// Operations that yield SQL data access only where a SQL-capable identity, or a workload carrying one, is in scope.
const sqlReachingWhereIdentityInScope = [
  "Microsoft.ManagedIdentity/userAssignedIdentities/assign/action",
  "Microsoft.App/jobs/write",
  "Microsoft.App/jobs/start/action",
];

const secretsUser = "4633458b-17de-408a-b874-0445c86b69e6";
const metricsPublisher = "3913510d-42f4-4e42-8a64-420c390055eb";
const acrPull = "7f951dda-4ed3-4680-a7ca-43fe172d538d";
const costReader = "72fafb9e-0641-4937-9268-a91bfd8191a3";
// Built-in definitions, read from the Sandbox subscription (`az role definition list --name <id>`).
const delegableRoles = {
  [secretsUser]: { actions: [], dataActions: ["Microsoft.KeyVault/vaults/secrets/getSecret/action", "Microsoft.KeyVault/vaults/secrets/readMetadata/action"] },
  [metricsPublisher]: { actions: ["Microsoft.Insights/Register/Action", "Microsoft.Support/*", "Microsoft.Resources/subscriptions/resourceGroups/read"], dataActions: ["Microsoft.Insights/Metrics/Write", "Microsoft.Insights/Telemetry/Write"] },
  [acrPull]: { actions: ["Microsoft.ContainerRegistry/registries/pull/read"], dataActions: [] },
  // Cost Management Reader: the README asks the owner to add it to the release allowlist when cost alerts are enabled.
  [costReader]: { actions: ["Microsoft.Consumption/*/read", "Microsoft.CostManagement/*/read", "Microsoft.Billing/billingPeriods/read", "Microsoft.Resources/subscriptions/read", "Microsoft.Resources/subscriptions/resourceGroups/read", "Microsoft.Support/*", "Microsoft.Advisor/configurations/read", "Microsoft.Advisor/recommendations/read", "Microsoft.Management/managementGroups/read", "Microsoft.Billing/billingProperty/read"], dataActions: [] },
};

// The release scope as PROCUREMENT_SQL_IDENTITY_SPLIT=enabled deploys it; the entry point test below proves that is all it deploys.
const release = compile("release.bicep");
const data = compile("data.bicep");

test("with the split enabled the azd entry point deploys the release scope and nothing else", async () => {
  const entry = compile("main.bicep");
  const withoutMetadata = (template) => JSON.stringify({ ...template, metadata: undefined });
  assert.equal(entry.parameters.sqlIdentitySplit.defaultValue, "disabled", "the split is off until an environment is cut over");
  assert.deepEqual(entry.parameters.sqlIdentitySplit.allowedValues, ["disabled", "enabled"]);
  assert.equal(entry.variables.splitEnabled, "[equals(parameters('sqlIdentitySplit'), 'enabled')]");
  // The entry point declares nothing of its own: only the two mutually exclusive shapes.
  assert.deepEqual(Object.keys(entry.resources), ["singleStage", "release"]);
  assert.equal(entry.resources.release.condition, "[variables('splitEnabled')]");
  assert.equal(withoutMetadata(entry.resources.release.properties.template), withoutMetadata(release), "enabled deploys exactly release.bicep");
  // ARM skips a deployment whose condition is false without validating or authorising its content, so the single-stage
  // shape, whose deployment identity is the SQL administrator, is never evaluated once the split is enabled.
  assert.equal(entry.resources.singleStage.condition, "[not(variables('splitEnabled'))]");
  const parameters = JSON.parse(await readFile(resolve(root, "infrastructure", "main.parameters.json"), "utf8")).parameters;
  assert.equal(parameters.sqlIdentitySplit.value, "${PROCUREMENT_SQL_IDENTITY_SPLIT=disabled}");
});

test("the release role holds no operation that reaches SQL in any scope", async () => {
  const role = await json("release-role.json");
  for (const operation of alwaysSqlReaching) assert.ok(!grants(role.Actions, operation), `release role grants ${operation}`);
  assert.ok(!role.Actions.some((action) => /^Microsoft\.(Sql|Authorization)\//i.test(action)), "no SQL or RBAC provider actions");
  assert.deepEqual([...role.DataActions, ...role.NotActions, ...role.NotDataActions], []);
  // Read is harmless only while no read operation returns a credential; ARM gates those behind */action operations.
  assert.deepEqual(role.Actions.filter((action) => action.includes("*")), ["*/read", "Microsoft.Resources/deployments/*"]);
});

test("the release role is never assignable where SQL or SQL-capable identities live", async () => {
  const role = await json("release-role.json");
  const link = await json("data-custodian-link-role.json");
  const custodian = await json("data-custodian-role.json");
  for (const scope of [...role.AssignableScopes, ...link.AssignableScopes]) {
    assert.match(scope, /\/resourceGroups\/rg-procurement-[a-z-]+-synthetic$/);
    assert.doesNotMatch(scope, /-data$/);
  }
  assert.ok(custodian.AssignableScopes.length > 0);
  for (const scope of custodian.AssignableScopes) assert.match(scope, /\/resourceGroups\/rg-procurement-[a-z-]+-synthetic-data$/);
  assert.deepEqual(custodian.AssignableScopes, role.AssignableScopes.map((scope) => `${scope}-data`));
});

test("the release scope deploys no SQL and no SQL-capable identity, so its identity and job rights reach none", async () => {
  const role = await json("release-role.json");
  const types = deployedTypes(release);
  assert.ok(![...types].some((type) => /^Microsoft\.Sql\//i.test(type)), "no SQL resource in the release scope");
  assert.ok(!types.has("Microsoft.App/containerApps"), "no officer-workspace app in the release scope");
  // The release scope's only workload identities are the journey and (gated) cost identities. Neither is a SQL
  // principal: the SQL admin is the data scope's bootstrap identity and the bootstrap creates users only for the
  // data scope's runtime and migration identities (asserted in the next test).
  assert.deepEqual([...workloadIdentities(release)].sort(), ["[parameters('costIdentityId')]", "[parameters('journeyIdentityId')]"]);
  assert.deepEqual(createdIdentities(release), ["id-cost", "id-journey"]);

  // Those are exactly the operations the release role needs and holds; they are safe only because of the above.
  for (const operation of sqlReachingWhereIdentityInScope) assert.ok(grants(role.Actions, operation), operation);
});

test("SQL and every SQL-capable identity and workload live only in the data scope", async () => {
  const types = deployedTypes(data);
  for (const type of ["Microsoft.Sql/servers", "Microsoft.Sql/servers/databases", "Microsoft.App/containerApps", "Microsoft.App/jobs"]) assert.ok(types.has(type), type);
  // id-retention deploys only when caseRetentionSchedule is set; it too lives only in the data scope.
  assert.deepEqual(createdIdentities(data), ["id-bootstrap", "id-migration", "id-retention", "id-runtime"]);

  // The health probe carries the runtime identity (to read SQL health) and the journey identity (to pull its image);
  // the job lives here so the release role can neither change nor start it. The opt-in retention job carries only
  // the retention identity.
  assert.deepEqual([...workloadIdentities(data)].sort(), ["[parameters('journeyIdentityId')]", "[parameters('retentionIdentityId')]", "[parameters('runtimeIdentityId')]", "[variables('configurations')[copyIndex()].identity]"]);
  // The data template can only be deployed to its own -data group, never the release group.
  assert.match(JSON.stringify(data), /-data/);
  const bootstrap = await readFile(resolve(root, "src", "storage", "bootstrap.ts"), "utf8");
  assert.deepEqual([...bootstrap.matchAll(/CREATE USER (\w+)/g)].map((match) => match[1]), ["procurement_runtime", "procurement_migration", "procurement_retention_job"]);
  // The opt-in retention user's client ID reaches only the data scope's bootstrap job, never a release-scope workload.
  assert.match(bootstrap, /retentionClient && \[runtimeClient, migrationClient\]/);
  assert.doesNotMatch(JSON.stringify(release), /RETENTION_CLIENT_ID/);
});

test("the release identity can delegate only roles that carry no SQL-reaching operation", async () => {
  const readme = await readFile(resolve(root, "README.md"), "utf8");
  const variables = { secretsUser, metricsPublisher, acrPull };
  const limits = [...readme.matchAll(/Limit-Roles ("[^"]*"|\$\w+)\)/g)].map((match) =>
    match[1].replace(/"/g, "").split(",").map((name) => variables[name.trim().replace(/^\$/, "")]));
  assert.ok(limits.length >= 3, "the bootstrap constrains every RBAC Administrator grant");
  for (const roles of limits) {
    for (const id of roles) {
      assert.ok(delegableRoles[id], `unconstrained or unknown delegable role ${id}`);
      for (const operation of alwaysSqlReaching) assert.ok(!grants(delegableRoles[id].actions, operation), `${id} grants ${operation}`);
      assert.ok(!delegableRoles[id].dataActions.some((action) => /^Microsoft\.Sql\//i.test(action)));
    }
  }
  // The documented allowlist extension for cost alerts is equally free of SQL-reaching operations.
  assert.match(readme, new RegExp(`Cost Management Reader\\s*\\(\`${costReader}\``));
  for (const operation of alwaysSqlReaching) assert.ok(!grants(delegableRoles[costReader].actions, operation), `${costReader} grants ${operation}`);
  assert.doesNotMatch(readme, /--role \$rbacAdmin(?![^\n]*--condition)/, "no unconditioned RBAC Administrator grant");
  // The only vault secret is the synthetic harness key; no SQL credential exists, as SQL is Entra-only.
  const region = await readFile(infrastructure("modules/region.bicep"), "utf8");
  assert.deepEqual([...region.matchAll(/secrets: \[\{ name: (\w+)/g)].map((match) => match[1]), ["accessKeySecret", "accessKeySecret", "accessKeySecret"]);
});

test("only the data custodian is granted in the data scope, and its release-scope link role cannot change release resources", async () => {
  const readme = await readFile(resolve(root, "README.md"), "utf8");
  const dataGrants = readme.split("\n").filter((line) => /az role assignment create/.test(line) && /--scope \$data(Scope)?\b|-synthetic-data/.test(line));
  assert.ok(dataGrants.length > 0, "the bootstrap grants the custodian at the data scope");
  for (const line of dataGrants) assert.match(line, /--assignee-object-id \$custodian /);
  const link = await json("data-custodian-link-role.json");
  const writes = link.Actions.filter((action) => !/\/read$|^Microsoft\.Resources\/deployments\/\*$/.test(action));
  assert.deepEqual(writes.sort(), [
    "Microsoft.App/jobs/start/action",
    "Microsoft.App/managedEnvironments/join/action",
    "Microsoft.ManagedIdentity/userAssignedIdentities/assign/action",
    "Microsoft.Network/virtualNetworks/join/action",
    "Microsoft.Network/virtualNetworks/subnets/join/action",
    "Microsoft.Network/virtualNetworks/subnets/joinViaServiceEndpoint/action",
  ]);
});
