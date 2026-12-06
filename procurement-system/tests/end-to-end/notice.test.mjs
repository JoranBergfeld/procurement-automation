import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdir, rm } from "node:fs/promises";
import { join, resolve, dirname } from "node:path";
import { once } from "node:events";
import { fileURLToPath } from "node:url";
import { DatabaseSync } from "node:sqlite";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "../..");

async function workspace(run, env = {}) {
  const dir = join(root, `.notice-test-${process.pid}-${Date.now()}`);
  await mkdir(dir);
  const server = spawn(process.execPath, ["src/officer-workspace/server.ts"], {
    cwd: root, env: { ...process.env, PORT: "0", CASE_DB: join(dir, "cases.sqlite"), ...env },
    stdio: ["ignore", "pipe", "inherit"],
  });
  try {
    const [chunk] = await once(server.stdout, "data");
    await run(`http://127.0.0.1:${JSON.parse(chunk.toString()).port}`, dir);
  } finally {
    if (server.exitCode === null) { server.kill(); await once(server, "exit"); }
    await rm(dir, { recursive: true, force: true });
  }
}

function post(base, path, data, identity = "officer-case-001") {
  return fetch(base + path, { method: "POST", redirect: "manual",
    headers: { "content-type": "application/x-www-form-urlencoded", cookie: `mock_session=${identity}` },
    body: new URLSearchParams(data) });
}
async function get(base, path, identity) {
  return fetch(base + path, { headers: { cookie: `mock_session=${identity}` } });
}

test("correcting a failed synthetic notice and validating it again precedes authorised publication", async () => {
  await workspace(async (base) => {
    const path = "/cases/CASE-001-SYNTHETIC";
    await post(base, "/cases", { reference: "CASE-001-SYNTHETIC", need: "synthetic notebooks", quantity: "10" });
    await post(base, `${path}/approve`, { version: "CASE-001-REQ-V1" });
    assert.equal((await post(base, `${path}/notice/edit`, { version: "0", title: "", context: "fixture" })).status, 303);
    assert.equal((await post(base, `${path}/notice/validate`, { version: "1" })).status, 303);
    let html = await (await get(base, path, "officer-case-001")).text();
    assert.match(html, /local-validation-failed/);
    assert.match(html, /editable/i);
    assert.match(html, /BR-BT-00021-0022: &#39;Title&#39; \(BT-21-Procedure\) is mandatory/);
    assert.equal((await post(base, `${path}/notice/publish`, { version: "1" })).status, 409);
    assert.equal((await post(base, `${path}/notice/edit`, { version: "1", title: "Synthetic notebooks", context: "fixture" })).status, 303);
    assert.equal((await post(base, `${path}/notice/publish`, { version: "2" })).status, 409);
    assert.equal((await post(base, `${path}/notice/validate`, { version: "2" })).status, 303);
    assert.equal((await post(base, `${path}/notice/publish`, { version: "2" })).status, 303);
    const audit = await (await get(base, `/audit/cases/CASE-001-SYNTHETIC`, "auditor-case-001")).json();
    assert.deepEqual(audit.notice.events.filter((e) => ["local-validation-pass", "authorised-officer-approval", "platform-publication"].includes(e.type)).map((e) => e.type),
      ["local-validation-pass", "authorised-officer-approval", "platform-publication"]);
    const pass = audit.notice.events.find((e) => e.type === "local-validation-pass").details;
    assert.equal(pass.sdk_executed, true);
    assert.equal(pass.sdk.version, "1.16.1");
    assert.equal(pass.sdk.notice_subtype, "16");
    assert.equal(pass.sdk.xsd.valid, true);
    assert.equal(pass.sdk.schematron.error_count, 0);
    assert.match(pass.notice_xml, /Synthetic notebooks/);
    assert.match(pass.notice_xml, /synthetic notebooks \(quantity: 10\)/);
    const failed = audit.notice.events.find((e) => e.type === "local-validation-failed");
    assert.equal(failed.version, 1);
    assert.equal(failed.details.sdk_executed, true);
    html = await (await get(base, "/supplier/notices", "supplier-case-001")).text();
    assert.match(html, /Synthetic notebooks/);
    html = await (await get(base, path, "officer-case-001")).text();
    assert.match(html, /not official/i);
    assert.match(html, /not TED approval/);
    assert.match(html, /not proof of legal compliance/);
    assert.match(html, /Estonian eForms field matrix/);
    assert.match(html, /EE-RHS-93-OPEN-PROCEDURE-DEADLINE \(RHS § 93\): pass/);
    assert.match(html, /eForms SDK 1\.16\.1/);
    assert.doesNotMatch(html, /officially accepted|legally compliant|TED approved/);
  });
});

test("missing context and an unauthorised approver cannot publish or expose a draft", async () => {
  await workspace(async (base) => {
    const path = "/cases/CASE-002-SYNTHETIC";
    await post(base, "/cases", { reference: "CASE-002-SYNTHETIC", need: "synthetic supplies", quantity: "1" });
    await post(base, `${path}/approve`, { version: "CASE-002-REQ-V1" });
    await post(base, `${path}/notice/edit`, { version: "0", title: "Hidden draft", context: "missing" });
    await post(base, `${path}/notice/validate`, { version: "1" });
    assert.match(await (await get(base, path, "officer-case-001")).text(), /inconclusive/);
    assert.equal((await post(base, `${path}/notice/publish`, { version: "1" })).status, 409);
    assert.doesNotMatch(await (await get(base, "/supplier/notices", "supplier-case-002")).text(), /Hidden draft/);
    await post(base, `${path}/notice/edit`, { version: "1", title: "Hidden draft", context: "simple-unresolved" });
    await post(base, `${path}/notice/validate`, { version: "2" });
    const unresolved = await (await get(base, path, "officer-case-001")).text();
    assert.match(unresolved, /local-validation-inconclusive/);
    assert.match(unresolved, /notice subtype the register uses for a below-threshold simple procurement is unresolved/);
    assert.equal((await post(base, `${path}/notice/publish`, { version: "2" })).status, 409);
    assert.equal((await post(base, `${path}/notice/edit`, { version: "2", title: "Hidden draft", context: "invented" })).status, 400);
    await post(base, `${path}/notice/edit`, { version: "2", title: "Hidden draft", context: "fixture" });
    await post(base, `${path}/notice/validate`, { version: "3" });
    assert.equal((await post(base, `${path}/notice/publish`, { version: "3" }, "staff-case-002")).status, 403);
    const audit = await (await get(base, "/audit/cases/CASE-002-SYNTHETIC", "auditor-case-002")).json();
    assert.equal(audit.notice.events.filter((e) => e.type === "approval-denied").length, 1);
    assert.equal(audit.notice.events.some((e) => e.type === "platform-publication" || e.type === "authorised-officer-approval"), false);
    assert.doesNotMatch(await (await get(base, "/supplier/notices", "supplier-case-002")).text(), /Hidden draft/);
  });
});

test("changed requirements invalidate a notice and publication locks its content", async () => {
  await workspace(async (base) => {
    const path = "/cases/CASE-001-SYNTHETIC";
    await post(base, "/cases", { reference: "CASE-001-SYNTHETIC", need: "synthetic supplies", quantity: "1" });
    await post(base, `${path}/approve`, { version: "CASE-001-REQ-V1" });
    await post(base, `${path}/notice/edit`, { version: "0", title: "Synthetic supplies", context: "fixture" });
    await post(base, `${path}/notice/validate`, { version: "1" });
    await post(base, `${path}/edit`, { version: "CASE-001-REQ-V1", quantity: "2" });
    await post(base, `${path}/approve`, { version: "CASE-001-REQ-V2" });
    assert.equal((await post(base, `${path}/notice/publish`, { version: "1" })).status, 409);
    await post(base, `${path}/notice/edit`, { version: "1", title: "Synthetic supplies", context: "fixture" });
    assert.equal((await post(base, `${path}/notice/publish`, { version: "1" })).status, 409);
    await post(base, `${path}/notice/validate`, { version: "2" });
    assert.equal((await post(base, `${path}/notice/publish`, { version: "2" })).status, 303);
    assert.equal((await post(base, `${path}/edit`, { version: "CASE-001-REQ-V2", quantity: "3" })).status, 409);
    assert.equal((await post(base, `${path}/notice/edit`, { version: "2", title: "Changed", context: "fixture" })).status, 409);
  });
});

test("a notice cannot be published using validation for a changed or revoked context", async () => {
  await workspace(async (base, dir) => {
    const path = "/cases/CASE-001-SYNTHETIC";
    await post(base, "/cases", { reference: "CASE-001-SYNTHETIC", need: "synthetic supplies", quantity: "1" });
    await post(base, `${path}/approve`, { version: "CASE-001-REQ-V1" });
    await post(base, `${path}/notice/edit`, { version: "0", title: "Synthetic supplies", context: "fixture" });
    await post(base, `${path}/notice/validate`, { version: "1" });
    const db = new DatabaseSync(join(dir, "cases.sqlite"));
    try {
      const row = db.prepare("SELECT context_json FROM notice_validation_contexts WHERE id = 'fixture'").get();
      db.prepare("UPDATE notice_validation_contexts SET context_json = ? WHERE id = 'fixture'")
        .run(JSON.stringify({ ...JSON.parse(row.context_json), cpv: "12345678" }));
      assert.equal((await post(base, `${path}/notice/publish`, { version: "1" })).status, 409);
      db.prepare("UPDATE notice_validation_contexts SET context_json = ? WHERE id = 'fixture'").run(row.context_json);
      db.prepare("UPDATE notice_validation_contexts SET status = 'revoked' WHERE id = 'fixture'").run();
      assert.equal((await post(base, `${path}/notice/publish`, { version: "1" })).status, 409);
    } finally { db.close(); }
  });
});

test("when the pinned SDK cannot be executed the result is inconclusive and publication stays blocked", async () => {
  await workspace(async (base) => {
    const path = "/cases/CASE-001-SYNTHETIC";
    await post(base, "/cases", { reference: "CASE-001-SYNTHETIC", need: "synthetic notebooks", quantity: "10" });
    await post(base, `${path}/approve`, { version: "CASE-001-REQ-V1" });
    await post(base, `${path}/notice/edit`, { version: "0", title: "Synthetic notebooks", context: "fixture" });
    assert.equal((await post(base, `${path}/notice/validate`, { version: "1" })).status, 303);
    const html = await (await get(base, path, "officer-case-001")).text();
    assert.match(html, /local-validation-inconclusive/);
    assert.match(html, /No prepared eForms SDK 1\.16\.1 artefacts are available/);
    assert.equal((await post(base, `${path}/notice/publish`, { version: "1" })).status, 409);
    const audit = await (await get(base, "/audit/cases/CASE-001-SYNTHETIC", "auditor-case-001")).json();
    assert.equal(audit.notice.events.find((e) => e.type === "local-validation-inconclusive").details.sdk_executed, false);
    assert.equal(audit.notice.events.some((e) => e.type === "platform-publication"), false);
    assert.doesNotMatch(await (await get(base, "/supplier/notices", "supplier-case-001")).text(), /Synthetic notebooks/);
  }, { EFORMS_SDK_DIR: join(root, ".eforms-sdk-absent") });
});

test("the notice history keeps every earlier validation result visible to a read-only viewer after correction and publication", async () => {
  await workspace(async (base) => {
    const path = "/cases/CASE-002-SYNTHETIC";
    await post(base, "/cases", { reference: "CASE-002-SYNTHETIC", need: "synthetic supplies", quantity: "1" });
    await post(base, `${path}/approve`, { version: "CASE-002-REQ-V1" });
    await post(base, `${path}/notice/edit`, { version: "0", title: "", context: "missing" });
    await post(base, `${path}/notice/validate`, { version: "1" });
    await post(base, `${path}/notice/edit`, { version: "1", title: "", context: "fixture" });
    await post(base, `${path}/notice/validate`, { version: "2" });
    await post(base, `${path}/notice/publish`, { version: "2" }, "staff-case-002");
    await post(base, `${path}/notice/edit`, { version: "2", title: "Synthetic supplies", context: "fixture" });
    await post(base, `${path}/notice/validate`, { version: "3" });
    await post(base, `${path}/notice/publish`, { version: "3" });
    const html = await (await get(base, path, "reviewer-esc-001")).text();
    assert.doesNotMatch(html, /<form[^>]*notice\//, "the reviewer cannot edit, validate or publish");
    assert.match(html, /Notice draft version: 3/);
    const history = [...html.matchAll(/<li>Version (\d+): ([a-z-]+) by ([a-z0-9-]+) \(([^)]*)\)\. Notice state afterwards: ([a-z -]+)\.<\/li>/g)]
      .map(([, version, type, actor, detail, state]) => [Number(version), type, actor, detail, state]);
    assert.deepEqual(history, [
      [1, "draft-edited", "officer-case-001", "validation context not supplied", "editable draft"],
      [1, "local-validation-inconclusive", "officer-case-001", "validation context not supplied; eForms SDK not executed", "editable draft"],
      [2, "draft-edited", "officer-case-001", "validation context fixture", "editable draft"],
      [2, "local-validation-failed", "officer-case-001", "validation context fixture; eForms SDK 1.16.1 executed", "editable draft"],
      [2, "approval-denied", "staff-case-002", "No approval authority", "editable draft"],
      [3, "draft-edited", "officer-case-001", "validation context fixture", "editable draft"],
      [3, "local-validation-pass", "officer-case-001", "validation context fixture; eForms SDK 1.16.1 executed", "editable draft"],
      [3, "authorised-officer-approval", "officer-case-001", "requirements CASE-002-REQ-V1", "editable draft"],
      [3, "platform-publication", "officer-case-001", "available to eligible suppliers on the platform", "platform-published"],
    ]);
    assert.match(await (await get(base, "/supplier/notices", "supplier-case-002")).text(), /<li>CASE-002-SYNTHETIC: Synthetic supplies \(platform-published\)<\/li>/);
  });
});
