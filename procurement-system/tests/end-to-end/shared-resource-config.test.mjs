import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { resolveSharedResourceConfig } from "../../scripts/shared-resource-config.mjs";

const read = (path) => readFileSync(new URL(path, import.meta.url), "utf8");
const manifest = JSON.parse(read("../../infrastructure/shared-resources.json"));

test("unset overrides preserve the adopted resources and the Bicep fallback's evidence target", () => {
  const image = manifest.targets.find((target) => target.name === "shared-registry");
  const evidence = manifest.targets.find((target) => target.name === "evidence-registry");
  assert.equal(manifest.targets[1], evidence, "release.bicep and single-stage/main.bicep read this manifest target for the fallback");
  const values = resolveSharedResourceConfig(manifest);
  assert.equal(values.IMAGE_REGISTRY_NAME, image.expected[0].name);
  assert.equal(values.IMAGE_REGISTRY_RESOURCE_GROUP, image.resourceGroup);
  assert.equal(values.EVIDENCE_REGISTRY, `${evidence.expected[0].name}.azurecr.io`);
  assert.equal(values.FOUNDRY_OPENAI_ENDPOINT, `https://${manifest.foundry.accountName}.openai.azure.com/`);
  assert.equal(values.CAMPAIGN_MODEL_ENDPOINT, values.FOUNDRY_OPENAI_ENDPOINT);
  assert.equal(values.ORACLE_JUDGE_ENDPOINT, `https://${manifest.foundry.accountName}.cognitiveservices.azure.com`);
  assert.deepEqual(resolveSharedResourceConfig(manifest, {
    PROCUREMENT_IMAGE_REGISTRY_NAME: "", PROCUREMENT_IMAGE_REGISTRY_RESOURCE_GROUP: "",
    PROCUREMENT_EVIDENCE_REGISTRY_NAME: "", PROCUREMENT_FOUNDRY_ACCOUNT_NAME: "",
  }), values);
});

test("overrides select other resources and reject malformed values before writing workflow environment", () => {
  const values = resolveSharedResourceConfig(manifest, {
    PROCUREMENT_IMAGE_REGISTRY_NAME: "crfresh1234",
    PROCUREMENT_IMAGE_REGISTRY_RESOURCE_GROUP: "rg-fresh-shared",
    PROCUREMENT_EVIDENCE_REGISTRY_NAME: "crevidence1234",
    PROCUREMENT_FOUNDRY_ACCOUNT_NAME: "aif-fresh-1234",
  });
  assert.equal(values.IMAGE_NAME, "crfresh1234.azurecr.io/procurement/officer-workspace");
  assert.equal(values.IMAGE_REGISTRY_RESOURCE_GROUP, "rg-fresh-shared");
  assert.equal(values.EVIDENCE_REGISTRY, "crevidence1234.azurecr.io");
  assert.equal(values.FOUNDRY_OPENAI_ENDPOINT, "https://aif-fresh-1234.openai.azure.com/");
  assert.equal(values.CAMPAIGN_MODEL_ENDPOINT, "https://aif-fresh-1234.openai.azure.com/");
  for (const [key, value] of [
    ["PROCUREMENT_IMAGE_REGISTRY_NAME", "bad\nOTHER=1"],
    ["PROCUREMENT_IMAGE_REGISTRY_RESOURCE_GROUP", "rg/bad"],
    ["PROCUREMENT_EVIDENCE_REGISTRY_NAME", "UPPERCASE"],
    ["PROCUREMENT_FOUNDRY_ACCOUNT_NAME", "bad.example.com"],
  ]) assert.throws(() => resolveSharedResourceConfig(manifest, { [key]: value }));
  const invalid = structuredClone(manifest);
  invalid.targets[0].expected[0].mustExist = false;
  assert.throws(() => resolveSharedResourceConfig(invalid), /adoption target/);
});

test("the workflow command writes only validated settings and fails without changing the environment on invalid input", (t) => {
  const directory = mkdtempSync(join(tmpdir(), "shared-config-"));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const file = join(directory, "github-env");
  writeFileSync(file, "");
  const script = fileURLToPath(new URL("../../scripts/shared-resource-config.mjs", import.meta.url));
  const env = {
    ...process.env, GITHUB_ENV: file, PROCUREMENT_IMAGE_REGISTRY_NAME: "crfresh1234",
    PROCUREMENT_IMAGE_REGISTRY_RESOURCE_GROUP: "", PROCUREMENT_EVIDENCE_REGISTRY_NAME: "",
    PROCUREMENT_FOUNDRY_ACCOUNT_NAME: "",
  };
  const valid = spawnSync(process.execPath, [script], { env, encoding: "utf8" });
  assert.equal(valid.status, 0, valid.stderr);
  const written = readFileSync(file, "utf8");
  assert.match(written, /^IMAGE_REGISTRY_NAME=crfresh1234$/m);
  assert.match(written, /^IMAGE_NAME=crfresh1234\.azurecr\.io\/procurement\/officer-workspace$/m);
  const invalid = spawnSync(process.execPath, [script], {
    env: { ...env, PROCUREMENT_IMAGE_REGISTRY_NAME: "bad\nINJECTED=value" }, encoding: "utf8",
  });
  assert.equal(invalid.status, 1);
  assert.equal(readFileSync(file, "utf8"), written);
});

test("the touched deployment and campaign paths do not duplicate the adopted resource names", () => {
  const names = [
    manifest.foundry.accountName,
    ...manifest.targets.filter((target) => target.template.endsWith("registry"))
      .flatMap((target) => target.expected.map((item) => item.name)),
  ];
  for (const path of [
    "../../infrastructure/main.bicep",
    "../../infrastructure/release.bicep",
    "../../infrastructure/single-stage/main.bicep",
    "../../infrastructure/foundry-access.bicep",
    "../../../.github/workflows/attested-promotion.yml",
    "../../../.github/workflows/promote-environment.yml",
    "../../../.github/workflows/synthetic-campaign.yml",
  ]) {
    const text = read(path);
    for (const name of names) assert.ok(!text.includes(name), `${path} duplicates ${name}`);
  }
});
