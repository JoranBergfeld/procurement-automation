import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { validateNotice as validateWithContext } from "../../src/officer-workspace/notice-validation.ts";
import { noticeContexts } from "../../src/campaign/fixtures/notice-contexts.ts";

const draft = { caseReference: "CASE-001-SYNTHETIC", version: 1, title: "Synthetic notebooks", description: "Standard notebooks (quantity: 10)" };
const assurance = /officially accepted|legally compliant|TED approved/;
const validateNotice = (draft, context, options = {}) => validateWithContext(draft, context, { ...options, context: noticeContexts[context] });

test("a complete synthetic notice passes every required local check with the pinned SDK executed", async () => {
  const validation = await validateNotice(draft, "fixture");
  assert.equal(validation.result, "pass", JSON.stringify([validation.failures, validation.missing]));
  assert.equal(validation.sdk_executed, true);
  assert.equal(validation.sdk.version, "1.16.1");
  assert.equal(validation.sdk.notice_subtype, "16");
  assert.deepEqual(validation.sdk.xsd, { valid: true, errors: [] });
  assert.ok(validation.sdk.schematron.fired_rules > 0);
  assert.equal(validation.sdk.schematron.error_count, 0);
  assert.deepEqual(validation.estonian_checks.filter((check) => check.status !== "not-applicable").map((check) => [check.id, check.status]),
    [["EE-RHS-45-6-THRESHOLD-MARKING", "pass"], ["EE-RHS-93-OPEN-PROCEDURE-DEADLINE", "pass"]]);
  assert.deepEqual([validation.failures, validation.missing], [[], []]);
  assert.match(validation.notice_xml, /Synthetic notebooks/);
  assert.match(validation.notice_sha256, /^[0-9a-f]{64}$/);
});

test("a pass says it is not TED approval or legal compliance and names the unchecked Estonian field matrix", async () => {
  const validation = await validateNotice(draft, "fixture");
  assert.match(validation.disclaimer, /not TED approval/);
  assert.match(validation.disclaimer, /not proof of legal compliance/);
  assert.match(validation.known_gaps.join(" "), /Estonian eForms field matrix[^.]*is not checked/);
  assert.match(validation.message, /Estonian field matrix is unavailable and was not checked/);
  assert.doesNotMatch(JSON.stringify({ ...validation, notice_xml: null }), assurance);
});

test("a draft without a title fails the SDK's own mandatory-title rules", async () => {
  const validation = await validateNotice({ ...draft, title: "   " }, "fixture");
  assert.equal(validation.result, "failed");
  assert.equal(validation.sdk_executed, true);
  // BR-BT-00021-0022 and -0178 are the SDK 1.16.1 subtype-16 rules making BT-21 mandatory for the procedure and the lot.
  assert.deepEqual(validation.sdk.schematron.errors.map((failed) => failed.id).sort(), ["BR-BT-00021-0022", "BR-BT-00021-0178"]);
  assert.match(validation.failures.join("\n"), /BR-BT-00021-0022: 'Title' \(BT-21-Procedure\) is mandatory/);
});

test("free text is carried into the notice without breaking it", async () => {
  const validation = await validateNotice({ ...draft, title: "Notebooks <A&B> \"standard\"" }, "fixture");
  assert.equal(validation.result, "pass", JSON.stringify(validation.failures));
  assert.match(validation.notice_xml, /Notebooks &lt;A&amp;B&gt; &quot;standard&quot;/);
});

test("missing context is inconclusive and nothing is reported as executed or passed", async () => {
  const validation = await validateNotice(draft, "missing");
  assert.equal(validation.result, "inconclusive");
  assert.equal(validation.sdk_executed, false);
  assert.equal(validation.sdk, null);
  assert.equal(validation.notice_xml, null);
  assert.match(validation.missing.join(" "), /validation context/);
});

test("missing applicable rules are inconclusive, never a pass, even when every encoded check passes", async () => {
  const validation = await validateNotice(draft, "simple-unresolved");
  assert.equal(validation.result, "inconclusive");
  assert.equal(validation.sdk_executed, false);
  assert.match(validation.missing.join(" "), /notice subtype .* is unresolved/);
  assert.equal(validation.estonian_checks.find((check) => check.id === "EE-RHS-125-SIMPLE-PROCUREMENT-DEADLINE").status, "pass");
});

test("unavailable SDK artefacts are inconclusive, never a pass", async () => {
  const directory = mkdtempSync(join(tmpdir(), "eforms-sdk-absent-"));
  try {
    const validation = await validateNotice(draft, "fixture", { sdkDir: directory });
    assert.equal(validation.result, "inconclusive");
    assert.equal(validation.sdk_executed, false);
    assert.match(validation.missing.join(" "), /No prepared eForms SDK 1\.16\.1 artefacts/);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test("concurrent validations each receive their own verdict, whatever characters the text contains", async () => {
  const [odd, untitled, plain] = await Promise.all([
    validateNotice({ ...draft, title: "Notebooks\u2028second line\nthird line, Näidisvald" }, "fixture"),
    validateNotice({ ...draft, title: "" }, "fixture"),
    validateNotice(draft, "fixture"),
  ]);
  assert.equal(odd.result, "pass", JSON.stringify([odd.failures, odd.missing]));
  assert.match(odd.notice_xml, /third line, Näidisvald/);
  assert.equal(untitled.result, "failed");
  assert.equal(untitled.notice_xml.includes("Notebooks"), false);
  assert.equal(plain.result, "pass");
  assert.match(plain.notice_xml, /Synthetic notebooks/);
});
