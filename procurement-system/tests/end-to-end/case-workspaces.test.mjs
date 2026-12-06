import { test } from "node:test";
import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { createOfficerServer } from "../../src/officer-workspace/server.ts";
import { openLocalWorkspace } from "../../src/storage/workspace.ts";
import { initializeWorkspace } from "../../src/storage/initialize.ts";
import { createMemoryCaseLedger, openCaseLedgerWorkspace } from "../../src/storage/case-ledger.ts";
import {
  SHARED_CASE_PARTITION, casePartitionedTenders, migrateWorkspaceToCaseLedger, seedCasePartition, syntheticPartitionRetention,
} from "../../src/storage/case-workspaces.ts";

const HEADER = "x-synthetic-tender-workspace";
const A = "TENDER-ALPHA-SCRIPTED-SYNTHETIC";
const B = "TENDER-ALPHA-MODEL-SYNTHETIC";
const EXPIRY = "2026-07-01T00:00:00.000Z";

async function serve(store, options, run) {
  const server = createOfficerServer(store, undefined, options);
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

const createCase = (call, workspace, reference, need = "Synthetic notebooks") => call("/cases", {
  workspace, data: { reference, need, quantity: "3" },
});

// Tender partitions expire at a fixed synthetic instant; the shared partition has no schedule.
function partitionsOf(ledger) {
  return { repository: (id) => ledger.forCase(id, id === SHARED_CASE_PARTITION ? undefined : () => EXPIRY) };
}

async function caseLedgerServer(ledger, run) {
  const partitions = partitionsOf(ledger);
  await seedCasePartition(partitions.repository(SHARED_CASE_PARTITION), initializeWorkspace, "synthetic-test");
  const store = await openCaseLedgerWorkspace(partitions.repository(SHARED_CASE_PARTITION), initializeWorkspace);
  try {
    await serve(store, { tenderWorkspaces: casePartitionedTenders(partitions, initializeWorkspace) }, run);
  } finally { await store.close(); }
}

const plaintextIn = async (ledger, id, text) => JSON.stringify(await ledger.evidence(id)).includes(text);

test("case-ledger mode routes each registered tender to its own encrypted partition and denies cross-case access", async () => {
  const ledger = createMemoryCaseLedger();
  await caseLedgerServer(ledger, async (call) => {
    for (const id of [A, B]) {
      assert.equal((await call("/campaign/tender-workspaces", { identity: "campaign-operator", data: { workspace_id: id } })).status, 201);
    }
    assert.equal((await createCase(call, A, "NEED-A-SYNTHETIC", "SYNTHETIC-NEED-ONLY-IN-A")).status, 303);
    assert.equal((await createCase(call, B, "NEED-B-SYNTHETIC", "SYNTHETIC-NEED-ONLY-IN-B")).status, 303);
    assert.equal((await call("/cases/NEED-A-SYNTHETIC", { workspace: A })).status, 200);
    assert.equal((await call("/cases/NEED-A-SYNTHETIC", { workspace: B })).status, 404);
    assert.equal((await call("/cases/NEED-B-SYNTHETIC", { workspace: A })).status, 404);
    assert.equal((await call("/cases/NEED-A-SYNTHETIC")).status, 404);
    // A partition that exists but was never registered in the shared workspace is not routable.
    await seedCasePartition(ledger.forCase("TENDER-ROGUE-SYNTHETIC"), initializeWorkspace, "synthetic-test");
    const rogue = await call("/cases", { workspace: "TENDER-ROGUE-SYNTHETIC" });
    assert.equal(rogue.status, 404);
    assert.equal((await rogue.json()).status, "unknown-tender-workspace");

    // Each partition holds only ciphertext, and no partition holds another tender's content.
    assert.equal(await plaintextIn(ledger, A, "SYNTHETIC-NEED-ONLY-IN-A"), false);
    assert.equal((await ledger.forCase(A).read(0)).rows.some((row) => row.data.includes("SYNTHETIC-NEED-ONLY-IN-A")), true);
    assert.equal((await ledger.forCase(B).read(0)).rows.some((row) => row.data.includes("SYNTHETIC-NEED-ONLY-IN-A")), false);
    assert.equal((await ledger.forCase(SHARED_CASE_PARTITION).read(0)).rows.some((row) =>
      row.data.includes("SYNTHETIC-NEED-ONLY-IN-A")), false);

    const listed = await (await call("/campaign/tender-workspaces", { identity: "campaign-operator" })).json();
    assert.deepEqual(listed.workspaces.map((item) => [item.workspace_id, item.storage]),
      [[B, "case-ledger-partition"], [A, "case-ledger-partition"]]);

    const exported = await call(`/campaign/tender-workspaces/${A}/export`, { identity: "campaign-evidence-collector" });
    assert.equal(exported.status, 200);
    const directory = await mkdtemp(join(tmpdir(), "case-export-"));
    try {
      const file = join(directory, "tender.sqlite");
      await writeFile(file, Buffer.from(await exported.arrayBuffer()));
      const db = new DatabaseSync(file, { readOnly: true });
      try {
        assert.deepEqual(db.prepare("SELECT reference FROM cases WHERE reference LIKE 'NEED-%'").all().map((row) => row.reference),
          ["NEED-A-SYNTHETIC"]);
      } finally { db.close(); }
    } finally { await rm(directory, { recursive: true, force: true }); }

    // Release unroutes the tender at once; its id cannot be reused while its partition still exists.
    assert.equal((await call(`/campaign/tender-workspaces/${A}/release`, { identity: "campaign-operator", data: {} })).status, 200);
    assert.equal((await call("/cases/NEED-A-SYNTHETIC", { workspace: A })).status, 404);
    assert.equal((await call("/campaign/tender-workspaces", { identity: "campaign-operator", data: { workspace_id: A } })).status, 409);

    // Retention shreds the released tender's keys; its content is unrecoverable while the hash chain still verifies.
    assert.ok(await ledger.retain(EXPIRY) > 0);
    assert.equal((await ledger.forCase(A).read(0)).rows.length, 0);
    assert.equal((await ledger.evidence(A)).chain.verified, true);
    assert.equal((await call("/cases/NEED-B-SYNTHETIC", { workspace: B })).status, 404, "B also expired at the same instant");
    assert.equal((await call("/cases", { identity: "officer-case-001" })).status, 200, "the shared partition has no expiry");
  });
});

test("a legacy image workspace with tenders migrates into case partitions idempotently", async () => {
  const directory = await mkdtemp(join(tmpdir(), "case-migrate-"));
  try {
    const path = join(directory, "legacy.sqlite");
    const legacy = await openLocalWorkspace(path, initializeWorkspace);
    try {
      await serve(legacy, {}, async (call) => {
        for (const id of [A, B]) {
          assert.equal((await call("/campaign/tender-workspaces", { identity: "campaign-operator", data: { workspace_id: id } })).status, 201);
        }
        assert.equal((await createCase(call, A, "NEED-LEGACY-A-SYNTHETIC", "LEGACY-TENDER-A-NEED")).status, 303);
        assert.equal((await createCase(call, undefined, "NEED-LEGACY-SHARED-SYNTHETIC", "LEGACY-SHARED-NEED")).status, 303);
      });
    } finally { await legacy.close(); }
    const image = await readFile(path);

    const ledger = createMemoryCaseLedger();
    const partitions = partitionsOf(ledger);
    const first = await migrateWorkspaceToCaseLedger(image, partitions, "synthetic-legacy");
    assert.equal(first.shared, "seeded");
    assert.deepEqual(first.tenders.map((tender) => [tender.workspace_id, tender.status]), [[B, "seeded"], [A, "seeded"]]);
    assert.equal(first.legacy_plaintext, "retained-in-append-only-legacy-tables-synthetic-only");
    const again = await migrateWorkspaceToCaseLedger(image, partitions, "synthetic-legacy");
    assert.equal(again.shared, "exists");
    assert.deepEqual(again.tenders.map((tender) => tender.status), ["exists", "exists"]);

    // The shared partition keeps a registry marker, not the tender image, so tender content lives only in its partition.
    assert.equal((await ledger.forCase(SHARED_CASE_PARTITION).read(0)).rows.some((row) => row.data.includes("LEGACY-TENDER-A-NEED")), false);
    assert.equal(await plaintextIn(ledger, A, "LEGACY-TENDER-A-NEED"), false);

    const store = await openCaseLedgerWorkspace(partitions.repository(SHARED_CASE_PARTITION), initializeWorkspace);
    try {
      await serve(store, { tenderWorkspaces: casePartitionedTenders(partitions, initializeWorkspace) }, async (call) => {
        assert.equal((await call("/cases/NEED-LEGACY-A-SYNTHETIC", { workspace: A })).status, 200);
        assert.equal((await call("/cases/NEED-LEGACY-A-SYNTHETIC", { workspace: B })).status, 404);
        assert.equal((await call("/cases/NEED-LEGACY-SHARED-SYNTHETIC")).status, 200);
        assert.equal((await call("/cases/NEED-LEGACY-A-SYNTHETIC")).status, 404);
      });
    } finally { await store.close(); }
  } finally { await rm(directory, { recursive: true, force: true }); }
});

test("image-mode servers refuse a migrated registry marker instead of treating it as an empty image", async () => {
  const ledger = createMemoryCaseLedger();
  const partitions = partitionsOf(ledger);
  await seedCasePartition(partitions.repository(SHARED_CASE_PARTITION), initializeWorkspace, "synthetic-test");
  const store = await openCaseLedgerWorkspace(partitions.repository(SHARED_CASE_PARTITION), initializeWorkspace);
  try {
    await serve(store, { tenderWorkspaces: casePartitionedTenders(partitions, initializeWorkspace) }, async (call) => {
      assert.equal((await call("/campaign/tender-workspaces", { identity: "campaign-operator", data: { workspace_id: A } })).status, 201);
    });
    await serve(store, {}, async (call) => {
      assert.equal((await call("/cases", { workspace: A })).status, 404);
      assert.equal((await call(`/campaign/tender-workspaces/${A}/export`, { identity: "campaign-evidence-collector" })).status, 404);
    });
  } finally { await store.close(); }
});

test("synthetic partition retention is an explicit opt-in and never applies to the shared partition", () => {
  const now = new Date("2026-01-31T12:00:00.000Z");
  assert.equal(syntheticPartitionRetention({}, A, now)({ table: "cases" }), null);
  assert.equal(syntheticPartitionRetention({ CASE_LEDGER_SYNTHETIC_RETENTION_DAYS: "30" }, SHARED_CASE_PARTITION, now)({ table: "cases" }), null);
  assert.equal(syntheticPartitionRetention({ CASE_LEDGER_SYNTHETIC_RETENTION_DAYS: "30" }, A, now)({ table: "cases" }),
    "2026-03-02T12:00:00.000Z");
  assert.throws(() => syntheticPartitionRetention({ CASE_LEDGER_SYNTHETIC_RETENTION_DAYS: "0" }, A, now), /positive whole number/);
});
