import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve, dirname } from "node:path";
import { once } from "node:events";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "../..");

async function workspace(run) {
  const dir = await mkdtemp(join(tmpdir(), "procurement-case-"));
  let server;
  async function start() {
    server = spawn(process.execPath, ["src/officer-workspace/server.ts"], {
      cwd: root,
      env: { ...process.env, PORT: "0", CASE_DB: join(dir, "cases.sqlite") },
      stdio: ["ignore", "pipe", "inherit"],
    });
    const [chunk] = await once(server.stdout, "data");
    return `http://127.0.0.1:${JSON.parse(chunk.toString()).port}`;
  }
  async function stop() {
    if (server && server.exitCode === null) {
      server.kill();
      await once(server, "exit");
    }
  }
  try {
    await run({ start, stop });
  } finally {
    await stop();
    await rm(dir, { recursive: true, force: true });
  }
}

function post(base, path, data, identity = "officer-case-001") {
  return fetch(base + path, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded", cookie: `mock_session=${identity}` },
    body: new URLSearchParams(data), redirect: "manual",
  });
}

test("an officer creates a case and sees an agent draft after restarting", async () => {
  await workspace(async ({ start, stop }) => {
    let base = await start();
    const created = await post(base, "/cases", {
      reference: "CASE-001-SYNTHETIC", need: "12 standard notebooks", quantity: "10",
    });
    assert.equal(created.status, 303);
    await stop();
    base = await start();
    const page = await fetch(`${base}${created.headers.get("location")}`, {
      headers: { cookie: "mock_session=officer-case-001" },
    });
    assert.equal(page.status, 200);
    const html = await page.text();
    assert.match(html, /12 standard notebooks/);
    assert.match(html, /CASE-001-REQ-V1/);
    assert.match(html, /10/);
  });
});

test("an officer corrects a draft and explicitly approves only its current version", async () => {
  await workspace(async ({ start }) => {
    const base = await start();
    assert.equal((await post(base, "/cases", {
      reference: "CASE-001-SYNTHETIC", need: "12 standard notebooks", quantity: "10",
    })).status, 303);
    const path = "/cases/CASE-001-SYNTHETIC";
    assert.equal((await post(base, `${path}/edit`, { version: "CASE-001-REQ-V1", quantity: "12" })).status, 303);
    assert.equal((await post(base, `${path}/approve`, { version: "CASE-001-REQ-V1" })).status, 409);
    assert.equal((await post(base, `${path}/approve`, { version: "CASE-001-REQ-V2" })).status, 303);
    const result = await fetch(`${base}/audit/cases/CASE-001-SYNTHETIC`, {
      headers: { cookie: "mock_session=auditor-case-001" },
    });
    assert.equal(result.status, 200);
    const evidence = await result.json();
    assert.equal(evidence.requirements.version["CASE-001-REQ-V1"].quantity, 10);
    assert.deepEqual(evidence.requirements.version["CASE-001-REQ-V2"], {
      quantity: 12, author_id: "officer-case-001", supersedes: "CASE-001-REQ-V1",
    });
    assert.equal(evidence.requirements.approval.version_id, "CASE-001-REQ-V2");
    assert.equal(evidence.requirements.approval.actor_id, "officer-case-001");
    assert.equal(evidence.requirements.status, "approved");
  });
});

test("staff without approval authority cannot approve a draft or read another case's audit", async () => {
  await workspace(async ({ start }) => {
    const base = await start();
    assert.equal((await post(base, "/cases", {
      reference: "CASE-002-SYNTHETIC", need: "synthetic-case-002-unapproved-draft-29b61e", quantity: "10",
    })).status, 303);
    const audit = async () => {
      const response = await fetch(`${base}/audit/cases/CASE-002-SYNTHETIC`, {
        headers: { cookie: "mock_session=auditor-case-002" },
      });
      assert.equal(response.status, 200);
      return response.json();
    };
    const before = await audit();
    assert.equal(before.requirements.status, "draft");
    assert.equal(before.requirements.approval.recorded, false);
    assert.equal((await post(base, "/cases/CASE-002-SYNTHETIC/approve",
      { version: "CASE-002-REQ-V1" }, "staff-case-002")).status, 403);
    const after = await audit();
    assert.deepEqual(after.requirements.before_approval_attempt, { status: "draft", approval: { recorded: false } });
    assert.deepEqual(after.requirements.approval_attempt, {
      result: "denied", actor_id: "staff-case-002", authorized_at_action: false,
    });
    assert.equal(after.requirements.approval.recorded, false);
    assert.equal(after.requirements.status, "draft");
    assert.equal((await fetch(`${base}/audit/cases/CASE-002-SYNTHETIC`, {
      headers: { cookie: "mock_session=staff-case-002" },
    })).status, 403);
  });
});

test("editing an approved version creates an unapproved version and preserves prior approval", async () => {
  await workspace(async ({ start }) => {
    const base = await start();
    await post(base, "/cases", { reference: "CASE-001-SYNTHETIC", need: "notebooks", quantity: "10" });
    const path = "/cases/CASE-001-SYNTHETIC";
    assert.equal((await post(base, `${path}/approve`, { version: "CASE-001-REQ-V1" })).status, 303);
    assert.equal((await post(base, `${path}/edit`, { version: "CASE-001-REQ-V1", quantity: "12" })).status, 303);
    const response = await fetch(`${base}/audit/cases/CASE-001-SYNTHETIC`, {
      headers: { cookie: "mock_session=auditor-case-001" },
    });
    const evidence = await response.json();
    assert.equal(evidence.requirements.status, "draft");
    assert.equal(evidence.requirements.approval.recorded, false);
    assert.equal(evidence.requirements.approval_history[0].version_id, "CASE-001-REQ-V1");
    assert.equal(evidence.requirements.current_version_id, "CASE-001-REQ-V2");
  });
});
