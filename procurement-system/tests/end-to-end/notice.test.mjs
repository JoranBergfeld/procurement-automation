import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdir, rm } from "node:fs/promises";
import { join, resolve, dirname } from "node:path";
import { once } from "node:events";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "../..");

async function workspace(run) {
  const dir = join(root, `.notice-test-${process.pid}-${Date.now()}`);
  await mkdir(dir);
  const server = spawn(process.execPath, ["src/officer-workspace/server.ts"], {
    cwd: root, env: { ...process.env, PORT: "0", CASE_DB: join(dir, "cases.sqlite") },
    stdio: ["ignore", "pipe", "inherit"],
  });
  try {
    const [chunk] = await once(server.stdout, "data");
    await run(`http://127.0.0.1:${JSON.parse(chunk.toString()).port}`);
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
    assert.match(html, /failed/i);
    assert.match(html, /editable/i);
    assert.equal((await post(base, `${path}/notice/publish`, { version: "1" })).status, 409);
    assert.equal((await post(base, `${path}/notice/edit`, { version: "1", title: "Synthetic notebooks", context: "fixture" })).status, 303);
    assert.equal((await post(base, `${path}/notice/publish`, { version: "2" })).status, 409);
    assert.equal((await post(base, `${path}/notice/validate`, { version: "2" })).status, 303);
    assert.equal((await post(base, `${path}/notice/publish`, { version: "2" })).status, 303);
    const audit = await (await get(base, `/audit/cases/CASE-001-SYNTHETIC`, "auditor-case-001")).json();
    assert.deepEqual(audit.notice.events.filter((e) => ["local-validation-pass", "authorised-officer-approval", "platform-publication"].includes(e.type)).map((e) => e.type),
      ["local-validation-pass", "authorised-officer-approval", "platform-publication"]);
    html = await (await get(base, "/supplier/notices", "supplier-case-001")).text();
    assert.match(html, /Synthetic notebooks/);
    assert.match(await (await get(base, path, "officer-case-001")).text(), /not official/i);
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
    await post(base, `${path}/notice/edit`, { version: "1", title: "Hidden draft", context: "fixture" });
    await post(base, `${path}/notice/validate`, { version: "2" });
    assert.equal((await post(base, `${path}/notice/publish`, { version: "2" }, "staff-case-002")).status, 403);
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
