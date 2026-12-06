import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import {
  appendFileSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync,
  readdirSync, rmdirSync, unlinkSync, writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const templates = new Set(["shared-registry", "evidence-registry", "foundry"]);
const resourceTypes = new Set([
  "Microsoft.ContainerRegistry/registries",
  "Microsoft.CognitiveServices/accounts",
  "Microsoft.CognitiveServices/accounts/projects",
  "Microsoft.CognitiveServices/accounts/deployments",
]);
const safeValues = new Set([
  "location", "sku.name", "sku.capacity", "properties.adminUserEnabled",
  "properties.anonymousPullEnabled", "properties.publicNetworkAccess",
  "properties.roleAssignmentMode", "properties.networkRuleSet.defaultAction",
  "properties.model.name", "properties.model.version",
  "properties.versionUpgradeOption", "properties.raiPolicyName",
  "kind", "identity.type", "properties.disableLocalAuth",
  "properties.allowProjectManagement", "properties.customSubDomainName",
  "properties.networkAcls.defaultAction", "properties.encryption.status",
  "properties.policies.azureADAuthenticationAsArmPolicy.status",
  "tags.data-classification", "tags.not-production",
  "properties.dataEndpointEnabled", "properties.policies.exportPolicy.status", "properties.model.format",
]);

const fail = (message) => { throw new Error(message); };
const isObject = (value) => value !== null && typeof value === "object" && !Array.isArray(value);
const validName = (value) => typeof value === "string" && /^[A-Za-z0-9][A-Za-z0-9_.-]*$/.test(value);
const emptyArray = (value) => Array.isArray(value) && value.length === 0;
const canonical = (value) => {
  if (Array.isArray(value)) return value.map(canonical);
  if (isObject(value)) return Object.fromEntries(Object.keys(value).sort().map((key) => [key, canonical(value[key])]));
  return value;
};
const json = (value) => JSON.stringify(canonical(value));
const digest = (value) => createHash("sha256").update(value).digest("hex");

export function validateManifest(manifest) {
  if (!isObject(manifest) || manifest.version !== 1 || !Array.isArray(manifest.targets) || !manifest.targets.length) {
    fail("Invalid shared-resource manifest");
  }
  if (!isObject(manifest.foundry) || !validName(manifest.foundry.resourceGroup) || !validName(manifest.foundry.accountName)) {
    fail("Invalid Foundry inventory target");
  }
  const bootstrap = manifest.bootstrap !== undefined;
  if (bootstrap && (!isObject(manifest.bootstrap) || Object.keys(manifest.bootstrap).join() !== "subscription" ||
      checkedSubscription(manifest.bootstrap.subscription) !== manifest.bootstrap.subscription ||
      (manifest.retirements ?? []).length)) {
    fail("Bootstrap requires one explicit subscription and no retirements");
  }
  const names = new Set();
  const managedDeployments = new Set();
  const existence = new Map();
  for (const target of manifest.targets) {
    if (!isObject(target) || !validName(target.name) || names.has(target.name) ||
        !validName(target.resourceGroup) || !templates.has(target.template) ||
        !isObject(target.parameters) || !Array.isArray(target.expected) || !target.expected.length) {
      fail("Invalid or duplicate shared-resource target");
    }
    names.add(target.name);
    if (bootstrap && !/^rg-procurement-(shared|evidence|foundry)-[a-z0-9]{4}$/.test(target.resourceGroup)) {
      fail(`${target.name}: bootstrap requires a fresh four-character resource-group name`);
    }
    if (bootstrap) {
      const parameters = target.parameters;
      if (["location", "costCenter", "owner"].some((key) =>
        Object.hasOwn(parameters, key) && !nonemptyString(parameters[key])) ||
        (target.template === "foundry" &&
          ((Object.hasOwn(parameters, "location") && parameters.location !== "swedencentral") ||
           (Object.hasOwn(parameters, "publicNetworkAccess") && !["Enabled", "Disabled"].includes(parameters.publicNetworkAccess)))) ||
        (target.template === "evidence-registry" && Object.hasOwn(parameters, "sku") &&
          !["Basic", "Standard", "Premium"].includes(parameters.sku))) {
        fail(`${target.name}: invalid bootstrap template parameters`);
      }
    }
    if (target.template === "shared-registry" && !emptyArray(target.parameters.pullDelegatePrincipalIds)) {
      fail(`${target.name}: registry role grants must remain an owner action`);
    }
    if (target.template === "evidence-registry" && !emptyArray(target.parameters.environments)) {
      fail(`${target.name}: evidence role grants must remain an owner action`);
    }
    if (target.template === "foundry") {
      if (!emptyArray(target.parameters.inferencePrincipals)) fail(`${target.name}: Foundry grants must remain an owner action`);
      if (target.resourceGroup !== manifest.foundry.resourceGroup ||
          target.parameters.accountName !== manifest.foundry.accountName ||
          !validName(target.parameters.projectName) ||
          !validName(target.parameters.deploymentName) ||
          !validName(target.parameters.modelName) || !validName(target.parameters.modelVersion) ||
          !Number.isInteger(target.parameters.capacity) || target.parameters.capacity < 1 ||
          target.parameters.deploymentSku !== "DataZoneStandard") {
        fail(`${target.name}: invalid Foundry deployment parameters`);
      }
    }
    if (target.template.endsWith("registry")) {
      if (target.expected.length !== 1 ||
          target.expected[0].type !== "Microsoft.ContainerRegistry/registries" ||
          target.parameters.registryName !== target.expected[0].name) {
        fail(`${target.name}: the registry name must be pinned in parameters`);
      }
    } else if (target.expected.length !== 3) {
      fail(`${target.name}: exactly three Foundry resources must be expected`);
    }
    const seen = new Set();
    for (const item of target.expected) {
      if (!isObject(item) || !resourceTypes.has(item.type) || typeof item.mustExist !== "boolean" ||
          typeof item.name !== "string" || !item.name.split("/").every(validName) ||
          item.type.split("/").length !== item.name.split("/").length + 1) {
        fail(`${target.name}: invalid expected resource`);
      }
      const key = `${item.type}/${item.name}`.toLowerCase();
      if (seen.has(key)) fail(`${target.name}: duplicate expected resource`);
      seen.add(key);
      const scope = `${target.resourceGroup}/${key}`.toLowerCase();
      if (existence.has(scope) && existence.get(scope) !== item.mustExist) {
        fail(`${target.name}: inconsistent resource existence policy`);
      }
      existence.set(scope, item.mustExist);
      if (bootstrap && (item.mustExist || !freshResourceName(item))) {
        fail(`${target.name}: bootstrap requires absent resources with fresh four-character names`);
      }
      if (!bootstrap && !item.mustExist && item.type !== "Microsoft.CognitiveServices/accounts/deployments") {
        fail(`${target.name}: new shared accounts and registries require a separate migration`);
      }
    }
    if (target.template === "foundry") {
      const account = manifest.foundry.accountName;
      const deployment = target.parameters.deploymentName;
      for (const key of [
        `Microsoft.CognitiveServices/accounts/${account}`,
        `Microsoft.CognitiveServices/accounts/projects/${account}/${target.parameters.projectName}`,
        `Microsoft.CognitiveServices/accounts/deployments/${account}/${deployment}`,
      ]) {
        if (!seen.has(key.toLowerCase())) fail(`${target.name}: missing expected Foundry resource ${key}`);
      }
      if (managedDeployments.has(deployment.toLowerCase())) fail(`Duplicate Foundry deployment ${deployment}`);
      managedDeployments.add(deployment.toLowerCase());
    }
  }
  if (!managedDeployments.size) fail("The Foundry inventory has no managed deployments");
  validateRetirements(manifest);
  return manifest;
}

function freshResourceName(item) {
  if (item.type === "Microsoft.ContainerRegistry/registries") {
    return /^(crprocurementsyn|crprocevid)[a-z0-9]{4}$/.test(item.name);
  }
  const [account, child] = item.name.split("/");
  return /^aif-procurement-syn-[a-z0-9]{4}$/.test(account) &&
    (!child || (/^[a-zA-Z0-9][a-zA-Z0-9_.-]*-[a-z0-9]{4}$/.test(child) && child.length <= 64));
}

const retirementKeys = ["accountName", "deploymentName", "modelName", "modelVersion", "name", "resourceGroup", "sku"];

function validateRetirements(manifest) {
  if (manifest.retirements === undefined) return;
  if (!Array.isArray(manifest.retirements)) fail("Invalid model retirements");
  const names = new Set();
  const deployments = new Set();
  for (const retirement of manifest.retirements) {
    if (!isObject(retirement) || Object.keys(retirement).sort().join() !== retirementKeys.join() ||
        !retirementKeys.every((key) => validName(retirement[key]))) {
      fail("Invalid model retirement");
    }
    const deployment = `${retirement.resourceGroup}/${retirement.accountName}/${retirement.deploymentName}`.toLowerCase();
    if (names.has(retirement.name.toLowerCase()) || deployments.has(deployment)) fail("Duplicate model retirement");
    names.add(retirement.name.toLowerCase());
    deployments.add(deployment);
    // Retirement exists to remove non-EU model use; EU data-zone and managed deployments are never deleted here.
    if (retirement.sku === "DataZoneStandard") fail(`${retirement.name}: only non-EU data-zone deployments may be retired`);
    if (retirement.accountName.toLowerCase() === manifest.foundry.accountName.toLowerCase()) {
      fail(`${retirement.name}: managed Foundry account deployments cannot be retired`);
    }
  }
}

function assertInlineTemplates(node) {
  if (Array.isArray(node)) return node.forEach(assertInlineTemplates);
  if (!isObject(node)) return;
  if (typeof node.type === "string" && node.type.toLowerCase() === "microsoft.resources/deploymentscripts") {
    fail("Deployment scripts are not permitted in shared-resource templates");
  }
  if (node.templateLink !== undefined && node.templateLink !== null) fail("Linked templates are not permitted");
  Object.values(node).forEach(assertInlineTemplates);
}

function runAz(args) {
  const windows = process.platform === "win32";
  const executable = windows ? "powershell.exe" : "az";
  const command = windows ? [
    "-NoProfile", "-NonInteractive", "-Command",
    "$OutputEncoding = [Console]::OutputEncoding = [Text.UTF8Encoding]::new(); " +
      "[object[]]$azArguments = ConvertFrom-Json ([Console]::In.ReadToEnd()); & az @azArguments; exit $LASTEXITCODE",
  ] : args;
  try {
    return execFileSync(executable, command, {
      encoding: "utf8", maxBuffer: 64 * 1024 * 1024,
      input: windows ? JSON.stringify(args) : undefined,
      stdio: [windows ? "pipe" : "ignore", "pipe", "pipe"],
    });
  } catch (error) {
    const detail = String(error.stderr || error.message).trim();
    fail(`Azure CLI failed: ${detail}`);
  }
}

function parseJson(text, context) {
  try { return JSON.parse(text); } catch { fail(`${context} did not return valid JSON`); }
}

export function buildBundle(source, output, runner = runAz, manifestName = "shared-resources.json") {
  const root = resolve(source);
  const directory = resolve(output);
  if (existsSync(directory) && readdirSync(directory).length) fail("Bundle output directory must be empty");
  if (!/^[a-z0-9][a-z0-9-]*\.json$/.test(manifestName)) fail("Manifest must be a JSON filename in infrastructure");
  const manifest = validateManifest(parseJson(readFileSync(join(root, "infrastructure", manifestName), "utf8"), "Manifest"));
  mkdirSync(join(directory, "templates"), { recursive: true });
  writeFileSync(join(directory, "manifest.json"), `${JSON.stringify(manifest, null, 2)}\n`);
  copyFileSync(fileURLToPath(import.meta.url), join(directory, "shared-resources.mjs"));
  for (const template of new Set(manifest.targets.map((target) => target.template))) {
    const built = parseJson(runner(["bicep", "build", "--file", join(root, "infrastructure", `${template}.bicep`), "--stdout"]), template);
    assertInlineTemplates(built);
    writeFileSync(join(directory, "templates", `${template}.json`), `${JSON.stringify(built)}\n`);
  }
  return directory;
}

function loadBundle(directory) {
  const root = resolve(directory);
  const manifestText = readFileSync(join(root, "manifest.json"), "utf8");
  const manifest = validateManifest(parseJson(manifestText, "Bundle manifest"));
  const files = [["manifest.json", manifestText], ["shared-resources.mjs", readFileSync(join(root, "shared-resources.mjs"))]];
  for (const template of [...new Set(manifest.targets.map((target) => target.template))].sort()) {
    const text = readFileSync(join(root, "templates", `${template}.json`), "utf8");
    assertInlineTemplates(parseJson(text, template));
    files.push([`templates/${template}.json`, text]);
  }
  const hash = createHash("sha256");
  for (const [name, content] of files) {
    const bytes = Buffer.from(content);
    hash.update(`${name}\0${bytes.length}\0`);
    hash.update(bytes);
  }
  return { root, manifest, inputDigest: hash.digest("hex") };
}

function resourceId(subscription, group, item) {
  const [provider, ...types] = item.type.split("/");
  const names = item.name.split("/");
  const segments = types.flatMap((type, index) => [type, names[index]]).join("/");
  return `/subscriptions/${subscription}/resourceGroups/${group}/providers/${provider}/${segments}`.toLowerCase();
}

function checkedSubscription(subscription) {
  if (typeof subscription !== "string" || !/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(subscription)) {
    fail("An explicit Azure subscription UUID is required");
  }
  return subscription.toLowerCase();
}

function withParameterFile(parameters, callback) {
  const directory = mkdtempSync(join(tmpdir(), "procurement-shared-"));
  const file = join(directory, "parameters.json");
  try {
    writeFileSync(file, JSON.stringify({
      $schema: "https://schema.management.azure.com/schemas/2019-04-01/deploymentParameters.json#",
      contentVersion: "1.0.0.0",
      parameters: Object.fromEntries(Object.entries(parameters).map(([name, value]) => [name, { value }])),
    }));
    return callback(file);
  } finally {
    if (existsSync(file)) unlinkSync(file);
    rmdirSync(directory);
  }
}

function summarizeDelta(delta) {
  if (!isObject(delta) || typeof delta.path !== "string" ||
      typeof delta.propertyChangeType !== "string") fail("Azure returned an incomplete property difference");
  const result = {
    path: delta.path,
    change: delta.propertyChangeType,
    beforeSha256: digest(json(delta.before ?? null)),
    afterSha256: digest(json(delta.after ?? null)),
  };
  if (safeValues.has(delta.path)) {
    for (const [key, value] of [["before", delta.before], ["after", delta.after]]) {
      if (value === null || typeof value === "number" || typeof value === "boolean" ||
          (typeof value === "string" && !value.startsWith("["))) result[key] = value;
    }
  }
  return result;
}

function assertResolved(value) {
  if (typeof value === "string" && value.trim().startsWith("[")) fail("Bootstrap Create contains an unresolved ARM expression");
  if (Array.isArray(value)) value.forEach(assertResolved);
  else if (isObject(value)) Object.values(value).forEach(assertResolved);
}

const valueAt = (object, path) => path.split(".").reduce((value, key) => isObject(value) ? value[key] : undefined, object);
const nonemptyString = (value) => typeof value === "string" && value.trim().length > 0;
function expectedCreateValues(item, target) {
  const parameters = target.parameters;
  const common = {
    "tags.data-classification": "synthetic-only", "tags.not-production": "true",
    "tags.cost-center": parameters.costCenter ?? "procurement-synthetic",
    "tags.owner": parameters.owner ?? "JoranBergfeld",
  };
  const location = parameters.location ?? "swedencentral";
  const values = {
    "Microsoft.ContainerRegistry/registries": {
      location, "sku.name": target.template === "shared-registry" ? "Premium" : parameters.sku ?? "Basic",
      "properties.adminUserEnabled": false, "properties.anonymousPullEnabled": false,
      "properties.publicNetworkAccess": "Enabled", "properties.roleAssignmentMode": "LegacyRegistryPermissions",
      ...(target.template === "shared-registry" ? {
        "properties.networkRuleSet.defaultAction": "Allow", "properties.policies.exportPolicy.status": "enabled",
      } : {
        "properties.dataEndpointEnabled": false, "properties.encryption.status": "disabled",
        "properties.policies.azureADAuthenticationAsArmPolicy.status": "enabled", "tags.purpose": "campaign-evidence",
      }),
    },
    "Microsoft.CognitiveServices/accounts": {
      location, kind: "AIServices", "sku.name": "S0", "identity.type": "SystemAssigned",
      "properties.disableLocalAuth": true, "properties.allowProjectManagement": true,
      "properties.publicNetworkAccess": parameters.publicNetworkAccess ?? "Enabled",
      "properties.networkAcls.defaultAction": "Allow", "properties.customSubDomainName": parameters.accountName,
    },
    "Microsoft.CognitiveServices/accounts/projects": {
      location, "identity.type": "SystemAssigned", "properties.displayName": "Procurement agents (synthetic)",
      "properties.description": "Inference for government procurement agents. Synthetic data only.",
    },
    "Microsoft.CognitiveServices/accounts/deployments": {
      "sku.name": parameters.deploymentSku, "sku.capacity": parameters.capacity,
      "properties.model.format": "OpenAI", "properties.model.name": parameters.modelName,
      "properties.model.version": parameters.modelVersion, "properties.versionUpgradeOption": "NoAutoUpgrade",
      "properties.raiPolicyName": "Microsoft.DefaultV2",
    },
  };
  return { ...common, ...values[item.type] };
}

function createSettings(after, item, target) {
  const expected = expectedCreateValues(item, target);
  if (!nonemptyString(after.name) || after.name.toLowerCase() !== item.name.toLowerCase() ||
      !nonemptyString(after.type) || after.type.toLowerCase() !== item.type.toLowerCase() ||
      Object.entries(expected).some(([path, value]) => typeof valueAt(after, path) !== typeof value)) {
    fail(`${target.name}: incomplete Create configuration for ${item.type}/${item.name}`);
  }
  for (const [path, value] of Object.entries(expected)) {
    if (valueAt(after, path) !== value) fail(`${target.name}: ${path} contradicts reviewed Create settings`);
  }
  return Object.fromEntries([...safeValues].sort().flatMap((path) => {
    const value = valueAt(after, path);
    return value === null || ["string", "number", "boolean"].includes(typeof value) ? [[path, value]] : [];
  }));
}

export function summarizeWhatIf(response, target, subscription, bootstrap = false) {
  if (!isObject(response) || response.status !== "Succeeded" || !Array.isArray(response.changes) ||
      (response.diagnostics && (Array.isArray(response.diagnostics) ? response.diagnostics.length : true)) ||
      (response.potentialChanges && (Array.isArray(response.potentialChanges) ? response.potentialChanges.length : true))) {
    fail(`${target.name}: Azure what-if did not fully evaluate the deployment`);
  }
  const expected = new Map(target.expected.map((item) => [resourceId(subscription, target.resourceGroup, item), item]));
  const seen = new Set();
  const changes = [];
  for (const change of response.changes) {
    if (!isObject(change) || typeof change.resourceId !== "string" || typeof change.changeType !== "string") {
      fail(`${target.name}: Azure returned an incomplete resource difference`);
    }
    const id = change.resourceId.toLowerCase();
    if (change.changeType === "Ignore" && !expected.has(id)) continue;
    const item = expected.get(id);
    if (!item) fail(`${target.name}: unexpected affected resource ${id}`);
    if (seen.has(id)) fail(`${target.name}: duplicate what-if resource ${id}`);
    seen.add(id);
    if (change.unsupportedReason || !["NoChange", "Modify", "Create"].includes(change.changeType)) {
      fail(`${target.name}: unsafe or unevaluated ${change.changeType} for ${id}`);
    }
    if (change.changeType === "Create" && item.mustExist) fail(`${target.name}: refusing to replace or recreate ${id}`);
    if (bootstrap && (change.changeType !== "Create" || !isObject(change.after))) {
      fail(`${target.name}: bootstrap requires fully evaluated Create details for ${id}`);
    }
    if (bootstrap) assertResolved(change.after);
    if (change.changeType === "Modify" && (!Array.isArray(change.delta) || !change.delta.length)) {
      fail(`${target.name}: property details are missing for ${id}`);
    }
    changes.push({
      resourceId: id,
      changeType: change.changeType,
      delta: (change.delta ?? []).map(summarizeDelta).sort((a, b) => a.path.localeCompare(b.path)),
      ...(bootstrap ? {
        afterSha256: digest(json(change.after)),
        createSettings: createSettings(change.after, item, target),
      } : {}),
    });
  }
  for (const id of expected.keys()) if (!seen.has(id)) fail(`${target.name}: expected resource was not evaluated: ${id}`);
  return changes.sort((a, b) => a.resourceId.localeCompare(b.resourceId));
}

function deploymentArgs(target, bundle, subscription, parameters, operation) {
  return [
    "deployment", "group", operation, "--subscription", subscription, "--resource-group", target.resourceGroup,
    "--name", `shared-${target.name}`, "--template-file", join(bundle.root, "templates", `${target.template}.json`),
    "--parameters", `@${parameters}`, "--mode", "Incremental", "--no-prompt", "--only-show-errors",
  ];
}

function listDeployments(runner, subscription, resourceGroup, accountName, context) {
  const live = parseJson(runner([
    "cognitiveservices", "account", "deployment", "list", "--subscription", subscription,
    "--resource-group", resourceGroup, "--name", accountName, "--output", "json", "--only-show-errors",
  ]), context);
  if (!Array.isArray(live) || live.some((item) => !isObject(item) || !validName(item.name))) {
    fail(`${context} is incomplete`);
  }
  const names = live.map((item) => item.name.toLowerCase());
  if (new Set(names).size !== names.length) fail(`${context} contains duplicate names`);
  return live;
}

function inspectRetirements(manifest, subscription, runner) {
  return (manifest.retirements ?? []).map((retirement) => {
    const live = listDeployments(runner, subscription, retirement.resourceGroup, retirement.accountName,
      `${retirement.name} inventory`);
    const deployment = live.find((item) => item.name.toLowerCase() === retirement.deploymentName.toLowerCase());
    if (!deployment) return { name: retirement.name, state: "absent" };
    const observed = {
      name: retirement.name,
      state: "present",
      sku: deployment.sku?.name,
      capacity: deployment.sku?.capacity,
      modelName: deployment.properties?.model?.name,
      modelVersion: deployment.properties?.model?.version,
      provisioningState: deployment.properties?.provisioningState,
    };
    if (observed.sku !== retirement.sku || observed.modelName !== retirement.modelName ||
        observed.modelVersion !== retirement.modelVersion || !Number.isInteger(observed.capacity) ||
        observed.provisioningState !== "Succeeded") {
      fail(`${retirement.name}: the live deployment differs from the reviewed retirement`);
    }
    return observed;
  });
}

export function planBundle(directory, subscriptionId, runner = runAz) {
  const subscription = checkedSubscription(subscriptionId);
  const bundle = loadBundle(directory);
  const bootstrap = bundle.manifest.bootstrap !== undefined;
  if (bootstrap) {
    if (bundle.manifest.bootstrap.subscription !== subscription) fail("Bootstrap subscription differs from the reviewed manifest");
    for (const group of new Set(bundle.manifest.targets.map((target) => target.resourceGroup))) {
      const live = parseJson(runner([
        "resource", "list", "--subscription", subscription, "--resource-group", group,
        "--output", "json", "--only-show-errors",
      ]), `${group} resource inventory`);
      if (!Array.isArray(live) || live.some((item) => !isObject(item) || typeof item.id !== "string")) {
        fail(`${group}: incomplete bootstrap resource inventory`);
      }
      const expected = new Set(bundle.manifest.targets.filter((target) => target.resourceGroup === group)
        .flatMap((target) => target.expected.map((item) => resourceId(subscription, group, item))));
      if (live.some((item) => expected.has(item.id.toLowerCase()))) {
        fail(`${group}: bootstrap resource already exists; review an adoption manifest instead`);
      }
    }
  }
  const targets = bundle.manifest.targets.map((target) => withParameterFile(target.parameters, (file) => {
    const args = deploymentArgs(target, bundle, subscription, file, "what-if");
    args.push("--validation-level", "ProviderNoRbac", "--no-pretty-print", "--output", "json");
    const response = parseJson(runner(args), `${target.name} what-if`);
    return { name: target.name, resourceGroup: target.resourceGroup, changes: summarizeWhatIf(response, target, subscription, bootstrap) };
  }));
  if (bootstrap) {
    const predictions = new Map();
    for (const target of targets) {
      for (const change of target.changes) {
        if (predictions.has(change.resourceId) && predictions.get(change.resourceId) !== change.afterSha256) {
          fail(`${target.name}: incompatible repeated resource predictions for ${change.resourceId}`);
        }
        predictions.set(change.resourceId, change.afterSha256);
      }
    }
  }
  const foundry = bundle.manifest.foundry;
  // The account's absence was explicitly inventoried above; listing its children would return 404.
  const live = bootstrap ? [] : listDeployments(runner, subscription, foundry.resourceGroup, foundry.accountName, "Foundry inventory");
  const expected = new Set(bundle.manifest.targets.filter((target) => target.template === "foundry")
    .map((target) => target.parameters.deploymentName.toLowerCase()));
  const actual = live.map((item) => item.name.toLowerCase());
  const unmanaged = actual.filter((name) => !expected.has(name)).sort();
  const missing = [...expected].filter((name) => !actual.includes(name)).sort();
  for (const target of bundle.manifest.targets.filter((item) => item.template === "foundry")) {
    const deployment = target.parameters.deploymentName.toLowerCase();
    const id = resourceId(subscription, target.resourceGroup, {
      type: "Microsoft.CognitiveServices/accounts/deployments",
      name: `${foundry.accountName}/${target.parameters.deploymentName}`,
    });
    const prediction = targets.find((item) => item.name === target.name).changes.find((item) => item.resourceId === id);
    if (!prediction || (actual.includes(deployment) && prediction.changeType === "Create") ||
        (!actual.includes(deployment) && prediction.changeType !== "Create")) {
      fail(`${target.name}: Foundry deployment inventory disagrees with what-if for ${deployment}`);
    }
  }
  return {
    version: 1, subscription, inputDigest: bundle.inputDigest, targets,
    foundryInventory: { unmanaged, missing },
    retirements: inspectRetirements(bundle.manifest, subscription, runner),
  };
}

export function hasDifferences(plan) {
  return plan.foundryInventory.unmanaged.length > 0 || plan.foundryInventory.missing.length > 0 ||
    plan.retirements.some((item) => item.state !== "absent") ||
    plan.targets.some((target) => target.changes.some((change) => change.changeType !== "NoChange"));
}

const pendingRetirements = (plan) => plan.retirements.filter((item) => item.state !== "absent");

export function retireDeployments(directory, subscriptionId, approved, runner = runAz) {
  const subscription = checkedSubscription(subscriptionId);
  const bundle = loadBundle(directory);
  if (!isObject(approved) || approved.subscription !== subscription || approved.inputDigest !== bundle.inputDigest ||
      !Array.isArray(approved.retirements)) {
    fail("The approved plan does not match this bundle and subscription");
  }
  // Only the retirement inventory is rechecked so the deletion identity needs no deployment or what-if rights.
  const current = inspectRetirements(bundle.manifest, subscription, runner);
  if (json(current) !== json(approved.retirements)) fail("The live retirement inventory differs from the approved plan");
  const pending = pendingRetirements({ retirements: current });
  if (!pending.length) fail("The approved plan has no model deployment to retire");
  for (const item of pending) {
    const retirement = bundle.manifest.retirements.find((candidate) => candidate.name === item.name);
    runner([
      "cognitiveservices", "account", "deployment", "delete", "--subscription", subscription,
      "--resource-group", retirement.resourceGroup, "--name", retirement.accountName,
      "--deployment-name", retirement.deploymentName, "--only-show-errors",
    ]);
  }
  const after = inspectRetirements(bundle.manifest, subscription, runner);
  if (pendingRetirements({ retirements: after }).length) fail("A retired model deployment is still present");
  return after;
}

export function applyBundle(directory, subscriptionId, approved, runner = runAz) {
  const current = planBundle(directory, subscriptionId, runner);
  if (pendingRetirements(current).length) {
    fail("Retire the reviewed non-EU model deployments before creating or updating shared resources");
  }
  const retired = isObject(approved) && Array.isArray(approved.retirements)
    ? { ...approved, retirements: approved.retirements.map((item) => ({ name: item.name, state: "absent" })) }
    : approved;
  if (json(current) !== json(retired)) fail("The current what-if differs from the approved plan; review a new plan");
  if (current.foundryInventory.unmanaged.length) fail("Unmanaged Foundry deployments require owner review");
  const bundle = loadBundle(directory);
  for (const target of bundle.manifest.targets) {
    withParameterFile(target.parameters, (file) => {
      const args = deploymentArgs(target, bundle, current.subscription, file, "create");
      args.push("--query", "properties.provisioningState", "--output", "tsv");
      const state = runner(args).trim();
      if (state !== "Succeeded") fail(`${target.name}: Azure deployment did not report Succeeded`);
    });
  }
  return current;
}

function markdown(plan) {
  const lines = [
    "## Shared-resource what-if",
    "",
    `Subscription: \`${plan.subscription}\``,
    `Bundle SHA-256: \`${plan.inputDigest}\``,
    "",
    "Predictions include provider-reported defaults and may not be actual changes. Review them before approval.",
    "",
  ];
  for (const target of plan.targets) {
    lines.push(`### ${target.name}`, "");
    for (const change of target.changes.filter((item) => item.changeType !== "NoChange")) {
      const paths = change.delta.map((item) => item.path.replace(/[`\r\n]/g, "")).join(", ");
      lines.push(`- **${change.changeType}** \`${change.resourceId.replace(/[`\r\n]/g, "")}\`${paths ? `: ${paths}` : ""}`);
      for (const [path, value] of Object.entries(change.createSettings ?? {})) {
        lines.push(`  - \`${path}\`: \`${JSON.stringify(value).replace(/[`\r\n]/g, "")}\``);
      }
    }
    if (target.changes.every((item) => item.changeType === "NoChange")) lines.push("- No predicted changes.");
    lines.push("");
  }
  if (plan.foundryInventory.unmanaged.length || plan.foundryInventory.missing.length) {
    lines.push(`Unmanaged model deployments: ${plan.foundryInventory.unmanaged.join(", ") || "none"}.`,
      `Missing model deployments: ${plan.foundryInventory.missing.join(", ") || "none"}.`, "");
  }
  if (plan.retirements.length) {
    lines.push("### Model deployments to delete before deployment", "");
    for (const item of plan.retirements) {
      lines.push(item.state === "absent" ? `- \`${item.name}\`: already absent.`
        : `- **Delete** \`${item.name}\`: ${item.sku} ${item.modelName} ${item.modelVersion}, capacity ${item.capacity}.`);
    }
    lines.push("");
  }
  lines.push("Only non-sensitive values are shown in the JSON report; run the documented what-if locally for full details.", "");
  return lines.join("\n");
}

function options(args, allowed) {
  const result = {};
  for (let index = 0; index < args.length; index += 1) {
    const key = args[index];
    if (!key.startsWith("--") || !allowed.includes(key) || Object.hasOwn(result, key)) fail(`Unexpected option ${key}`);
    if (key === "--drift") result[key] = true;
    else {
      const value = args[++index];
      if (!value || value.startsWith("--")) fail(`Missing value for ${key}`);
      result[key] = value;
    }
  }
  return result;
}

function required(value, name) {
  if (!value) fail(`Missing ${name}`);
  return value;
}

export function main(args) {
  const [command, ...rest] = args;
  if (command === "bundle") {
    const parsed = options(rest, ["--source", "--output", "--manifest"]);
    buildBundle(required(parsed["--source"], "--source"), required(parsed["--output"], "--output"),
      runAz, parsed["--manifest"]);
    console.log("Compiled shared-resource bundle.");
  } else if (command === "plan") {
    const parsed = options(rest, ["--bundle", "--subscription", "--output", "--drift"]);
    const plan = planBundle(required(parsed["--bundle"], "--bundle"), required(parsed["--subscription"], "--subscription"));
    const output = resolve(required(parsed["--output"], "--output"));
    mkdirSync(dirname(output), { recursive: true });
    writeFileSync(output, `${JSON.stringify(plan, null, 2)}\n`);
    const summary = markdown(plan);
    console.log(summary);
    if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, summary);
    if (parsed["--drift"] && hasDifferences(plan)) process.exitCode = 1;
  } else if (command === "apply") {
    const parsed = options(rest, ["--bundle", "--subscription", "--approved-plan"]);
    const approved = parseJson(readFileSync(required(parsed["--approved-plan"], "--approved-plan"), "utf8"), "Approved plan");
    applyBundle(required(parsed["--bundle"], "--bundle"), required(parsed["--subscription"], "--subscription"), approved);
    console.log("Shared-resource deployments succeeded.");
  } else if (command === "retire") {
    const parsed = options(rest, ["--bundle", "--subscription", "--approved-plan"]);
    const approved = parseJson(readFileSync(required(parsed["--approved-plan"], "--approved-plan"), "utf8"), "Approved plan");
    retireDeployments(required(parsed["--bundle"], "--bundle"), required(parsed["--subscription"], "--subscription"), approved);
    console.log("Reviewed model deployments were retired.");
  } else {
    fail("Expected bundle, plan, retire, or apply");
  }
}

if (process.argv[1] && resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url))) {
  try { main(process.argv.slice(2)); } catch (error) { console.error(`Shared resources: ${error.message}`); process.exitCode = 1; }
}
