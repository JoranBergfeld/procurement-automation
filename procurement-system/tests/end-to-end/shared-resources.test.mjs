import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  applyBundle, buildBundle, hasDifferences, planBundle, retireDeployments, summarizeWhatIf, validateManifest,
} from "../../scripts/shared-resources.mjs";

const subscription = "00000000-0000-0000-0000-000000000000";
const manifest = JSON.parse(readFileSync(new URL("../../infrastructure/shared-resources.json", import.meta.url), "utf8"));
const clone = (value) => structuredClone(value);

function id(target, item) {
  const [provider, ...types] = item.type.split("/");
  const names = item.name.split("/");
  return `/subscriptions/${subscription}/resourceGroups/${target.resourceGroup}/providers/${provider}/` +
    types.flatMap((type, index) => [type, names[index]]).join("/");
}

function fixture(t, input = manifest) {
  const directory = mkdtempSync(join(tmpdir(), "shared-resource-test-"));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const source = join(directory, "source");
  const bundle = join(directory, "bundle");
  mkdirSync(join(source, "infrastructure"), { recursive: true });
  writeFileSync(join(source, "infrastructure", "shared-resources.json"), JSON.stringify(input));
  buildBundle(source, bundle, (args) => {
    assert.deepEqual(args.slice(0, 3), ["bicep", "build", "--file"]);
    return JSON.stringify({ resources: {} });
  });
  return { directory, bundle };
}

const legacyDeployment = {
  name: "gpt-41-mini",
  sku: { name: "GlobalStandard", capacity: 30 },
  properties: { model: { name: "gpt-4.1-mini", version: "2025-04-14" }, provisioningState: "Succeeded" },
};

function azure({ mutate = () => {}, unmanaged = [], missing = [], failedCreate, legacy = [] } = {}) {
  const calls = [];
  const legacyAccount = manifest.retirements[0].accountName;
  let legacyDeployments = clone(legacy);
  const runner = (args) => {
    calls.push([...args]);
    if (args[0] === "cognitiveservices" && args[args.indexOf("--name") + 1] === legacyAccount) {
      if (args[3] === "delete") {
        const name = args[args.indexOf("--deployment-name") + 1];
        legacyDeployments = legacyDeployments.filter((item) => item.name !== name);
        return "";
      }
      return JSON.stringify(legacyDeployments);
    }
    if (args[0] === "cognitiveservices") {
      return JSON.stringify([
        ...manifest.targets.filter((target) => target.template === "foundry")
          .map((target) => ({ name: target.parameters.deploymentName }))
          .filter((item) => !missing.includes(item.name)),
        ...unmanaged.map((name) => ({ name })),
      ]);
    }
    const operation = args[2];
    const name = args[args.indexOf("--name") + 1].replace(/^shared-/, "");
    const target = manifest.targets.find((item) => item.name === name);
    assert.ok(target, name);
    assert.equal(args[args.indexOf("--mode") + 1], "Incremental");
    const parameterPath = args[args.indexOf("--parameters") + 1].slice(1);
    const parameters = JSON.parse(readFileSync(parameterPath, "utf8")).parameters;
    assert.deepEqual(parameters, Object.fromEntries(Object.entries(target.parameters).map(([key, value]) => [key, { value }])));
    if (operation === "create") return failedCreate === name ? "Failed" : "Succeeded";
    assert.equal(operation, "what-if");
    assert.equal(args[args.indexOf("--validation-level") + 1], "ProviderNoRbac");
    const response = {
      status: "Succeeded",
      diagnostics: null,
      changes: [
        ...target.expected.map((item) => ({ resourceId: id(target, item), changeType: "NoChange", delta: null })),
        { resourceId: `/subscriptions/${subscription}/resourceGroups/${target.resourceGroup}/providers/Microsoft.Example/widgets/unmanaged`,
          changeType: "Ignore" },
      ],
    };
    mutate(response, target);
    return JSON.stringify(response);
  };
  return { calls, runner };
}

test("the plan covers both registries and each existing Foundry deployment without RBAC writes", (t) => {
  const { bundle } = fixture(t);
  const { calls, runner } = azure({
    mutate(response, target) {
      if (target.name !== "shared-registry") return;
      response.changes[0].changeType = "Modify";
      response.changes[0].delta = [
        { path: "sku.name", propertyChangeType: "Modify", before: "Premium", after: "Standard" },
        { path: "properties.arbitrarySecret", propertyChangeType: "Modify", before: "private-old", after: "private-new" },
      ];
    },
  });
  const plan = planBundle(bundle, subscription, runner);
  assert.deepEqual(plan.targets.map((target) => target.name), manifest.targets.map((target) => target.name));
  assert.equal(hasDifferences(plan), true);
  assert.deepEqual(plan.foundryInventory, { unmanaged: [], missing: [] });
  const changes = plan.targets[0].changes[0].delta;
  assert.equal(changes.find((item) => item.path === "sku.name").after, "Standard");
  assert.doesNotMatch(JSON.stringify(plan), /private-old|private-new/);
  assert.equal(calls.filter((args) => args[2] === "what-if").length, manifest.targets.length);
  assert.ok(calls.every((args) => !args.includes("create") && !args.includes("role")));
});

test("what-if refuses missing, unexpected, destructive and unevaluated resources", () => {
  const target = manifest.targets[0];
  const resource = id(target, target.expected[0]);
  const response = () => ({ status: "Succeeded", changes: [{ resourceId: resource, changeType: "NoChange" }] });
  const cases = [
    { status: "Failed", changes: [] },
    { ...response(), diagnostics: [{ message: "incomplete" }] },
    { ...response(), potentialChanges: [{ changeType: "Ignore" }] },
    { status: "Succeeded", changes: [] },
    { status: "Succeeded", changes: [{ resourceId: resource, changeType: "Ignore" }] },
    { status: "Succeeded", changes: [{ resourceId: resource, changeType: "Delete" }] },
    { status: "Succeeded", changes: [{ resourceId: resource, changeType: "Deploy" }] },
    { status: "Succeeded", changes: [{ resourceId: resource, changeType: "Create" }] },
    { status: "Succeeded", changes: [{ resourceId: resource, changeType: "Modify", delta: [] }] },
    { ...response(), changes: [...response().changes, { resourceId: `${resource}-other`, changeType: "Create" }] },
  ];
  for (const candidate of cases) assert.throws(() => summarizeWhatIf(candidate, target, subscription));
});

test("manifest and bundle validation reject role grants, new registry names and external templates", (t) => {
  const grants = clone(manifest);
  grants.targets[1].parameters.environments = ["test"];
  assert.throws(() => validateManifest(grants), /owner action/);
  const newRegistry = clone(manifest);
  newRegistry.targets[0].expected[0].mustExist = false;
  assert.throws(() => validateManifest(newRegistry), /separate migration/);
  const duplicate = clone(manifest);
  duplicate.targets.push(clone(duplicate.targets[0]));
  assert.throws(() => validateManifest(duplicate), /duplicate/);

  const directory = mkdtempSync(join(tmpdir(), "shared-resource-unsafe-"));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  mkdirSync(join(directory, "source", "infrastructure"), { recursive: true });
  writeFileSync(join(directory, "source", "infrastructure", "shared-resources.json"), JSON.stringify(manifest));
  assert.throws(() => buildBundle(join(directory, "source"), join(directory, "bundle"),
    () => JSON.stringify({ resources: [{ properties: { templateLink: { uri: "https://example.invalid/template.json" } } }] })),
  /Linked templates/);
});

test("deployment rechecks the approved bundle and plan before sequential incremental operations", (t) => {
  const { bundle } = fixture(t);
  const { calls, runner } = azure();
  const plan = planBundle(bundle, subscription, runner);
  assert.equal(hasDifferences(plan), false);
  calls.length = 0;
  applyBundle(bundle, subscription, plan, runner);
  const operations = calls.filter((args) => args[0] === "deployment").map((args) => args[2]);
  assert.deepEqual(operations, [...manifest.targets.map(() => "what-if"), ...manifest.targets.map(() => "create")]);
  assert.equal(calls.filter((args) => args[2] === "create").length, manifest.targets.length);
});

test("all shared models are constrained to the EU data-zone SKU", () => {
  for (const target of manifest.targets.filter((item) => item.template === "foundry")) {
    const invalid = clone(manifest);
    invalid.targets.find((item) => item.name === target.name).parameters.deploymentSku = "GlobalStandard";
    assert.throws(() => validateManifest(invalid), /invalid Foundry deployment parameters/);
    delete invalid.targets.find((item) => item.name === target.name).parameters.deploymentSku;
    assert.throws(() => validateManifest(invalid), /invalid Foundry deployment parameters/);
  }
  const foundry = readFileSync(new URL("../../infrastructure/foundry.bicep", import.meta.url), "utf8");
  assert.match(foundry, /@allowed\(\['DataZoneStandard'\]\)\s*param deploymentSku/);
  assert.match(foundry, /@allowed\(\['swedencentral'\]\)\s*param location/);
});

test("a changed plan, changed bundle, or unmanaged model stops deployment before any write", (t) => {
  const { bundle } = fixture(t);
  const initial = azure();
  const plan = planBundle(bundle, subscription, initial.runner);
  const changed = azure({
    mutate(response, target) {
      if (target.name === "evidence-registry") {
        response.changes[0].changeType = "Modify";
        response.changes[0].delta = [{ path: "sku.name", propertyChangeType: "Modify", before: "Basic", after: "Premium" }];
      }
    },
  });
  assert.throws(() => applyBundle(bundle, subscription, plan, changed.runner), /differs from the approved plan/);
  assert.ok(!changed.calls.some((args) => args[2] === "create"));

  const unmanaged = azure({ unmanaged: ["manual-model"] });
  const unmanagedPlan = planBundle(bundle, subscription, unmanaged.runner);
  assert.equal(hasDifferences(unmanagedPlan), true);
  assert.throws(() => applyBundle(bundle, subscription, unmanagedPlan, unmanaged.runner), /Unmanaged Foundry/);
  assert.ok(!unmanaged.calls.some((args) => args[2] === "create"));

  writeFileSync(join(bundle, "templates", "foundry.json"), JSON.stringify({ resources: {}, metadata: { changed: true } }));
  const changedBundle = azure();
  assert.throws(() => applyBundle(bundle, subscription, plan, changedBundle.runner), /differs from the approved plan/);
  assert.ok(!changedBundle.calls.some((args) => args[2] === "create"));
});

test("inconsistent Foundry inventory and what-if results stop before any write", (t) => {
  const { bundle } = fixture(t);
  const { calls, runner } = azure({ missing: ["gpt-4.1-mini"] });
  assert.throws(() => planBundle(bundle, subscription, runner), /inventory disagrees with what-if/);
  assert.ok(!calls.some((args) => args[2] === "create"));
});

test("a reviewed new model is permitted only when inventory and what-if agree it is absent", (t) => {
  const updated = clone(manifest);
  const product = updated.targets.find((target) => target.name === "foundry-product");
  const deployment = product.parameters.deploymentName;
  product.expected.find((item) => item.type === "Microsoft.CognitiveServices/accounts/deployments").mustExist = false;
  const { bundle } = fixture(t, updated);
  const creation = (response, target) => {
    if (target.name === product.name) {
      response.changes.find((item) => item.resourceId.endsWith(`/deployments/${deployment}`)).changeType = "Create";
    }
  };
  const absent = azure({ missing: [deployment], mutate: creation });
  const plan = planBundle(bundle, subscription, absent.runner);
  assert.deepEqual(plan.foundryInventory.missing, [deployment]);
  applyBundle(bundle, subscription, plan, absent.runner);
  assert.equal(absent.calls.filter((args) => args[2] === "create").length, manifest.targets.length);

  const present = azure({ mutate: creation });
  assert.throws(() => planBundle(bundle, subscription, present.runner), /inventory disagrees with what-if/);
  assert.ok(!present.calls.some((args) => args[2] === "create"));
});

test("a failed Azure deployment stops subsequent targets", (t) => {
  const { bundle } = fixture(t);
  const { calls, runner } = azure({ failedCreate: "evidence-registry" });
  const plan = planBundle(bundle, subscription, runner);
  assert.throws(() => applyBundle(bundle, subscription, plan, runner), /evidence-registry.*did not report Succeeded/);
  assert.deepEqual(calls.filter((args) => args[2] === "create").map((args) => args[args.indexOf("--name") + 1]),
    ["shared-shared-registry", "shared-evidence-registry"]);
});

test("a present non-EU deployment blocks creation until the gated retirement deletes exactly it", (t) => {
  const { bundle } = fixture(t);
  const { calls, runner } = azure({ legacy: [legacyDeployment, { ...clone(legacyDeployment), name: "other-model" }] });
  const plan = planBundle(bundle, subscription, runner);
  assert.deepEqual(plan.retirements, [{
    name: "legacy-global-persona", state: "present", sku: "GlobalStandard", capacity: 30,
    modelName: "gpt-4.1-mini", modelVersion: "2025-04-14", provisioningState: "Succeeded",
  }]);
  assert.equal(hasDifferences(plan), true);
  assert.throws(() => applyBundle(bundle, subscription, plan, runner), /Retire the reviewed non-EU model deployments/);
  assert.ok(!calls.some((args) => args.includes("create") || args.includes("delete")));

  calls.length = 0;
  retireDeployments(bundle, subscription, plan, runner);
  assert.ok(calls.every((args) => args[0] === "cognitiveservices"), "deletion needs no deployment or what-if rights");
  const deletions = calls.filter((args) => args[3] === "delete");
  assert.equal(deletions.length, 1);
  assert.deepEqual(deletions[0].slice(deletions[0].indexOf("--resource-group")),
    ["--resource-group", "rg-procurement-model-synthetic", "--name", "aoai-procmatch-mtzvs",
      "--deployment-name", "gpt-41-mini", "--only-show-errors"]);

  calls.length = 0;
  applyBundle(bundle, subscription, plan, runner);
  assert.equal(calls.filter((args) => args[2] === "create").length, manifest.targets.length);
  assert.ok(!calls.some((args) => args.includes("delete")));
});

test("retirement refuses a changed deployment, bundle or plan before any deletion", (t) => {
  const { bundle } = fixture(t);
  const plan = planBundle(bundle, subscription, azure({ legacy: [legacyDeployment] }).runner);
  const resized = clone(legacyDeployment);
  resized.sku.capacity = 60;
  const changed = azure({ legacy: [resized] });
  assert.throws(() => retireDeployments(bundle, subscription, plan, changed.runner), /differs from the approved plan/);
  for (const sku of ["DataZoneStandard", "Standard"]) {
    const unexpected = clone(legacyDeployment);
    unexpected.sku.name = sku;
    assert.throws(() => planBundle(bundle, subscription, azure({ legacy: [unexpected] }).runner), /differs from the reviewed retirement/);
  }
  const absent = azure();
  assert.throws(() => retireDeployments(bundle, subscription, plan, absent.runner), /differs from the approved plan/);
  const noop = planBundle(bundle, subscription, absent.runner);
  assert.throws(() => retireDeployments(bundle, subscription, noop, absent.runner), /no model deployment to retire/);
  const otherBundle = azure({ legacy: [legacyDeployment] });
  assert.throws(() => retireDeployments(bundle, subscription, { ...plan, inputDigest: "0".repeat(64) }, otherBundle.runner),
    /does not match this bundle/);
  for (const runner of [changed, absent, otherBundle]) assert.ok(!runner.calls.some((args) => args.includes("delete")));
});

test("only non-EU deployments outside the managed Foundry account can be retired", () => {
  const eu = clone(manifest);
  eu.retirements[0].sku = "DataZoneStandard";
  assert.throws(() => validateManifest(eu), /only non-EU/);
  const managed = clone(manifest);
  managed.retirements[0].accountName = manifest.foundry.accountName;
  assert.throws(() => validateManifest(managed), /managed Foundry account/);
  const extra = clone(manifest);
  extra.retirements[0].force = "true";
  assert.throws(() => validateManifest(extra), /Invalid model retirement/);
  const duplicate = clone(manifest);
  duplicate.retirements.push({ ...clone(manifest.retirements[0]), name: "again" });
  assert.throws(() => validateManifest(duplicate), /Duplicate model retirement/);
});
