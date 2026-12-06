import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { once } from "node:events";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { createOfficerServer } from "../../src/officer-workspace/server.ts";
import { openLocalWorkspace } from "../../src/storage/workspace.ts";
import { openCheckpointWorkspace } from "../../src/storage/checkpoint.ts";
import { initializeWorkspace } from "../../src/storage/initialize.ts";

const HEADER = "x-synthetic-tender-workspace";
const A = "TENDER-ALPHA-SCRIPTED-SYNTHETIC";
const B = "TENDER-ALPHA-MODEL-SYNTHETIC";

async function serve(store, run) {
  const server = createOfficerServer(store);
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const base = `http://127.0.0.1:${server.address().port}`;
  const call = (path, { identity = "officer-case-001", workspace, data } = {}) => fetch(base + path, {
    method: data ? "POST" : "GET", redirect: "manual",
    headers: {
      authorization: `Bearer ${identity}`,
      ...(workspace ? { [HEADER]: workspace } : {}),
      ...(data ? { "content-type": "application/x-www-form-urlencoded" } : {}),
    },
    body: data ? new URLSearchParams(data) : undefined,
  });
  try { await run(call); }
  finally { server.closeAllConnections(); await new Promise((resolve) => server.close(resolve)); }
}

async function local(run) {
  const store = await openLocalWorkspace(":memory:", initializeWorkspace);
  try { await serve(store, run); } finally { await store.close(); }
}

const createCase = (call, workspace, reference) => call("/cases", {
  workspace, data: { reference, need: "Synthetic notebooks", quantity: "3" },
});

test("each tender workspace holds its own cases, isolated from the shared workspace and from other tenders", async () => {
  await local(async (call) => {
    for (const id of [A, B]) {
      const created = await call("/campaign/tender-workspaces", { identity: "campaign-operator", data: { workspace_id: id } });
      assert.equal(created.status, 201);
      assert.equal((await created.json()).workspace_id, id);
    }
    assert.equal((await createCase(call, A, "NEED-A-SYNTHETIC")).status, 303);
    assert.equal((await call("/cases/NEED-A-SYNTHETIC", { workspace: A })).status, 200);
    assert.equal((await call("/cases/NEED-A-SYNTHETIC", { workspace: B })).status, 404);
    assert.equal((await call("/cases/NEED-A-SYNTHETIC")).status, 404);
    // The same fixture reference can be used again in the sibling tender without a conflict.
    assert.equal((await createCase(call, B, "NEED-A-SYNTHETIC")).status, 303);
    const listed = await (await call("/campaign/tender-workspaces", { identity: "campaign-operator" })).json();
    assert.deepEqual(listed.workspaces.map((item) => item.workspace_id), [B, A].sort());
  });
});

test("only the campaign operator creates workspaces, and unknown or malformed workspaces are refused", async () => {
  await local(async (call) => {
    const denied = await call("/campaign/tender-workspaces", { data: { workspace_id: A } });
    assert.equal(denied.status, 403);
    const invalid = await call("/campaign/tender-workspaces", { identity: "campaign-operator", data: { workspace_id: "REAL-TENDER" } });
    assert.equal(invalid.status, 400);
    const unknown = await call("/cases", { workspace: A });
    assert.equal(unknown.status, 404);
    assert.equal((await unknown.json()).status, "unknown-tender-workspace");
    assert.equal((await call("/cases", { workspace: "not a workspace" })).status, 404);
    await call("/campaign/tender-workspaces", { identity: "campaign-operator", data: { workspace_id: A } });
    const again = await call("/campaign/tender-workspaces", { identity: "campaign-operator", data: { workspace_id: A } });
    assert.equal(again.status, 409);
    // Workspaces are managed from the shared workspace only, never from inside a tender.
    assert.equal((await call("/campaign/tender-workspaces", { identity: "campaign-operator", workspace: A })).status, 400);
  });
});

test("configured workspace permissions distinguish management from export and stay revoked", async () => {
  const store = await openLocalWorkspace(":memory:", initializeWorkspace);
  try {
    await store.run((db) => {
      const principal = db.prepare("INSERT INTO workspace_mock_principals VALUES (?, 0, 0, 0, 0, 0, 1, NULL, NULL, 'active')");
      principal.run("workspace-manager");
      principal.run("workspace-exporter");
      db.prepare("INSERT INTO tender_workspace_assignments VALUES (?, 'manage', 'active')").run("workspace-manager");
      db.prepare("INSERT INTO tender_workspace_assignments VALUES (?, 'export', 'active')").run("workspace-exporter");
    });
    await serve(store, async (call) => {
      assert.equal((await call("/campaign/tender-workspaces", { identity: "workspace-manager", data: { workspace_id: A } })).status, 201);
      const path = `/campaign/tender-workspaces/${A}/export`;
      assert.equal((await call(path, { identity: "workspace-manager" })).status, 403);
      assert.equal((await call(path, { identity: "workspace-exporter" })).status, 200);
      assert.equal((await call("/campaign/tender-workspaces", { identity: "workspace-exporter", data: { workspace_id: B } })).status, 403);
      await store.run((db) => {
        db.prepare("UPDATE tender_workspace_assignments SET status = 'revoked' WHERE identity = ?").run("workspace-manager");
        initializeWorkspace(db);
      });
      assert.equal((await call("/campaign/tender-workspaces", { identity: "workspace-manager", data: { workspace_id: B } })).status, 403);
    });
  } finally { await store.close(); }
});

test("the evidence collector exports a tender's SQLite image with its hash; other identities cannot", async () => {
  await local(async (call) => {
    await call("/campaign/tender-workspaces", { identity: "campaign-operator", data: { workspace_id: A } });
    await createCase(call, A, "NEED-EXPORT-SYNTHETIC");
    const path = `/campaign/tender-workspaces/${A}/export`;
    for (const identity of ["officer-case-001", "campaign-operator", "supplier-case-001"]) {
      assert.equal((await call(path, { identity })).status, 403);
    }
    const exported = await call(path, { identity: "campaign-evidence-collector" });
    assert.equal(exported.status, 200);
    assert.equal(exported.headers.get("content-type"), "application/vnd.sqlite3");
    const bytes = Buffer.from(await exported.arrayBuffer());
    assert.equal(exported.headers.get("x-content-sha256"), createHash("sha256").update(bytes).digest("hex"));
    const directory = await mkdtemp(join(tmpdir(), "tender-export-"));
    try {
      const file = join(directory, "tender.sqlite");
      await writeFile(file, bytes);
      const db = new DatabaseSync(file, { readOnly: true });
      try {
        assert.deepEqual(db.prepare("SELECT reference FROM cases WHERE reference LIKE 'NEED-%'").all().map((row) => row.reference),
          ["NEED-EXPORT-SYNTHETIC"]);
      } finally { db.close(); }
    } finally { await rm(directory, { recursive: true, force: true }); }
    assert.equal((await call("/campaign/tender-workspaces/TENDER-MISSING-SYNTHETIC/export", { identity: "campaign-evidence-collector" })).status, 404);
  });
});

test("tender workspaces live inside the durable checkpoint and survive a restart of the application", async () => {
  let saved;
  const repository = {
    async load() { return saved; },
    async compareExchange(expected, bytes) {
      if (expected !== saved.version) throw new Error("Checkpoint conflict");
      saved = { version: saved.version + 1, bytes };
    },
    async close() {},
  };
  const directory = await mkdtemp(join(tmpdir(), "tender-seed-"));
  try {
    const seed = join(directory, "seed.sqlite");
    new DatabaseSync(seed).close();
    saved = { version: 1, bytes: await (await import("node:fs/promises")).readFile(seed) };
  } finally { await rm(directory, { recursive: true, force: true }); }

  let store = await openCheckpointWorkspace(repository, initializeWorkspace);
  await serve(store, async (call) => {
    assert.equal((await call("/campaign/tender-workspaces", { identity: "campaign-operator", data: { workspace_id: A } })).status, 201);
    assert.equal((await createCase(call, A, "NEED-DURABLE-SYNTHETIC")).status, 303);
  });
  await store.close();
  store = await openCheckpointWorkspace(repository, initializeWorkspace);
  await serve(store, async (call) => {
    assert.equal((await call("/cases/NEED-DURABLE-SYNTHETIC", { workspace: A })).status, 200);
    assert.equal((await call("/cases/NEED-DURABLE-SYNTHETIC")).status, 404);
  });
  await store.close();
});
