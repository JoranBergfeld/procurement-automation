import { test } from "node:test";
import assert from "node:assert/strict";
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { eformsSdkDir, runSdkValidation } from "../../src/eforms/sdk.ts";

const lock = JSON.parse(readFileSync(new URL("../../src/eforms/eforms-sdk.lock.json", import.meta.url), "utf8"));
const example = (kind, name) => readFileSync(join(eformsSdkDir(), "examples", kind, name), "utf8");
const reportedIds = (svrl) => [...svrl.matchAll(/<svrl:failed-assert\b[^>]*?\bid="([^"]+)"/g)].map((match) => match[1]).sort();

// The SDK publishes, for each of its example notices, the validation report its own toolchain produced.
test("the prepared engine reproduces the SDK's published reports for its subtype-16 example notices", async () => {
  const { examples } = lock.notice_subtypes["16"];
  assert.ok(examples.some((name) => name.startsWith("INVALID_")) && examples.some((name) => !name.startsWith("INVALID_")));
  const pending = [...examples];
  await Promise.all(Array.from({ length: 3 }, async () => {
    for (let name = pending.shift(); name; name = pending.shift()) {
      const run = await runSdkValidation(example("notices", `${name}.xml`), "16");
      assert.equal(run.executed, true, `${name}: ${run.reason}`);
      assert.equal(run.sdk_version, lock.sdk.version);
      assert.equal(run.sdk_sha256, lock.sdk.sha256);
      assert.deepEqual(run.schematron.failed_asserts.map((failed) => failed.id).sort(), reportedIds(example("reports", `${name}.svrl`)), name);
      if (!name.startsWith("INVALID_")) assert.deepEqual(run.xsd, { valid: true, errors: [] }, name);
    }
  }));
});

test("a failed SDK rule carries the SDK's own rule identifier and English text", async () => {
  const run = await runSdkValidation(example("notices", "INVALID_cn_24_stage-2.xml"), "16");
  const mandatory = run.schematron.failed_asserts.find((failed) => /is mandatory/.test(failed.text));
  assert.match(mandatory.id, /^BR-BT-\d{5}-\d{4}$/);
  assert.equal(mandatory.role, "ERROR");
});

test("schema-invalid XML is reported by the SDK schema, not passed over", async () => {
  const xml = example("notices", "cn_24_minimal.xml").replace("<cbc:UBLVersionID>", "<cbc:NotInTheSchema>x</cbc:NotInTheSchema><cbc:UBLVersionID>");
  const run = await runSdkValidation(xml, "16");
  assert.equal(run.executed, true);
  assert.equal(run.xsd.valid, false);
  assert.match(run.xsd.errors.join(" "), /NotInTheSchema/);
});

test("rules that are missing, unprepared for the subtype, or altered since preparation are never executed", async () => {
  const xml = example("notices", "cn_24_minimal.xml");
  const directory = mkdtempSync(join(tmpdir(), "eforms-sdk-"));
  try {
    assert.equal((await runSdkValidation(xml, "16", { sdkDir: directory })).executed, false);
    assert.match((await runSdkValidation(xml, "E3")).reason, /No pinned eForms SDK rules are prepared for notice subtype E3/);
    const manifest = JSON.parse(readFileSync(join(eformsSdkDir(), "manifest.json"), "utf8"));
    cpSync(join(eformsSdkDir(), "schemas"), join(directory, "schemas"), { recursive: true });
    cpSync(join(eformsSdkDir(), manifest.rule_text), join(directory, manifest.rule_text));
    writeFileSync(join(directory, "manifest.json"), JSON.stringify(manifest));
    cpSync(join(eformsSdkDir(), "schematron"), join(directory, "schematron"), { recursive: true });
    const stylesheet = join(directory, manifest.notice_subtypes["16"].stylesheet);
    writeFileSync(stylesheet, readFileSync(stylesheet, "utf8").replace("{", "{ "));
    assert.deepEqual(await runSdkValidation(xml, "16", { sdkDir: directory }),
      { executed: false, reason: "The compiled eForms SDK rules do not match their recorded hash." });
    writeFileSync(join(directory, "manifest.json"), JSON.stringify({ ...manifest, sdk: { ...manifest.sdk, version: "0.0.0" } }));
    assert.match((await runSdkValidation(xml, "16", { sdkDir: directory })).reason, /do not match the pinned SDK/);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});
