import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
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
import {
  CASE_PARTITION_STUB, IncompleteCasePartition, UnknownCasePartition, casePartitionId, casePartitionOf, casePartitionedCases,
  adoptCaseAuthorization, casePartitionsRequired, listCasePartitions, requireCasePartitions, shredCaseAuthorization,
} from "../../src/storage/case-partitions.ts";
import { agentRestriction, linkWorkflow } from "../../src/officer-workspace/agent-assignment.ts";
import { copyCaseSplit, insertNoticeContexts, noticeContextRows, planCaseSplit } from "../../src/storage/case-split.ts";

import { OUTCOME_REGISTER_DATASET, seedReportingSourceRegisters } from "../../src/campaign/fixtures/reporting-registers.ts";
import { sourceRegisterReport } from "../../src/reporting/source-registers.ts";
import { PartitionedReportRefused, partitionedSourceRegisterReport } from "../../src/reporting/partitioned-registers.ts";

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
  try { await run(call, base); }
  finally { server.closeAllConnections(); await new Promise((resolve) => server.close(resolve)); }
}

const createCase = (call, workspace, reference, need = "Synthetic notebooks") => call("/cases", {
  workspace, data: { reference, need, quantity: "3" },
});

// Tender partitions expire at a fixed synthetic instant; the shared partition has no schedule.
function partitionsOf(ledger) {
  return {
    repository: (id) => ledger.forCase(id, id === SHARED_CASE_PARTITION ? undefined : () => EXPIRY),
    shred: (id, rowIds) => ledger.shred(id, rowIds),
  };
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

    // An existing tender partition holding other content is never routed in place of the image's tender.
    const stale = createMemoryCaseLedger();
    await seedCasePartition(partitionsOf(stale).repository(A), (db) => {
      initializeWorkspace(db, { fixtures: false });
      db.prepare("INSERT INTO cases (reference, need, creator, authorized_at_action, created_at) VALUES ('NEED-LEGACY-A-SYNTHETIC', 'STALE-TENDER', 'officer-case-001', 0, '2026-01-01T00:00:00Z')").run();
    }, "synthetic-stale");
    await assert.rejects(migrateWorkspaceToCaseLedger(image, partitionsOf(stale), "synthetic-legacy"), /tender-partition-content-mismatch/);
    assert.equal((await stale.forCase(SHARED_CASE_PARTITION).read(0)).head, null, "shared is not seeded after the refusal");

    const ledger = createMemoryCaseLedger();
    const partitions = partitionsOf(ledger);
    // A run interrupted after the tender partitions were seeded and before shared was seeded completes on retry.
    const crashing = { ...partitions, repository: (id) => id !== SHARED_CASE_PARTITION ? partitions.repository(id)
      : { ...partitions.repository(id), append: async () => { throw new Error("synthetic-interrupted"); } } };
    await assert.rejects(migrateWorkspaceToCaseLedger(image, crashing, "synthetic-legacy"), /synthetic-interrupted/);
    const first = await migrateWorkspaceToCaseLedger(image, partitions, "synthetic-legacy");
    assert.equal(first.shared, "seeded");
    assert.deepEqual(first.tenders.map((tender) => [tender.workspace_id, tender.status]), [[B, "exists"], [A, "exists"]]);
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

const caseKeyed = (db) => db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'").all()
  .map((row) => row.name)
  .filter((table) => db.prepare(`PRAGMA table_info("${table}")`).all()
    .some((column) => ["case_reference", "case_id", "tender_id"].includes(column.name)));

test("the minimal seed creates the schema without any synthetic case, tender or offer fixtures", () => {
  const db = new DatabaseSync(":memory:");
  try {
    initializeWorkspace(db, { fixtures: false });
    assert.equal(db.prepare("SELECT count(*) AS n FROM cases").get().n, 0);
    for (const table of [...caseKeyed(db), "access_people", "access_mock_members"]) {
      assert.equal(db.prepare(`SELECT count(*) AS n FROM "${table}"`).get().n, 0, table);
    }
    // Suppression is persistent even when later callers select the synthetic profile.
    initializeWorkspace(db, "synthetic");
    assert.equal(db.prepare("SELECT count(*) AS n FROM cases").get().n, 0);
    assert.equal(db.prepare("SELECT count(*) AS n FROM synthetic_seed_migrations").get().n, 0);
    db.prepare("INSERT INTO cases VALUES (?, ?, ?, 1, ?)").run("PARTITION-CASE", "Partition content", "planner", "2026-01-01T00:00:00Z");
    initializeWorkspace(db, "test");
    assert.equal(db.prepare("SELECT need FROM cases WHERE reference = ?").get("PARTITION-CASE").need, "Partition content");
  } finally { db.close(); }
});

test("minimal initialization cannot reclassify a seeded workspace", () => {
  const db = new DatabaseSync(":memory:");
  try {
    initializeWorkspace(db, "synthetic");
    const before = db.prepare("SELECT count(*) AS n FROM cases").get().n;
    assert.throws(() => initializeWorkspace(db, { fixtures: false }), /requires the synthetic or test profile/);
    assert.equal(db.prepare("SELECT count(*) AS n FROM cases").get().n, before);
    assert.equal(db.prepare("SELECT profile FROM workspace_data_profile").get().profile, "synthetic");
  } finally { db.close(); }
});

const SPLIT = "NEED-SPLIT-SYNTHETIC";
const KEPT = "NEED-KEPT-SYNTHETIC";

const CLARIFICATION = { [SPLIT]: "6f1c2b0e-0000-4000-8000-00000000c1a1", [KEPT]: "6f1c2b0e-0000-4000-8000-00000000c1a2" };
const REQUEST = { [SPLIT]: "6f1c2b0e-0000-4000-8000-00000000e1a1", [KEPT]: "6f1c2b0e-0000-4000-8000-00000000e1a2" };

async function legacyImageWithCases(edit) {
  const directory = await mkdtemp(join(tmpdir(), "case-split-"));
  try {
    const path = join(directory, "legacy.sqlite");
    const legacy = await openLocalWorkspace(path, initializeWorkspace);
    try {
      await serve(legacy, {}, async (call) => {
        assert.equal((await createCase(call, undefined, SPLIT, "SPLIT-CASE-ONLY-NEED")).status, 303);
        assert.equal((await createCase(call, undefined, KEPT, "KEPT-CASE-NEED")).status, 303);
      });
    } finally { await legacy.close(); }
    if (edit) {
      const db = new DatabaseSync(path);
      try { edit(db); } finally { db.close(); }
    }
    return await readFile(path);
  } finally { await rm(directory, { recursive: true, force: true }); }
}

async function restored(ledger, id, inspect) {
  const store = await openCaseLedgerWorkspace(ledger.forCase(id), () => {});
  try { return await store.run(inspect); } finally { await store.close(); }
}

test("legacy cases migrate one partition per case with a shared stub, an authoritative map and fail-closed routing", async () => {
  const image = await legacyImageWithCases();
  const ledger = createMemoryCaseLedger();
  const partitions = partitionsOf(ledger);
  const split = await migrateWorkspaceToCaseLedger(image, partitions, "synthetic-legacy", { cases: [SPLIT, "SYN-LIMIT-001", "SYN-ESC-001"] });
  assert.equal(split.shared, "seeded");
  const byReference = Object.fromEntries(split.cases.map((item) => [item.case_reference, item]));
  assert.equal(byReference[SPLIT].partition_id, casePartitionId(SPLIT));
  assert.equal(byReference[SPLIT].status, "seeded");
  assert.deepEqual(byReference[SPLIT].unassigned_tables, []);
  assert.equal(byReference[SPLIT].moved.cases, 1);
  assert.equal(byReference[SPLIT].moved.versions, 1);
  // A seeded case keeps its authorisation rows in shared and lists them, rather than silently dropping them.
  assert.ok(byReference["SYN-LIMIT-001"].authorization_tables.includes("access_assignments"));
  assert.ok(byReference["SYN-LIMIT-001"].moved.case_limit_configuration >= 1);
  // Case-independent policy reference data is copied, so the case's limits still resolve a governing policy.
  await restored(ledger, casePartitionId("SYN-LIMIT-001"), (db) => {
    const policy = db.prepare("SELECT policy_version FROM case_limit_configuration WHERE case_reference = ?").get("SYN-LIMIT-001").policy_version;
    assert.ok(db.prepare("SELECT 1 FROM system_limit_policies WHERE policy_version = ?").get(policy));
    assert.deepEqual(db.prepare("SELECT reference FROM cases").all().map((row) => row.reference), ["SYN-LIMIT-001"]);
  });

  // The case partition holds that case only; the shared partition keeps a content-free stub row.
  await restored(ledger, casePartitionId(SPLIT), (db) => {
    assert.deepEqual(db.prepare("SELECT reference, need FROM cases").all().map((row) => ({ ...row })),
      [{ reference: SPLIT, need: "SPLIT-CASE-ONLY-NEED" }]);
    assert.deepEqual(db.prepare("PRAGMA foreign_key_check").all(), []);
  });
  await restored(ledger, SHARED_CASE_PARTITION, (db) => {
    assert.equal(db.prepare("SELECT need FROM cases WHERE reference = ?").get(SPLIT).need, CASE_PARTITION_STUB);
    assert.equal(db.prepare("SELECT count(*) AS n FROM versions WHERE case_reference = ?").get(SPLIT).n, 0);
    assert.equal(db.prepare("SELECT need FROM cases WHERE reference = ?").get(KEPT).need, "KEPT-CASE-NEED");
    assert.deepEqual(db.prepare("PRAGMA foreign_key_check").all(), []);
    assert.equal(casePartitionOf(db, SPLIT).routable, true);
    assert.equal(casePartitionOf(db, KEPT), undefined);
  });
  assert.equal((await ledger.forCase(SHARED_CASE_PARTITION).read(0)).rows.some((row) => row.data.includes("SPLIT-CASE-ONLY-NEED")), false);
  assert.equal(await plaintextIn(ledger, casePartitionId(SPLIT), "SPLIT-CASE-ONLY-NEED"), false);

  // Re-running is idempotent; asking to split another case once shared exists is refused, not half-done.
  const again = await migrateWorkspaceToCaseLedger(image, partitions, "synthetic-legacy", { cases: [SPLIT, "SYN-LIMIT-001", "SYN-ESC-001"] });
  assert.equal(again.shared, "exists");
  assert.deepEqual(again.cases.map((item) => item.status), ["exists", "exists", "exists"]);
  await assert.rejects(migrateWorkspaceToCaseLedger(image, partitions, "synthetic-legacy", { cases: [KEPT] }), /already seeded/);
  await assert.rejects(migrateWorkspaceToCaseLedger(image, partitionsOf(createMemoryCaseLedger()), "s", { cases: ["case-cedar-41"] }),
    /case reference/);
  await assert.rejects(migrateWorkspaceToCaseLedger(image, partitionsOf(createMemoryCaseLedger()), "s", { cases: ["NEED-ABSENT-SYNTHETIC"] }),
    /not in the source workspace/);
  // An operator can make the first shared seed require a partition for every later case.
  const strictLedger = createMemoryCaseLedger();
  await migrateWorkspaceToCaseLedger(image, partitionsOf(strictLedger), "s", { cases: [SPLIT], requirePartitions: true });
  await restored(strictLedger, SHARED_CASE_PARTITION, (db) => assert.equal(casePartitionsRequired(db), true));
  await restored(ledger, SHARED_CASE_PARTITION, (db) => assert.equal(casePartitionsRequired(db), false));

  const shared = await openCaseLedgerWorkspace(partitions.repository(SHARED_CASE_PARTITION), initializeWorkspace);
  try {
    // Reopening shared re-runs initialisation; it must not back-fill a moved seeded case.
    assert.equal(await shared.run((db) => db.prepare("SELECT count(*) AS n FROM versions WHERE case_reference = ?").get("SYN-ESC-001").n), 0);
    const cases = casePartitionedCases(partitions);
    assert.equal((await cases.partitionOf(shared, SPLIT)).partition_id, casePartitionId(SPLIT));
    const routed = cases.store(shared, SPLIT);
    assert.equal(await routed.run((db) => db.prepare("SELECT need FROM cases").get().need), "SPLIT-CASE-ONLY-NEED");
    await routed.run((db) => { db.prepare("UPDATE cases SET need = ? WHERE reference = ?").run("SPLIT-CASE-EDITED", SPLIT); });
    await restored(ledger, casePartitionId(SPLIT), (db) => assert.equal(db.prepare("SELECT need FROM cases").get().need, "SPLIT-CASE-EDITED"));
    await assert.rejects(cases.store(shared, KEPT).run(() => 1), UnknownCasePartition);
    // Any shared-store writer (journal recovery, adapters, handlers) is refused case data for a mapped case at the
    // storage layer, while shared authorisation for it stays writable.
    await assert.rejects(shared.commit((db) => db.prepare("INSERT INTO case_limit_configuration VALUES (?, ?)").run(SPLIT, "policy-limits-v3")),
      /case-partition-not-routed/);
    await assert.rejects(shared.commit((db) => db.prepare("UPDATE cases SET need = ? WHERE reference = ?").run("LEAKED-NEED", SPLIT)),
      /case-partition-not-routed/);
    await shared.commit((db) => db.prepare(`INSERT INTO access_assignments (subject, organisation, case_id, action, status, granted_by)
      VALUES ('officer-case-002', 'synthetic-authority', ?, 'view', 'active', 'synthetic-test')`).run(SPLIT));
    if (byReference["SYN-LIMIT-001"].unassigned_tables.length) {
      await assert.rejects(cases.store(shared, "SYN-LIMIT-001").run(() => 1), IncompleteCasePartition);
    }

    // The shared server refuses a partitioned case until a route is integrated, instead of serving its stub.
    await serve(shared, { tenderWorkspaces: casePartitionedTenders(partitions, initializeWorkspace) }, async (call) => {
      const refused = await call(`/cases/${SPLIT}`);
      assert.equal(refused.status, 409);
      assert.equal((await refused.json()).status, "case-partition-not-routed");
      assert.equal((await call(`/cases/${KEPT}`)).status, 200);
    });

    // Release unroutes at once; retention then shreds the case partition's keys while its chain still verifies.
    assert.equal(await shared.run((root) => cases.release(root, SPLIT)), true);
    await assert.rejects(routed.run(() => 1), UnknownCasePartition);
    assert.ok(await ledger.retain(EXPIRY) > 0);
    assert.equal((await ledger.forCase(casePartitionId(SPLIT)).read(0)).rows.length, 0);
    assert.equal((await ledger.evidence(casePartitionId(SPLIT))).chain.verified, true);
  } finally { await shared.close(); }
});

test("a new case partition starts minimal and an existing unsplit case cannot be given an empty partition", async () => {
  const ledger = createMemoryCaseLedger();
  const partitions = partitionsOf(ledger);
  await seedCasePartition(partitions.repository(SHARED_CASE_PARTITION), initializeWorkspace, "synthetic-test");
  const shared = await openCaseLedgerWorkspace(partitions.repository(SHARED_CASE_PARTITION), initializeWorkspace);
  try {
    const cases = casePartitionedCases(partitions);
    const create = (reference) => shared.run((root) => cases.create(root, reference, "officer-case-001"));
    assert.equal(await create("NEED-NEW-SYNTHETIC"), "created");
    assert.equal(await create("NEED-NEW-SYNTHETIC"), "exists");
    assert.equal(await create("SYN-LIMIT-001"), "unsplit-case");
    assert.equal(await create("lower-case"), "invalid");
    // A partition seeded before its shared map commit was lost is registered on retry, not orphaned.
    await assert.rejects(shared.run(async (root) => {
      await cases.create(root, "NEED-LOST-SYNTHETIC", "officer-case-001");
      throw new Error("lost map commit");
    }), /lost map commit/);
    assert.equal(await shared.run((root) => casePartitionOf(root, "NEED-LOST-SYNTHETIC")), undefined);
    assert.equal(await create("NEED-LOST-SYNTHETIC"), "created");
    assert.equal(await shared.run((root) => casePartitionOf(root, "NEED-LOST-SYNTHETIC").routable), true);
    // Case content is written and verified in the partition before the map is published; a retry completes it.
    const content = (db) => db.prepare("INSERT OR IGNORE INTO cases VALUES ('NEED-CONTENT-SYNTHETIC', 'content need', 'officer-case-001', 1, '2026-01-01T00:00:00.000Z')").run();
    const verify = (db) => Boolean(db.prepare("SELECT 1 FROM cases WHERE reference = 'NEED-CONTENT-SYNTHETIC'").get());
    await assert.rejects(shared.run(async (root) => {
      await cases.create(root, "NEED-CONTENT-SYNTHETIC", "officer-case-001");
      throw new Error("lost map commit");
    }), /lost map commit/);
    await assert.rejects(shared.run((root) => cases.create(root, "NEED-CONTENT-SYNTHETIC", "officer-case-001", { content: () => {}, verify })),
      /case-partition-content-unverified/);
    assert.equal(await shared.run((root) => casePartitionOf(root, "NEED-CONTENT-SYNTHETIC")), undefined);
    assert.equal(await shared.run((root) => cases.create(root, "NEED-CONTENT-SYNTHETIC", "officer-case-001", { content, verify })), "created");
    await restored(ledger, casePartitionId("NEED-CONTENT-SYNTHETIC"), (db) => assert.equal(verify(db), true));
    await restored(ledger, casePartitionId("NEED-NEW-SYNTHETIC"), (db) => {
      assert.equal(db.prepare("SELECT count(*) AS n FROM cases").get().n, 0);
      for (const table of caseKeyed(db)) assert.equal(db.prepare(`SELECT count(*) AS n FROM "${table}"`).get().n, 0, table);
      assert.ok(db.prepare("SELECT count(*) AS n FROM system_limit_policies").get().n > 0);
    });
    await cases.store(shared, "NEED-NEW-SYNTHETIC").run((db) => {
      initializeWorkspace(db, "synthetic");
      assert.equal(db.prepare("SELECT count(*) AS n FROM cases").get().n, 0);
      assert.equal(db.prepare("SELECT count(*) AS n FROM synthetic_seed_migrations").get().n, 0);
    });
    await shared.run((root) => {
      assert.equal(root.prepare("SELECT need FROM cases WHERE reference = ?").get("NEED-NEW-SYNTHETIC").need, CASE_PARTITION_STUB);
      assert.deepEqual(listCasePartitions(root).map((item) => [item.case_reference, item.status, item.routable]),
        [["NEED-CONTENT-SYNTHETIC", "active", true], ["NEED-LOST-SYNTHETIC", "active", true], ["NEED-NEW-SYNTHETIC", "active", true]]);
    });
  } finally { await shared.close(); }
});

test("the shared server refuses a partitioned case named only in a form, JSON or multipart body, then replays others", async () => {
  const ledger = createMemoryCaseLedger();
  const partitions = partitionsOf(ledger);
  await seedCasePartition(partitions.repository(SHARED_CASE_PARTITION), initializeWorkspace, "synthetic-test");
  const shared = await openCaseLedgerWorkspace(partitions.repository(SHARED_CASE_PARTITION), initializeWorkspace);
  const MAPPED = "NEED-BODY-SYNTHETIC";
  try {
    assert.equal(await shared.run((root) => casePartitionedCases(partitions).create(root, MAPPED, "officer-case-001")), "created");
    await serve(shared, {}, async (call, base) => {
      for (const path of ["/measurement/effort", "/measurement/observed-effort", "/review-applications",
        "/review-applications/coverage", "/evidence-delivery/requests"]) {
        const refused = await call(path, { data: { case_reference: MAPPED, minutes: "5" } });
        assert.equal(refused.status, 409, path);
        assert.deepEqual(await refused.json(), { status: "case-partition-not-routed", case_reference: MAPPED });
      }
      const post = (body, type) => fetch(`${base}/review-applications`, {
        method: "POST", redirect: "manual", body,
        headers: { authorization: "Bearer officer-case-001", "content-type": type },
      });
      assert.equal((await post(JSON.stringify({ application: { case: MAPPED } }), "application/json")).status, 409);
      const escaped = `{"case":"${MAPPED.replace(/-/g, "\\u002d").replace("N", "\\u004E")}"}`;
      assert.equal(JSON.parse(escaped).case, MAPPED);
      assert.equal((await post(escaped, "application/json; charset=utf-8")).status, 409);
      const malformed = await post(`{"case":"${MAPPED.slice(0, 4)}\\u00`, "application/json");
      assert.equal(malformed.status, 400);
      assert.equal((await malformed.json()).status, "case-partition-body-unparseable");
      assert.equal((await post("case_reference=%E0%A4%A", "application/x-www-form-urlencoded")).status, 400);
      const multipart = new FormData();
      multipart.set("case_reference", MAPPED);
      assert.equal((await fetch(`${base}/evidence-delivery/requests`, {
        method: "POST", redirect: "manual", body: multipart, headers: { authorization: "Bearer officer-case-001" },
      })).status, 409);
      // An unmapped case still reaches its handler with the body intact.
      const created = await createCase(call, undefined, "NEED-UNMAPPED-SYNTHETIC", "BODY-REPLAYED-NEED");
      assert.ok(created.status < 400, `case creation failed with ${created.status}`);
      assert.equal(await shared.run((root) => root.prepare("SELECT need FROM cases WHERE reference = ?")
        .get("NEED-UNMAPPED-SYNTHETIC")?.need), "BODY-REPLAYED-NEED");
    });
  } finally { await shared.close(); }
});

test("once partitions are required, shared accepts only partition stubs and the officer server refuses shared case creation", async () => {
  const ledger = createMemoryCaseLedger();
  const partitions = partitionsOf(ledger);
  await seedCasePartition(partitions.repository(SHARED_CASE_PARTITION), initializeWorkspace, "synthetic-test");
  const shared = await openCaseLedgerWorkspace(partitions.repository(SHARED_CASE_PARTITION), initializeWorkspace);
  try {
    assert.equal(await shared.run((db) => casePartitionsRequired(db)), false);
    assert.equal((await shared.commit((db) => requireCasePartitions(db, "synthetic-operator"))).output, true);
    assert.equal((await shared.commit((db) => requireCasePartitions(db, "synthetic-operator"))).output, false);
    assert.equal(await shared.run((db) => casePartitionsRequired(db)), true);
    await assert.rejects(shared.commit((db) => db.prepare("INSERT INTO cases VALUES (?, 'unpartitioned', 'x', 1, ?)")
      .run("NEED-SHARED-SYNTHETIC", new Date().toISOString())), /case-partition-required/);
    await serve(shared, {}, async (call) => {
      const refused = await createCase(call, undefined, "NEED-SHARED-SYNTHETIC");
      assert.equal(refused.status, 409);
    });
    assert.equal(await shared.run((root) => casePartitionedCases(partitions).create(root, "NEED-OWN-SYNTHETIC", "officer-case-001")), "created");
    // The requirement survives a restore from the ledger.
    await restored(ledger, SHARED_CASE_PARTITION, (db) => {
      assert.equal(casePartitionsRequired(db), true);
      assert.throws(() => db.prepare("INSERT INTO cases VALUES ('NEED-X-SYNTHETIC', 'n', 'x', 1, 'now')").run(), /case-partition-required/);
    });
  } finally { await shared.close(); }
});

test("a released case's shared authorization rows are deleted and every key that encrypted them is shredded", async () => {
  const ledger = createMemoryCaseLedger();
  const partitions = partitionsOf(ledger);
  const SHREDDED = "NEED-SHRED-SYNTHETIC";
  const KEPT_AUTH = "NEED-KEPT-SYNTHETIC";
  await seedCasePartition(partitions.repository(SHARED_CASE_PARTITION), initializeWorkspace, "synthetic-test");
  const shared = await openCaseLedgerWorkspace(partitions.repository(SHARED_CASE_PARTITION), initializeWorkspace);
  try {
    const cases = casePartitionedCases(partitions);
    assert.equal(await shared.run((root) => cases.create(root, SHREDDED, "officer-case-001")), "created");
    assert.equal(await shared.run((root) => cases.create(root, KEPT_AUTH, "officer-case-001")), "created");
    await shared.run((root) => {
      root.prepare("INSERT INTO access_assignments VALUES ('officer-shred', 'org-shred', ?, 'read', 'active', 'synthetic')").run(SHREDDED);
      root.prepare("INSERT INTO negotiation_case_access VALUES (?, 'officer-shred', 'buyer')").run(SHREDDED);
      root.prepare("INSERT INTO case_agent_assignments VALUES (?, 'off', 'manual', 'Synthetic', 'officer-shred', ?)")
        .run(SHREDDED, new Date().toISOString());
      root.prepare("INSERT INTO case_agent_assignments VALUES (?, 'assisted', 'manual', 'Synthetic', 'officer-kept', ?)")
        .run(KEPT_AUTH, new Date().toISOString());
      root.prepare("INSERT INTO case_workflow_links VALUES ('WORKFLOW-SHRED', ?, 'Synthetic', 'officer-shred', ?)")
        .run(SHREDDED, new Date().toISOString());
      // Per-case reporting grants are shared authorisation rows; wildcard grants name no case and stay.
      root.prepare("INSERT INTO workspace_case_permissions VALUES ('reporter-shred', ?, 'report', 'active')").run(SHREDDED);
      root.prepare("UPDATE workspace_case_permissions SET status = 'revoked' WHERE case_reference = ?").run(SHREDDED);
      root.prepare("INSERT OR IGNORE INTO workspace_case_permissions VALUES ('reporter-all', '*', 'report', 'active')").run();
    });
    // Rewriting a row adds another key for the same row; every version's key must go.
    await shared.run((root) => root.prepare("UPDATE access_assignments SET status = 'revoked' WHERE case_id = ?").run(SHREDDED));
    await shared.run((root) => root.prepare("INSERT INTO access_assignments VALUES ('officer-kept', 'org-kept', 'KEPT-CASE', 'read', 'active', 'synthetic')").run());
    const now = new Date().toISOString();
    const dueBefore = await ledger.expiredKeys(now);

    const erasedCases = [];
    const journal = { async eraseCase(reference) { erasedCases.push(reference); return 1; } };
    await assert.rejects(shredCaseAuthorization(shared, partitions, SHREDDED, journal), /released/);
    assert.deepEqual(erasedCases, []);
    assert.equal(await shared.run((root) => cases.release(root, SHREDDED)), true);
    const shredded = await shredCaseAuthorization(shared, partitions, SHREDDED, journal);
    assert.deepEqual(erasedCases, [SHREDDED]);
    assert.equal(shredded.journal_keys_erased, 1);
    assert.deepEqual(shredded.tables.sort(), ["access_assignments", "case_agent_assignments", "case_workflow_links",
      "negotiation_case_access", "workspace_case_permissions"]);
    assert.equal(shredded.rows_deleted, 5);
    // Five live rows, each with its committed versions' keys (the grant's insert and revocation share one commit)
    // and its deletion key.
    assert.equal(shredded.keys_requested, 11);
    await shared.run((root) => {
      assert.equal(root.prepare("SELECT count(*) AS n FROM access_assignments WHERE case_id = ?").get(SHREDDED).n, 0);
      assert.equal(root.prepare("SELECT count(*) AS n FROM negotiation_case_access WHERE case_reference = ?").get(SHREDDED).n, 0);
      assert.equal(root.prepare("SELECT count(*) AS n FROM case_agent_assignments WHERE case_reference = ?").get(SHREDDED).n, 0);
      assert.equal(root.prepare("SELECT count(*) AS n FROM case_workflow_links WHERE case_reference = ?").get(SHREDDED).n, 0);
      assert.equal(root.prepare("SELECT count(*) AS n FROM case_agent_assignments WHERE case_reference = ?").get(KEPT_AUTH).n, 1);
      assert.equal(root.prepare("SELECT count(*) AS n FROM access_assignments WHERE case_id = 'KEPT-CASE'").get().n, 1);
      assert.equal(root.prepare("SELECT count(*) AS n FROM workspace_case_permissions WHERE case_reference = ?").get(SHREDDED).n, 0);
      assert.equal(root.prepare("SELECT count(*) AS n FROM workspace_case_permissions WHERE identity = 'reporter-all' AND case_reference = '*'").get().n, 1);
    });
    // Requested shreds are due for the retention job, which alone may delete keys.
    assert.equal(await ledger.expiredKeys(now), dueBefore + 11);
    assert.equal(await ledger.retain(now), dueBefore + 11);
    assert.equal(await ledger.expiredKeys(now), 0);

    // Re-running is idempotent and finds no keys left; the kept case's rows still read.
    const again = await shredCaseAuthorization(shared, partitions, SHREDDED, null);
    assert.equal(again.journal_keys_erased, null);
    assert.equal(again.rows_deleted, 0);
    assert.equal(again.keys_requested, 0);
    await restored(ledger, SHARED_CASE_PARTITION, (db) => {
      assert.equal(db.prepare("SELECT count(*) AS n FROM access_assignments WHERE case_id = 'KEPT-CASE'").get().n, 1);
      assert.equal(db.prepare("SELECT count(*) AS n FROM case_agent_assignments WHERE case_reference = ?").get(KEPT_AUTH).n, 1);
      assert.equal(casePartitionOf(db, SHREDDED).status, "released");
    });
  } finally { await shared.close(); }
});

test("one reconciler per store recovers each located call into its own store and leaves unlocated calls sealed", async () => {
  const { bindJournalToStore, reconcileInferenceCallJournalByStore, sqliteCallJournal } =
    await import("../../src/agent-runtime/call-journal.ts");
  const { recordInferenceCall } = await import("../../src/agent-runtime/runtime.ts");
  const ledger = createMemoryCaseLedger();
  const partitions = { repository: (id) => ledger.forCase(id) };
  await seedCasePartition(partitions.repository(SHARED_CASE_PARTITION), initializeWorkspace, "journal-test");
  const shared = await openCaseLedgerWorkspace(partitions.repository(SHARED_CASE_PARTITION), initializeWorkspace);
  const cases = casePartitionedCases(partitions);
  const tenders = casePartitionedTenders(partitions, initializeWorkspace);
  const journal = sqliteCallJournal(":memory:", "active-instance");
  const referenceA = "JOURNAL-A-SYNTHETIC", referenceB = "JOURNAL-B-SYNTHETIC";
  const tender = "TENDER-JOURNAL-SYNTHETIC";
  const startTime = "2026-01-01T00:00:00.000Z";
  const model = { provider: "fake", deployment: "synthetic", modelName: "synthetic", modelVersion: "1", endpointHost: "fake.invalid" };
  const call = (reference) => ({
    callId: randomUUID(), runId: randomUUID(), caseReference: reference, agentId: "journal-test",
    agentVersion: "journal-test@1", model, startedAt: startTime,
  });
  const inCase = (reference) => bindJournalToStore(journal, { kind: "case-partition", partitionId: `case_${reference}` });
  const stores = {
    tender: (id) => tenders.store(shared, id),
    casePartition: (reference) => cases.store(shared, reference),
  };
  const recorded = (store) => store.run((db) => db.prepare(
    "SELECT case_reference, outcome, recovery_reason FROM inference_calls").all().map((row) => ({ ...row })));
  try {
    for (const reference of [referenceA, referenceB]) {
      assert.equal(await shared.run((db) => cases.create(db, reference, "synthetic-officer")), "created");
      await cases.store(shared, reference).run((db) =>
        db.prepare("INSERT INTO cases VALUES (?, ?, ?, 1, ?)").run(reference, "Synthetic need", "synthetic-officer", startTime));
    }
    assert.equal(await shared.run((db) => tenders.create(db, tender, "synthetic-officer")), "created");
    await tenders.store(shared, tender).run((db) =>
      db.prepare("INSERT INTO cases VALUES (?, ?, ?, 1, ?)").run(referenceB, "Synthetic need", "synthetic-officer", startTime));
    const answered = call(referenceA), interrupted = call(referenceB), inTender = call(referenceB), unlocated = call(referenceA);
    await inCase(referenceA).begin(answered);
    await journal.settle({ callId: answered.callId, caseReference: referenceA }, {
      outcome: "answered", servedModel: "synthetic-model", usage: { inputTokens: 2, outputTokens: 3 }, completedAt: startTime,
    });
    await cases.store(shared, referenceA).run((db) => recordInferenceCall(db, {
      ...answered, outcome: "answered", servedModel: "synthetic-model",
      usage: { inputTokens: 2, outputTokens: 3 }, completedAt: startTime,
    }));
    await inCase(referenceB).begin(interrupted);
    // The tender's case reference collides with a mapped case; only its sealed locator says where it ran.
    await bindJournalToStore(journal, { kind: "tender-partition", workspaceId: tender }).begin(inTender);
    await journal.begin(unlocated);

    const options = { now: () => Date.parse(startTime) + 60_000 };
    await reconcileInferenceCallJournalByStore(shared, journal, stores, options);
    assert.equal((await journal.open(referenceA, 10)).length + (await journal.open(referenceB, 10)).length, 4,
      "every partition call waits for the lease, this instance's included");

    options.now = () => Date.parse(startTime) + 16 * 60_000;
    const results = await reconcileInferenceCallJournalByStore(shared, journal, stores, options);
    // Each store reads only the cases it holds, so the unlocated call is reported by every store holding its case.
    assert.deepEqual(results.map(({ store, unrouted }) => [store.kind, unrouted]).sort(),
      [["case-partition", 0], ["case-partition", 1], ["shared", 1], ["tender-partition", 0]]);
    assert.deepEqual(await recorded(cases.store(shared, referenceA)),
      [{ case_reference: referenceA, outcome: "answered", recovery_reason: null }]);
    assert.deepEqual((await recorded(cases.store(shared, referenceB))).map((row) => row.case_reference), [referenceB]);
    assert.deepEqual((await recorded(tenders.store(shared, tender))).map((row) => row.case_reference), [referenceB]);
    assert.deepEqual(await recorded(shared), []);
    assert.deepEqual((await journal.open(referenceA, 10)).map((item) => item.callId), [unlocated.callId]);
    assert.deepEqual(await journal.open(referenceB, 10), []);
  } finally {
    await journal.close();
    await shared.close();
  }
});

test("partitioned observed-effort retention refuses to delete without a key-shred backend", async () => {
  const { applyPartitionedObservedEffortRetention } = await import("../../src/officer-workspace/effort.ts");
  const ledger = createMemoryCaseLedger();
  const partitions = { repository: (id) => ledger.forCase(id) };
  await seedCasePartition(partitions.repository(SHARED_CASE_PARTITION), initializeWorkspace, "effort-retention-test");
  const shared = await openCaseLedgerWorkspace(partitions.repository(SHARED_CASE_PARTITION), initializeWorkspace);
  const cases = casePartitionedCases(partitions);
  const reference = "EFFORT-NO-SHRED-SYNTHETIC";
  try {
    assert.equal(await shared.run((db) => cases.create(db, reference, "synthetic-officer")), "created");
    await cases.store(shared, reference).run((db) => db.prepare(`INSERT INTO observed_effort
      (id, case_reference, subject, actor, activity, active_seconds, recorded_at)
      VALUES ('expired-event', ?, 'buyer', 'synthetic', 'case-review', 10, '2024-01-01T00:00:00.000Z')`).run(reference));
    await assert.rejects(applyPartitionedObservedEffortRetention(shared, cases, partitions, new Date("2026-01-01T00:00:00.000Z")),
      /cannot shred/i);
    assert.equal(await cases.store(shared, reference).run((db) => db.prepare("SELECT COUNT(*) AS n FROM observed_effort").get().n), 1);
  } finally { await shared.close(); }
});

test("shared case-ledger retention also requires recoverable key shredding", async () => {
  const { applyLedgerObservedEffortRetention } = await import("../../src/officer-workspace/effort.ts");
  const { ledgerRowIdsWhere } = await import("../../src/storage/ledger-store.ts");
  const ledger = createMemoryCaseLedger();
  const partitions = { repository: (id) => ledger.forCase(id), shred: (id, rowIds) => ledger.shred(id, rowIds) };
  await seedCasePartition(partitions.repository(SHARED_CASE_PARTITION), initializeWorkspace, "effort-retention-test");
  const shared = await openCaseLedgerWorkspace(partitions.repository(SHARED_CASE_PARTITION), initializeWorkspace);
  const now = new Date("2026-01-01T00:00:00.000Z");
  try {
    const rowId = await shared.run((db) => {
      db.prepare(`INSERT INTO observed_effort
        (id, case_reference, subject, actor, activity, active_seconds, recorded_at)
        VALUES ('shared-expired', 'SYN-LIMIT-001', 'buyer', 'synthetic', 'case-review', 10, '2024-01-01T00:00:00.000Z')`).run();
      return ledgerRowIdsWhere(db, "observed_effort", "id = ?", "shared-expired")[0];
    });
    await assert.rejects(applyLedgerObservedEffortRetention(shared, { repository: partitions.repository }, SHARED_CASE_PARTITION, now),
      /cannot shred/i);
    assert.equal(await shared.run((db) => db.prepare("SELECT COUNT(*) AS n FROM observed_effort").get().n), 1);
    await applyLedgerObservedEffortRetention(shared, partitions, SHARED_CASE_PARTITION, now);
    await ledger.retain(now.toISOString());
    assert.equal(await ledger.shred(SHARED_CASE_PARTITION, [rowId]), 0);
    assert.equal(await shared.run((db) => db.prepare("SELECT COUNT(*) AS n FROM observed_effort").get().n), 0);
  } finally { await shared.close(); }
});

test("partitioned observed-effort shredding survives a failed request and forbids event ID reuse", async () => {
  const { applyPartitionedObservedEffortRetention } = await import("../../src/officer-workspace/effort.ts");
  const { ledgerRowIdsWhere } = await import("../../src/storage/ledger-store.ts");
  const ledger = createMemoryCaseLedger();
  let outage = "before";
  const partitions = {
    repository: (id) => ledger.forCase(id),
    async shred(id, rowIds) {
      if (outage === "before") throw new Error("synthetic shred outage");
      const count = await ledger.shred(id, rowIds);
      if (outage === "after") throw new Error("synthetic lost shred response");
      return count;
    },
  };
  await seedCasePartition(partitions.repository(SHARED_CASE_PARTITION), initializeWorkspace, "effort-retention-test");
  const shared = await openCaseLedgerWorkspace(partitions.repository(SHARED_CASE_PARTITION), initializeWorkspace);
  const cases = casePartitionedCases(partitions);
  const reference = "EFFORT-RETRY-SYNTHETIC";
  const event = "11111111-1111-4111-8111-111111111111";
  const now = new Date("2026-01-01T00:00:00.000Z");
  try {
    assert.equal(await shared.run((db) => cases.create(db, reference, "synthetic-officer")), "created");
    const rowId = await cases.store(shared, reference).run((db) => {
      db.prepare(`INSERT INTO observed_effort
        (id, case_reference, subject, actor, activity, active_seconds, recorded_at)
        VALUES (?, ?, 'buyer', 'synthetic', 'case-review', 10, '2024-01-01T00:00:00.000Z')`).run(event, reference);
      return ledgerRowIdsWhere(db, "observed_effort", "id = ?", event)[0];
    });
    await assert.rejects(applyPartitionedObservedEffortRetention(shared, cases, partitions, now), AggregateError);
    assert.equal(await cases.store(shared, reference).run((db) => db.prepare("SELECT COUNT(*) AS n FROM observed_effort").get().n), 0);
    await assert.rejects(cases.store(shared, reference).run((db) => db.prepare(`INSERT INTO observed_effort
      (id, case_reference, subject, actor, activity, active_seconds, recorded_at)
      VALUES (?, ?, 'buyer', 'synthetic', 'case-review', 10, '2026-01-01T00:00:00.000Z')`).run(event, reference)),
    /event-id-retired/);
    outage = "after";
    await assert.rejects(applyPartitionedObservedEffortRetention(shared, cases, partitions, now), AggregateError);
    outage = undefined;
    await applyPartitionedObservedEffortRetention(shared, cases, partitions, now);
    assert.ok(await ledger.expiredKeys(now.toISOString()) > 0);
    await ledger.retain(now.toISOString());
    assert.equal(await ledger.shred(casePartitionId(reference), [rowId]), 0);
    await assert.rejects(cases.store(shared, reference).run((db) => db.prepare(`INSERT INTO observed_effort
      (id, case_reference, subject, actor, activity, active_seconds, recorded_at)
      VALUES (?, ?, 'buyer', 'synthetic', 'case-review', 10, '2026-01-01T00:00:00.000Z')`).run(event, reference)),
    /event-id-retired/);
  } finally { await shared.close(); }
});

test("overlapping retention workers cannot shred a newer observation", async () => {
  const { applyCaseObservedEffortRetention } = await import("../../src/officer-workspace/effort.ts");
  const ledger = createMemoryCaseLedger();
  let releaseFirst, enteredFirst;
  const firstEntered = new Promise((resolve) => { enteredFirst = resolve; });
  const firstReleased = new Promise((resolve) => { releaseFirst = resolve; });
  let requests = 0;
  const partitions = {
    repository: (id) => ledger.forCase(id),
    async shred(id, rowIds) {
      if (++requests === 1) { enteredFirst(); await firstReleased; }
      return ledger.shred(id, rowIds);
    },
  };
  await seedCasePartition(partitions.repository(SHARED_CASE_PARTITION), initializeWorkspace, "effort-retention-test");
  const shared = await openCaseLedgerWorkspace(partitions.repository(SHARED_CASE_PARTITION), initializeWorkspace);
  const cases = casePartitionedCases(partitions);
  const reference = "EFFORT-RACE-SYNTHETIC";
  const otherCase = "EFFORT-OTHER-SYNTHETIC";
  const oldId = "11111111-1111-4111-8111-111111111111";
  const newId = "22222222-2222-4222-8222-222222222222";
  const now = new Date("2026-01-01T00:00:00.000Z");
  const insert = (db, id, date, caseReference = reference) => db.prepare(`INSERT INTO observed_effort
    (id, case_reference, subject, actor, activity, active_seconds, recorded_at)
    VALUES (?, ?, 'buyer', 'synthetic', 'case-review', 10, ?)`).run(id, caseReference, date);
  let first;
  try {
    assert.equal(await shared.run((db) => cases.create(db, reference, "synthetic-officer")), "created");
    assert.equal(await shared.run((db) => cases.create(db, otherCase, "synthetic-officer")), "created");
    await cases.store(shared, reference).run((db) => insert(db, oldId, "2024-01-01T00:00:00.000Z"));
    await cases.store(shared, otherCase).run((db) => insert(db, oldId, now.toISOString(), otherCase));
    first = applyCaseObservedEffortRetention(shared, cases, partitions, reference, now);
    await Promise.race([firstEntered, first]);
    await applyCaseObservedEffortRetention(shared, cases, partitions, reference, now);
    await assert.rejects(cases.store(shared, reference).run((db) => insert(db, oldId, now.toISOString())), /event-id-retired/);
    await cases.store(shared, reference).run((db) => insert(db, newId, now.toISOString()));
    releaseFirst();
    await first;
    await ledger.retain(now.toISOString());
    assert.deepEqual(await cases.store(shared, reference).run((db) =>
      db.prepare("SELECT id FROM observed_effort").all().map((row) => row.id)), [newId]);
    assert.deepEqual(await cases.store(shared, otherCase).run((db) =>
      db.prepare("SELECT id FROM observed_effort").all().map((row) => row.id)), [oldId]);
  } finally {
    releaseFirst();
    if (first) await first;
    await shared.close();
  }
});

test("observed-effort retention visits each active case partition even if another is unavailable", async () => {
  const { applyPartitionedObservedEffortRetention } = await import("../../src/officer-workspace/effort.ts");
  assert.equal(typeof applyPartitionedObservedEffortRetention, "function");
  const ledger = createMemoryCaseLedger();
  const partitions = { repository: (id) => ledger.forCase(id), shred: (id, rowIds) => ledger.shred(id, rowIds) };
  await seedCasePartition(partitions.repository(SHARED_CASE_PARTITION), initializeWorkspace, "effort-retention-test");
  const shared = await openCaseLedgerWorkspace(partitions.repository(SHARED_CASE_PARTITION), initializeWorkspace);
  const cases = casePartitionedCases(partitions);
  const references = ["EFFORT-A-SYNTHETIC", "EFFORT-B-SYNTHETIC"];
  try {
    for (const reference of references) {
      assert.equal(await shared.run((db) => cases.create(db, reference, "synthetic-officer")), "created");
      await cases.store(shared, reference).run((db) => {
        const insert = db.prepare(`INSERT INTO observed_effort
          (id, case_reference, subject, actor, activity, active_seconds, recorded_at) VALUES (?, ?, 'buyer', 'synthetic', 'case-review', 10, ?)`);
        insert.run(`expired-${reference}`, reference, "2024-01-01T00:00:00.000Z");
        insert.run(`current-${reference}`, reference, "2025-12-01T00:00:00.000Z");
      });
    }
    await shared.run((db) => db.prepare("UPDATE case_partition_map SET unassigned_tables = ? WHERE case_reference = ?")
      .run(JSON.stringify(["unassigned_case_records"]), references[0]));
    const now = new Date("2026-01-01T00:00:00.000Z");
    await assert.rejects(applyPartitionedObservedEffortRetention(shared, cases, partitions, now), AggregateError);
    assert.deepEqual(await cases.store(shared, references[1]).run((db) =>
      db.prepare("SELECT id FROM observed_effort ORDER BY id").all().map((row) => row.id)), [`current-${references[1]}`]);
    await shared.run((db) => db.prepare("UPDATE case_partition_map SET unassigned_tables = '[]' WHERE case_reference = ?")
      .run(references[0]));
    await applyPartitionedObservedEffortRetention(shared, cases, partitions, now);
    for (const reference of references) {
      assert.deepEqual(await cases.store(shared, reference).run((db) =>
        db.prepare("SELECT id FROM observed_effort ORDER BY id").all().map((row) => row.id)), [`current-${reference}`]);
    }
  } finally { await shared.close(); }
});


test("a legacy split moves clarification recipients with their clarification and fails closed on undeclared references", async () => {
  const clarify = (db, reference) => {
    db.prepare(`INSERT INTO common_clarifications (id, case_reference, question_id, text, actor, created_at, case_limits_version,
      policy_version, policy_source) VALUES (?, ?, 'q-1', 'Synthetic answer', 'officer-case-001', '2026-01-01T00:00:00Z', 'v1', 'p1', 'synthetic')`)
      .run(CLARIFICATION[reference], reference);
    db.prepare("INSERT INTO clarification_recipients VALUES (?, 'supplier-org-a'), (?, 'supplier-org-b')")
      .run(CLARIFICATION[reference], CLARIFICATION[reference]);
  };
  const deliver = (db, reference) => {
    db.prepare(`INSERT INTO evidence_delivery_requests (request_id, case_id, applicant_org, kind, review_reference, contested_decision,
      received_on, due_on, deadline_basis, deadline_policy, registered_by, registered_at) VALUES (?, ?, 'supplier-org-a', 'review',
      'R-1', 'award', '2026-01-01', '2026-01-15', 'synthetic', 'synthetic', 'officer-case-001', '2026-01-01T00:00:00Z')`)
      .run(REQUEST[reference], reference);
    for (const id of [1, 2].map((n) => n + (reference === SPLIT ? 0 : 10))) {
      db.prepare(`INSERT INTO evidence_delivery_events VALUES (?, ?, NULL, 'officer-case-001', 'registered', NULL, '{}',
        '2026-01-01T00:00:00Z', '', 'synthetic')`).run(id, REQUEST[reference]);
    }
  };
  const ledger = createMemoryCaseLedger();
  const [moved] = (await migrateWorkspaceToCaseLedger(await legacyImageWithCases((db) => {
    clarify(db, SPLIT); clarify(db, KEPT); deliver(db, SPLIT); deliver(db, KEPT);
  }), partitionsOf(ledger), "synthetic-legacy", { cases: [SPLIT] })).cases;
  assert.equal(moved.moved.clarification_recipients, 2);
  assert.equal(moved.moved.evidence_delivery_events, 2);
  assert.deepEqual(moved.unassigned_tables, []);
  await restored(ledger, casePartitionId(SPLIT), (db) => assert.deepEqual(
    db.prepare("SELECT id, request_id FROM evidence_delivery_events ORDER BY id").all().map((row) => ({ ...row })),
    [{ id: 1, request_id: REQUEST[SPLIT] }, { id: 2, request_id: REQUEST[SPLIT] }]));
  await restored(ledger, casePartitionId(SPLIT), (db) => assert.deepEqual(
    db.prepare("SELECT clarification_id, organisation FROM clarification_recipients ORDER BY organisation").all().map((row) => ({ ...row })),
    [{ clarification_id: CLARIFICATION[SPLIT], organisation: "supplier-org-a" }, { clarification_id: CLARIFICATION[SPLIT], organisation: "supplier-org-b" }]));
  await restored(ledger, casePartitionId(SPLIT), (db) =>
    db.prepare("INSERT INTO clarification_recipients VALUES (?, 'supplier-org-c')").run(CLARIFICATION[SPLIT]));
  await restored(ledger, SHARED_CASE_PARTITION, (db) => {
    assert.deepEqual(db.prepare("SELECT DISTINCT clarification_id FROM clarification_recipients").all().map((row) => row.clarification_id),
      [CLARIFICATION[KEPT]]);
    assert.equal(casePartitionOf(db, SPLIT).routable, true);
    // Shared refuses recipients whose clarification moved, by insert or by update, and still accepts unsplit ones.
    assert.throws(() => db.prepare("INSERT INTO clarification_recipients VALUES (?, 'supplier-org-c')").run(CLARIFICATION[SPLIT]),
      /undeclared-parent-missing/);
    assert.throws(() => db.prepare("UPDATE clarification_recipients SET clarification_id = ? WHERE clarification_id = ?")
      .run(CLARIFICATION[SPLIT], CLARIFICATION[KEPT]), /undeclared-parent-missing/);
    db.prepare("INSERT INTO clarification_recipients VALUES (?, 'supplier-org-c')").run(CLARIFICATION[KEPT]);
    // Evidence events moved with their request: shared keeps them append-only and refuses events for the moved request.
    assert.deepEqual(db.prepare("SELECT DISTINCT request_id FROM evidence_delivery_events").all().map((row) => row.request_id),
      [REQUEST[KEPT]]);
    assert.throws(() => db.prepare("DELETE FROM evidence_delivery_events").run(), /append-only/);
    assert.throws(() => db.prepare(`INSERT INTO evidence_delivery_events VALUES (99, ?, NULL, 'officer-case-001', 'registered', NULL,
      '{}', '2026-01-02T00:00:00Z', '', 'synthetic')`).run(REQUEST[SPLIT]), /undeclared-parent-missing/);
  });

  // A shared row that names a moved row's id without a case column or declared foreign key keeps the case unroutable.
  const strict = createMemoryCaseLedger();
  const [held] = (await migrateWorkspaceToCaseLedger(await legacyImageWithCases((db) => {
    clarify(db, SPLIT);
    db.exec("CREATE TABLE synthetic_undeclared_links (id INTEGER PRIMARY KEY, link TEXT NOT NULL)");
    db.prepare("INSERT INTO synthetic_undeclared_links (link) VALUES (?)").run(CLARIFICATION[SPLIT]);
  }), partitionsOf(strict), "synthetic-legacy", { cases: [SPLIT] })).cases;
  assert.deepEqual(held.unassigned_tables, ["synthetic_undeclared_links"]);
  await restored(strict, SHARED_CASE_PARTITION, (db) => assert.equal(casePartitionOf(db, SPLIT).routable, false));
});

test("a legacy split copies offer history exactly, without the history triggers recording the copy again", async () => {
  const offers = (db, reference) => {
    db.prepare(`INSERT INTO offer_versions (tender_id, supplier_org, offer_version, content, amount_eur, status, current)
      VALUES (?, 'supplier-org-a', 'v1', 'Synthetic offer', 1000, 'submitted', 1)`).run(reference);
    db.prepare(`INSERT INTO offer_submissions (action_id, tender_id, supplier_org, actor_id, offer_version, signed_version, amount_eur,
      payload, evidence_ids_json, request_hash, status, accepted, signature_mode, secondary_confirmation, confirmation_within_timeout,
      acknowledged, reason, created_at) VALUES (?, ?, 'supplier-org-a', 'supplier-user-a', 'v1', 'v1', 1000, '{}', '[]', 'hash',
      'pending', 1, 'synthetic', 'none', 1, 1, '', '2025-06-01T00:00:00Z')`).run(`action-${reference}`, reference);
    db.prepare("UPDATE offer_submissions SET status = 'accepted' WHERE action_id = ?").run(`action-${reference}`);
    db.prepare(`INSERT INTO offer_action_conflicts (action_id, tender_id, supplier_org, actor_id, reason, created_at)
      VALUES (?, ?, 'supplier-org-a', 'supplier-user-a', 'action-id-reused', '2025-06-02T00:00:00Z')`).run(`action-${reference}`, reference);
  };
  const history = (db, reference) => db.prepare("SELECT * FROM offer_events WHERE tender_id = ? ORDER BY id").all(reference)
    .map((row) => ({ ...row }));
  let before;
  const ledger = createMemoryCaseLedger();
  const [moved] = (await migrateWorkspaceToCaseLedger(await legacyImageWithCases((db) => {
    offers(db, SPLIT); offers(db, KEPT);
    db.prepare("UPDATE offer_events SET created_at = '2025-06-03T00:00:00Z' WHERE tender_id IN (?, ?)").run(SPLIT, KEPT);
    before = { [SPLIT]: history(db, SPLIT), [KEPT]: history(db, KEPT) };
  }), partitionsOf(ledger), "synthetic-legacy", { cases: [SPLIT] })).cases;
  assert.deepEqual(before[SPLIT].map((row) => row.kind), ["current-set", "action", "action-outcome", "action-id-conflict"]);
  assert.equal(moved.moved.offer_events, 4);
  assert.deepEqual(moved.unassigned_tables, []);
  await restored(ledger, casePartitionId(SPLIT), (db) => {
    assert.deepEqual(history(db, SPLIT), before[SPLIT]);
    assert.equal(db.prepare("SELECT count(*) AS n FROM offer_action_conflicts").get().n, 1);
    // The history triggers are back in force for new writes in the partition.
    db.prepare("UPDATE offer_submissions SET status = 'withdrawn' WHERE action_id = ?").run(`action-${SPLIT}`);
    assert.equal(history(db, SPLIT).at(-1).kind, "action-outcome");
  });
  await restored(ledger, SHARED_CASE_PARTITION, (db) => {
    assert.deepEqual(history(db, KEPT), before[KEPT]);
    assert.deepEqual(history(db, SPLIT), []);
  });
});

test("a legacy split fails closed on an existing case partition that is not the exact intended split, and retries safely", async () => {
  const image = await legacyImageWithCases();
  // A partition already holding other content for the same reference is never silently kept.
  const stale = createMemoryCaseLedger();
  assert.equal(await seedCasePartition(partitionsOf(stale).repository(casePartitionId(SPLIT)), (db) => {
    initializeWorkspace(db, { fixtures: false });
    db.prepare("INSERT INTO cases (reference, need, creator, authorized_at_action, created_at) VALUES (?, 'STALE-CONTENT', 'officer-case-001', 0, '2026-01-01T00:00:00Z')").run(SPLIT);
  }, "synthetic-stale"), "seeded");
  await assert.rejects(migrateWorkspaceToCaseLedger(image, partitionsOf(stale), "synthetic-legacy", { cases: [SPLIT] }),
    /case-partition-content-mismatch/);
  assert.equal((await stale.forCase(SHARED_CASE_PARTITION).read(0)).head, null, "shared is not seeded after the refusal");
  // A run interrupted after the case partition was built and before shared was seeded completes on retry.
  const ledger = createMemoryCaseLedger();
  const partitions = partitionsOf(ledger);
  const crashing = { ...partitions, repository: (id) => id !== SHARED_CASE_PARTITION ? partitions.repository(id)
    : { ...partitions.repository(id), append: async () => { throw new Error("synthetic-interrupted"); } } };
  await assert.rejects(migrateWorkspaceToCaseLedger(image, crashing, "synthetic-legacy", { cases: [SPLIT] }), /synthetic-interrupted/);
  const retried = await migrateWorkspaceToCaseLedger(image, partitions, "synthetic-legacy", { cases: [SPLIT] });
  assert.equal(retried.shared, "seeded");
  assert.equal(retried.cases[0].status, "exists");
  await restored(ledger, SHARED_CASE_PARTITION, (db) => assert.equal(casePartitionOf(db, SPLIT).routable, true));
});

test("a legacy split verifies shared postconditions when shared is seeded concurrently", async () => {
  const image = await legacyImageWithCases();
  // Interleaves `seed` with the migration's own shared seed: it runs just before the migration's `at`-th shared read.
  const interleaved = (ledger, seed, at = 2) => {
    const partitions = partitionsOf(ledger);
    let reads = 0;
    return { ...partitions, repository: (id) => {
      const repository = partitions.repository(id);
      if (id !== SHARED_CASE_PARTITION) return repository;
      return { ...repository, read: async (...args) => {
        if (++reads === at) await seed();
        return repository.read(...args);
      } };
    } };
  };
  // A foreign shared seed without the map entries or the required policy fails closed.
  const foreign = createMemoryCaseLedger();
  await assert.rejects(migrateWorkspaceToCaseLedger(image, interleaved(foreign, () =>
    seedCasePartition(foreign.forCase(SHARED_CASE_PARTITION), (db) => initializeWorkspace(db), "synthetic-concurrent")),
  "synthetic-legacy", { cases: [SPLIT], requirePartitions: true }), /shared-postcondition-unmet/);
  // A concurrent identical migration satisfies every postcondition, so the interleaved run reports success.
  const twin = createMemoryCaseLedger();
  const result = await migrateWorkspaceToCaseLedger(image, interleaved(twin, () =>
    migrateWorkspaceToCaseLedger(image, partitionsOf(twin), "synthetic-legacy", { cases: [SPLIT], requirePartitions: true })),
  "synthetic-legacy", { cases: [SPLIT], requirePartitions: true });
  assert.equal(result.shared, "exists");
  assert.deepEqual(result.cases.map((migrated) => migrated.case_reference), [SPLIT]);
  await restored(twin, SHARED_CASE_PARTITION, (db) => {
    assert.equal(casePartitionOf(db, SPLIT).routable, true);
    assert.equal(casePartitionsRequired(db), true);
  });
  // Without cases, the requested policy is still verified.
  const unrequired = createMemoryCaseLedger();
  await assert.rejects(migrateWorkspaceToCaseLedger(image, interleaved(unrequired, () =>
    seedCasePartition(unrequired.forCase(SHARED_CASE_PARTITION), (db) => initializeWorkspace(db), "synthetic-concurrent")),
  "synthetic-legacy", { requirePartitions: true }), /shared-postcondition-unmet/);
});
test("a legacy split keeps unrelated insert and delete triggers active, and fails closed when one refuses the move", async () => {
  const audit = (db, event, table, key = "id") => db.exec(`CREATE TABLE IF NOT EXISTS split_trigger_audit (id INTEGER PRIMARY KEY, event TEXT NOT NULL, row_id TEXT NOT NULL);
    CREATE TRIGGER split_audit_${table}_${event.toLowerCase()} AFTER ${event} ON ${table}
    BEGIN INSERT INTO split_trigger_audit (event, row_id) VALUES ('${event}', ${event === "DELETE" ? "OLD" : "NEW"}.${key}); END`);
  const audited = (db) => db.prepare("SELECT event, row_id FROM split_trigger_audit ORDER BY row_id").all().map((row) => ({ ...row }));
  // Shared: an independent AFTER DELETE audit trigger on a moved table fires for every moved row and survives.
  const ledger = createMemoryCaseLedger();
  let versions;
  const [moved] = (await migrateWorkspaceToCaseLedger(await legacyImageWithCases((db) => {
    audit(db, "DELETE", "versions");
    versions = db.prepare("SELECT id FROM versions WHERE case_reference = ? ORDER BY id").all(SPLIT).map((row) => row.id);
  }), partitionsOf(ledger), "synthetic-legacy", { cases: [SPLIT] })).cases;
  assert.ok(versions.length > 0);
  assert.equal(moved.moved.versions, versions.length);
  await restored(ledger, SHARED_CASE_PARTITION, (db) => {
    assert.deepEqual(audited(db), versions.map((row_id) => ({ event: "DELETE", row_id })));
    db.prepare(`INSERT INTO versions (id, case_reference, number, quantity, author, created_at)
      VALUES ('synthetic-unreferenced-version', ?, 99, 1, 'officer-case-001', '2026-01-01T00:00:00Z')`).run(KEPT);
    db.prepare("DELETE FROM versions WHERE id = 'synthetic-unreferenced-version'").run();
    assert.ok(audited(db).some((row) => row.row_id === "synthetic-unreferenced-version"), "the audit trigger stays active after the split");
  });
  // An independent delete guard that refuses the move stops the migration instead of being bypassed.
  const refused = createMemoryCaseLedger();
  await assert.rejects(migrateWorkspaceToCaseLedger(await legacyImageWithCases((db) => db.exec(`CREATE TRIGGER
    split_refuses_version_delete BEFORE DELETE ON versions BEGIN SELECT RAISE(ABORT, 'synthetic-unrelated-delete-guard'); END`)),
  partitionsOf(refused), "synthetic-legacy", { cases: [SPLIT] }), /synthetic-unrelated-delete-guard/);
  // Partition copy: an independent AFTER INSERT audit trigger on a copied history-bearing table fires for each copied row.
  const directory = await mkdtemp(join(tmpdir(), "case-split-copy-"));
  try {
    const path = join(directory, "source.sqlite");
    await writeFile(path, await legacyImageWithCases((db) => db.prepare(`INSERT INTO offer_versions (tender_id, supplier_org,
      offer_version, content, amount_eur, status, current) VALUES (?, 'supplier-org-a', 'v1', 'Synthetic offer', 1000, 'submitted', 1)`).run(SPLIT)));
    const source = new DatabaseSync(path);
    const partition = new DatabaseSync(":memory:");
    try {
      const split = planCaseSplit(source, SPLIT);
      initializeWorkspace(partition, { fixtures: false });
      audit(partition, "INSERT", "offer_versions", "offer_version");
      partition.prepare("ATTACH DATABASE ? AS source").run(path);
      copyCaseSplit(partition, split);
      partition.exec("DETACH DATABASE source");
      const copied = partition.prepare("SELECT offer_version FROM offer_versions").all().map((row) => row.offer_version);
      assert.equal(copied.length, 1);
      assert.deepEqual(audited(partition), copied.map((row_id) => ({ event: "INSERT", row_id })));
      assert.equal(partition.prepare("SELECT count(*) AS n FROM offer_events").get().n,
        source.prepare("SELECT count(*) AS n FROM offer_events WHERE tender_id = ?").get(SPLIT).n);
    } finally { partition.close(); source.close(); }
  } finally { await rm(directory, { recursive: true, force: true }); }
});

test("a legacy split moves award signatures with their decision and shared refuses signatures for moved awards", async () => {
  const AWARD = { [SPLIT]: ["6f1c2b0e-0000-4000-8000-00000000a1a1", "AWARD-SPLIT-CUSTOM"], [KEPT]: ["6f1c2b0e-0000-4000-8000-00000000a1a2"] };
  const decide = (db, reference, award) => db.prepare(`INSERT INTO award_decisions (tender_id, award_id, comparison_id, supplier_org,
    reason, officer, created_at) VALUES (?, ?, 'comparison-1', 'supplier-org-a', 'Synthetic award', 'officer-case-001',
    '2026-01-01T00:00:00Z')`).run(reference, award);
  const sign = (db, award) => db.prepare("INSERT INTO award_signatures VALUES (?, 'officer-case-001', '2026-01-02T00:00:00Z')").run(award);
  const ledger = createMemoryCaseLedger();
  const [moved] = (await migrateWorkspaceToCaseLedger(await legacyImageWithCases((db) => {
    for (const reference of [SPLIT, KEPT]) for (const award of AWARD[reference]) { decide(db, reference, award); sign(db, award); }
  }), partitionsOf(ledger), "synthetic-legacy", { cases: [SPLIT] })).cases;
  assert.equal(moved.moved.award_signatures, 2);
  assert.deepEqual(moved.unassigned_tables, []);
  await restored(ledger, casePartitionId(SPLIT), (db) => assert.deepEqual(
    db.prepare("SELECT award_id FROM award_signatures ORDER BY award_id").all().map((row) => row.award_id), [...AWARD[SPLIT]].sort()));
  await restored(ledger, SHARED_CASE_PARTITION, (db) => {
    assert.deepEqual(db.prepare("SELECT award_id FROM award_signatures WHERE award_id IN (SELECT value FROM json_each(?)) ORDER BY award_id")
      .all(JSON.stringify([...AWARD[SPLIT], ...AWARD[KEPT]])).map((row) => row.award_id), AWARD[KEPT]);
    assert.equal(casePartitionOf(db, SPLIT).routable, true);
    db.prepare("DELETE FROM award_signatures WHERE award_id = ?").run(AWARD[KEPT][0]);
    for (const award of AWARD[SPLIT]) assert.throws(() => sign(db, award), /undeclared-parent-missing/);
    sign(db, AWARD[KEPT][0]);
    assert.throws(() => db.prepare("UPDATE award_signatures SET award_id = ? WHERE award_id = ?").run(AWARD[SPLIT][1], AWARD[KEPT][0]),
      /undeclared-parent-missing/);
  });
});

test("a legacy split moves case-scoped agent pauses with the case and keeps global and agent pauses shared", async () => {
  const pause = (db, scope, target) => db.prepare(`INSERT INTO agent_pauses (scope, target, paused_by, reason, paused_at)
    VALUES (?, ?, 'officer-case-001', 'Synthetic pause reason', '2026-01-01T00:00:00Z')`).run(scope, target);
  const pauses = (db) => db.prepare("SELECT scope, target FROM agent_pauses ORDER BY scope, target").all().map((row) => ({ ...row }));
  const ledger = createMemoryCaseLedger();
  const [moved] = (await migrateWorkspaceToCaseLedger(await legacyImageWithCases((db) => {
    pause(db, "global", "*"); pause(db, "agent", "synthetic-agent"); pause(db, "case", SPLIT); pause(db, "case", KEPT);
  }), partitionsOf(ledger), "synthetic-legacy", { cases: [SPLIT] })).cases;
  assert.equal(moved.moved.agent_pauses, 1);
  assert.deepEqual(moved.unassigned_tables, []);
  await restored(ledger, casePartitionId(SPLIT), (db) => assert.deepEqual(pauses(db), [{ scope: "case", target: SPLIT }]));
  await restored(ledger, SHARED_CASE_PARTITION, (db) => {
    assert.deepEqual(pauses(db), [{ scope: "agent", target: "synthetic-agent" }, { scope: "case", target: KEPT }, { scope: "global", target: "*" }]);
    assert.equal(casePartitionOf(db, SPLIT).routable, true);
    assert.throws(() => pause(db, "case", SPLIT), /case-partition-not-routed/);
    assert.throws(() => db.prepare("UPDATE agent_pauses SET target = ? WHERE scope = 'case'").run(SPLIT), /case-partition-not-routed/);
    pause(db, "case", KEPT); pause(db, "agent", "another-agent"); pause(db, "global", "*");
  });
});

test("a legacy split keeps agent assignments and workflow links shared so linked workflows stay governed", async () => {
  const WORKFLOW = "TENDER-LINKED-SYNTHETIC";
  const ledger = createMemoryCaseLedger();
  const [moved] = (await migrateWorkspaceToCaseLedger(await legacyImageWithCases((db) => {
    db.prepare("DELETE FROM case_agent_assignments WHERE case_reference IN (?, ?)").run(SPLIT, KEPT);
    db.prepare(`INSERT INTO case_agent_assignments VALUES (?, 'off', 'synthetic', 'Synthetic reason', 'officer-case-001',
      '2026-01-01T00:00:00Z'), (?, 'assisted', 'synthetic', 'Synthetic reason', 'officer-case-001', '2026-01-01T00:00:00Z')`).run(SPLIT, KEPT);
    assert.equal(linkWorkflow(db, SPLIT, WORKFLOW, "Synthetic link", "officer-case-001"), "linked");
  }), partitionsOf(ledger), "synthetic-legacy", { cases: [SPLIT] })).cases;
  assert.equal(moved.moved.case_agent_assignments, undefined);
  assert.equal(moved.moved.case_workflow_links, undefined);
  assert.deepEqual(moved.unassigned_tables, []);
  assert.ok(moved.authorization_tables.includes("case_agent_assignments") && moved.authorization_tables.includes("case_workflow_links"));
  await restored(ledger, casePartitionId(SPLIT), (db) => {
    assert.equal(db.prepare("SELECT count(*) AS n FROM case_agent_assignments").get().n, 0);
    assert.equal(db.prepare("SELECT count(*) AS n FROM case_workflow_links").get().n, 0);
  });
  await restored(ledger, SHARED_CASE_PARTITION, (db) => {
    assert.equal(casePartitionOf(db, SPLIT).routable, true);
    assert.equal(agentRestriction(db, WORKFLOW), "agents-off");
    assert.equal(agentRestriction(db, SPLIT), "agents-off");
    assert.equal(linkWorkflow(db, KEPT, WORKFLOW, "Synthetic link", "officer-case-001"), "linked-elsewhere");
    assert.equal(linkWorkflow(db, KEPT, SPLIT, "Synthetic link", "officer-case-001"), "own-assignment");
  });
  // Case partitions, split or newly created, refuse writes to the shared-only governance tables; shared accepts them.
  const partitions = partitionsOf(ledger);
  const shared = await openCaseLedgerWorkspace(partitions.repository(SHARED_CASE_PARTITION), initializeWorkspace);
  try {
    const cases = casePartitionedCases(partitions);
    assert.equal(await shared.run((root) => cases.create(root, "NEED-GOVERNED-SYNTHETIC", "officer-case-001")), "created");
    for (const reference of [SPLIT, "NEED-GOVERNED-SYNTHETIC"]) {
      const routed = cases.store(shared, reference);
      await assert.rejects(routed.commit((db) => db.prepare(`INSERT INTO case_agent_assignments VALUES (?, 'assisted',
        'synthetic', 'Synthetic reason', 'officer-case-001', '2026-01-01T00:00:00Z')`).run(reference)), /case-authorization-shared-only/);
      await assert.rejects(routed.commit((db) => db.prepare(`INSERT INTO case_workflow_links VALUES (?, ?, 'Synthetic link',
        'officer-case-001', '2026-01-01T00:00:00Z')`).run(`${WORKFLOW}-${reference}`, reference)), /case-authorization-shared-only/);
    }
    await shared.commit((db) => {
      db.prepare(`INSERT INTO case_agent_assignments VALUES (?, 'assisted', 'synthetic', 'Synthetic reason',
        'officer-case-001', '2026-01-01T00:00:00Z')`).run("NEED-GOVERNED-SYNTHETIC");
      assert.equal(linkWorkflow(db, "NEED-GOVERNED-SYNTHETIC", `${WORKFLOW}-NEW`, "Synthetic link", "officer-case-001"), "linked");
    });
  } finally { await shared.close(); }
});

test("a case split while governance rows moved with it adopts them back into shared, verified and repeatable", async () => {
  const WORKFLOW = "TENDER-ADOPTED-SYNTHETIC";
  const ledger = createMemoryCaseLedger();
  const partitions = partitionsOf(ledger);
  await migrateWorkspaceToCaseLedger(await legacyImageWithCases((db) => {
    db.prepare("DELETE FROM case_agent_assignments WHERE case_reference = ?").run(SPLIT);
    db.prepare(`INSERT INTO case_agent_assignments VALUES (?, 'off', 'synthetic', 'Synthetic reason', 'officer-case-001',
      '2026-01-01T00:00:00Z')`).run(SPLIT);
    assert.equal(linkWorkflow(db, SPLIT, WORKFLOW, "Synthetic link", "officer-case-001"), "linked");
  }), partitions, "synthetic-legacy", { cases: [SPLIT] });
  // Recreates the state an earlier split left: the governance rows only in the (then unmarked) partition.
  const write = async (id, work) => {
    const store = await openCaseLedgerWorkspace(ledger.forCase(id), () => {});
    try { await store.commit(work); } finally { await store.close(); }
  };
  let rows;
  await write(SHARED_CASE_PARTITION, (db) => {
    rows = [db.prepare("SELECT * FROM case_agent_assignments WHERE case_reference = ?").get(SPLIT),
      db.prepare("SELECT * FROM case_workflow_links WHERE case_reference = ?").get(SPLIT)].map((row) => ({ ...row }));
    db.prepare("DELETE FROM case_workflow_links WHERE case_reference = ?").run(SPLIT);
    db.prepare("DELETE FROM case_agent_assignments WHERE case_reference = ?").run(SPLIT);
  });
  await write(casePartitionId(SPLIT), (db) => {
    db.exec("DELETE FROM case_partition_role");
    db.prepare("INSERT INTO case_agent_assignments VALUES (?, ?, ?, ?, ?, ?)").run(...Object.values(rows[0]));
    db.prepare("INSERT INTO case_workflow_links VALUES (?, ?, ?, ?, ?)").run(...Object.values(rows[1]));
    db.prepare("INSERT INTO workspace_case_permissions VALUES ('reporter-adopted', ?, 'report', 'active')").run(SPLIT);
  });
  const shared = await openCaseLedgerWorkspace(partitions.repository(SHARED_CASE_PARTITION), initializeWorkspace);
  try {
    assert.equal(await shared.run((db) => db.prepare("SELECT count(*) AS n FROM case_agent_assignments WHERE case_reference = ?").get(SPLIT).n), 0);
    assert.deepEqual(await adoptCaseAuthorization(shared, partitions, SPLIT),
      { case_reference: SPLIT, adopted: { case_agent_assignments: 1, case_workflow_links: 1, workspace_case_permissions: 1 } });
    await shared.run((db) => {
      assert.deepEqual({ ...db.prepare("SELECT * FROM case_agent_assignments WHERE case_reference = ?").get(SPLIT) }, rows[0]);
      assert.equal(agentRestriction(db, WORKFLOW), "agents-off");
      assert.equal(db.prepare("SELECT status FROM workspace_case_permissions WHERE identity = 'reporter-adopted' AND case_reference = ?").get(SPLIT).status, "active");
    });
    assert.deepEqual(await adoptCaseAuthorization(shared, partitions, SPLIT),
      { case_reference: SPLIT, adopted: { case_agent_assignments: 0, case_workflow_links: 0, workspace_case_permissions: 0 } });
    // A shared row that disagrees with the partition is never overwritten.
    await shared.commit((db) => db.prepare("UPDATE case_agent_assignments SET mode = 'assisted' WHERE case_reference = ?").run(SPLIT));
    await assert.rejects(adoptCaseAuthorization(shared, partitions, SPLIT), /case-authorization-conflict/);
    await assert.rejects(adoptCaseAuthorization(shared, partitions, "NEED-UNMAPPED-SYNTHETIC"), UnknownCasePartition);
  } finally { await shared.close(); }
});
test("a legacy split copies only the notice validation contexts its moved rows reference, and new partitions adopt selected ones", async () => {
  const ledger = createMemoryCaseLedger();
  const partitions = partitionsOf(ledger);
  let contexts;
  await migrateWorkspaceToCaseLedger(await legacyImageWithCases((db) => {
    contexts = db.prepare("SELECT * FROM notice_validation_contexts ORDER BY id").all().map((row) => ({ ...row }));
    db.prepare(`INSERT OR REPLACE INTO notices (case_reference, version, title, context, requirements_version)
      VALUES (?, 1, 'Synthetic notice', ?, 'v1')`).run(SPLIT, contexts[0].id);
  }), partitions, "synthetic-legacy", { cases: [SPLIT] });
  assert.ok(contexts.length > 1, "the fixture holds more than one context");
  await restored(ledger, casePartitionId(SPLIT), (db) => assert.deepEqual(
    db.prepare("SELECT * FROM notice_validation_contexts").all().map((row) => ({ ...row })), [contexts[0]]));
  await restored(ledger, SHARED_CASE_PARTITION, (db) => assert.deepEqual(
    db.prepare("SELECT * FROM notice_validation_contexts ORDER BY id").all().map((row) => ({ ...row })), contexts));
  // A new partition receives a context only when one is selected for it, copied from shared and verified.
  const shared = await openCaseLedgerWorkspace(partitions.repository(SHARED_CASE_PARTITION), initializeWorkspace);
  try {
    const cases = casePartitionedCases(partitions);
    const selected = await shared.run((root) => noticeContextRows(root, [contexts[1].id]));
    assert.deepEqual(selected, [contexts[1]]);
    assert.equal(await shared.run((root) => cases.create(root, "NEED-CONTEXT-SYNTHETIC", "officer-case-001", {
      content: (db) => insertNoticeContexts(db, selected),
      verify: (db) => Boolean(db.prepare("SELECT 1 FROM notice_validation_contexts WHERE id = ?").get(contexts[1].id)),
    })), "created");
    await cases.store(shared, "NEED-CONTEXT-SYNTHETIC").run((db) => assert.deepEqual(
      db.prepare("SELECT * FROM notice_validation_contexts").all().map((row) => ({ ...row })), [contexts[1]]));
    await assert.rejects(cases.store(shared, "NEED-CONTEXT-SYNTHETIC").commit((db) =>
      insertNoticeContexts(db, [{ ...contexts[1], context_json: "{}" }])), /notice-context-conflict/);
  } finally { await shared.close(); }
});
test("synthetic partition retention is an explicit opt-in and never applies to the shared partition", () => {
  const now = new Date("2026-01-31T12:00:00.000Z");
  assert.equal(syntheticPartitionRetention({}, A, now)({ table: "cases" }), null);
  assert.equal(syntheticPartitionRetention({ CASE_LEDGER_SYNTHETIC_RETENTION_DAYS: "30" }, SHARED_CASE_PARTITION, now)({ table: "cases" }), null);
  assert.equal(syntheticPartitionRetention({ CASE_LEDGER_SYNTHETIC_RETENTION_DAYS: "30" }, A, now)({ table: "cases" }),
    "2026-03-02T12:00:00.000Z");
  assert.throws(() => syntheticPartitionRetention({ CASE_LEDGER_SYNTHETIC_RETENTION_DAYS: "0" }, A, now), /positive whole number/);
});

test("a mixed-case reporting register splits case records into their partition and keeps case-free parents in shared", async () => {
  const at = "2026-03-01T00:00:00Z";
  const image = await legacyImageWithCases((db) => {
    db.prepare("INSERT INTO reporting_datasets VALUES ('MIXED-REG', 'synthetic', 'mixed register', ?)").run(at);
    db.prepare("INSERT INTO reporting_source_registers VALUES ('MIXED-REG', 'outcomes', 'test', 'mixed', '{}', ?)").run(at);
    const record = db.prepare(`INSERT INTO reporting_source_records VALUES ('MIXED-REG', ?, ?, 'case', ?, 'test', '1', ?, ?,
      'observer', NULL, ?)`);
    record.run(0, "REC-SPLIT", SPLIT, at, at, JSON.stringify({ workflow: "SPLIT-ONLY-WORKFLOW", buyer: "b" }));
    record.run(1, "REC-KEPT", KEPT, at, at, JSON.stringify({ workflow: "KEPT-WORKFLOW", buyer: "b" }));
    record.run(2, "REC-PROGRAMME", null, at, at, "{}");
    for (const reference of [SPLIT, KEPT]) db.prepare("INSERT INTO reporting_dataset_cases VALUES ('MIXED-REG', ?)").run(reference);
  });
  const ledger = createMemoryCaseLedger();
  const split = await migrateWorkspaceToCaseLedger(image, partitionsOf(ledger), "synthetic-mixed", { cases: [SPLIT] });
  const migrated = split.cases[0];
  assert.equal(migrated.moved.reporting_source_records, 1);
  assert.equal(migrated.moved.reporting_source_registers, undefined);
  assert.deepEqual(migrated.unassigned_tables, []);
  assert.ok(migrated.authorization_tables.includes("reporting_dataset_cases"));
  await restored(ledger, casePartitionId(SPLIT), (db) => {
    assert.deepEqual(db.prepare("SELECT record_id, case_id FROM reporting_source_records WHERE dataset_id = 'MIXED-REG'").all()
      .map((row) => ({ ...row })), [{ record_id: "REC-SPLIT", case_id: SPLIT }]);
    assert.equal(db.prepare("SELECT scope FROM reporting_source_registers WHERE dataset_id = 'MIXED-REG'").get().scope, "test");
    assert.ok(db.prepare("SELECT 1 FROM reporting_datasets WHERE id = 'MIXED-REG'").get());
    assert.deepEqual(db.prepare("PRAGMA foreign_key_check").all(), []);
  });
  await restored(ledger, SHARED_CASE_PARTITION, (db) => {
    assert.deepEqual(db.prepare("SELECT record_id FROM reporting_source_records WHERE dataset_id = 'MIXED-REG' ORDER BY ordinal").all()
      .map((row) => row.record_id), ["REC-KEPT", "REC-PROGRAMME"]);
    assert.ok(db.prepare("SELECT 1 FROM reporting_source_registers WHERE dataset_id = 'MIXED-REG'").get());
    assert.deepEqual(db.prepare("SELECT case_reference FROM reporting_dataset_cases WHERE dataset_id = 'MIXED-REG' ORDER BY 1").all()
      .map((row) => row.case_reference), [SPLIT, KEPT].sort());
    assert.deepEqual(db.prepare("PRAGMA foreign_key_check").all(), []);
  });
  assert.equal((await ledger.forCase(SHARED_CASE_PARTITION).read(0)).rows.some((row) => row.data.includes("SPLIT-ONLY-WORKFLOW")), false);
  // Shared refuses new reporting records for the moved case.
  const shared = await openCaseLedgerWorkspace(partitionsOf(ledger).repository(SHARED_CASE_PARTITION), initializeWorkspace);
  try {
    await assert.rejects(shared.commit((db) => db.prepare(`INSERT INTO reporting_source_records VALUES ('MIXED-REG', 9, 'LEAK', 'case',
      ?, 't', '1', ?, ?, 'o', NULL, '{}')`).run(SPLIT, at, at)), /case-partition-not-routed/);
  } finally { await shared.close(); }
});

test("a case split refuses to copy a parent row that belongs to another case", async () => {
  const at = "2026-03-01T00:00:00Z";
  const image = await legacyImageWithCases((db) => {
    db.exec("CREATE TABLE IF NOT EXISTS split_probe_parent (id TEXT PRIMARY KEY, case_reference TEXT)");
    db.exec("CREATE TABLE IF NOT EXISTS split_probe_child (case_reference TEXT, parent_id TEXT REFERENCES split_probe_parent(id))");
    db.prepare("INSERT INTO split_probe_parent VALUES ('P1', ?)").run(KEPT);
    db.prepare("INSERT INTO split_probe_child VALUES (?, 'P1')").run(SPLIT);
    void at;
  });
  await assert.rejects(migrateWorkspaceToCaseLedger(image, partitionsOf(createMemoryCaseLedger()), "s", { cases: [SPLIT] }),
    /case-keyed split_probe_parent rows of another case/);
});

async function registerSplitAcrossPartitions(cases) {
  const asOf = new Date().toISOString();
  let expected;
  const image = await legacyImageWithCases((db) => {
    seedReportingSourceRegisters(db);
    const ids = db.prepare("SELECT DISTINCT case_id FROM reporting_source_records WHERE dataset_id = ? AND case_id IS NOT NULL ORDER BY case_id")
      .all(OUTCOME_REGISTER_DATASET).map((row) => row.case_id);
    const assign = db.prepare("UPDATE reporting_source_records SET case_id = ? WHERE dataset_id = ? AND case_id = ?");
    ids.forEach((id, i) => assign.run(i % 2 ? KEPT : SPLIT, OUTCOME_REGISTER_DATASET, id));
    db.prepare("DELETE FROM reporting_dataset_cases WHERE dataset_id = ?").run(OUTCOME_REGISTER_DATASET);
    for (const reference of [SPLIT, KEPT]) db.prepare("INSERT INTO reporting_dataset_cases VALUES (?, ?)").run(OUTCOME_REGISTER_DATASET, reference);
    expected = sourceRegisterReport(db, OUTCOME_REGISTER_DATASET, asOf, true);
  });
  const ledger = createMemoryCaseLedger();
  const partitions = partitionsOf(ledger);
  await migrateWorkspaceToCaseLedger(image, partitions, "synthetic-register", { cases });
  const shared = await openCaseLedgerWorkspace(partitions.repository(SHARED_CASE_PARTITION), initializeWorkspace);
  return { asOf, expected, partitions, shared, provider: casePartitionedCases(partitions) };
}

test("a register report read across case partitions equals the unsplit report and is refused on partial authorization", async () => {
  const { asOf, expected, shared, provider } = await registerSplitAcrossPartitions([SPLIT, KEPT]);
  try {
    assert.equal(await shared.run((db) => db.prepare(`SELECT COUNT(*) AS n FROM reporting_source_records
      WHERE dataset_id = ? AND case_id IS NOT NULL`).get(OUTCOME_REGISTER_DATASET).n), 0);
    const seen = [];
    const report = await partitionedSourceRegisterReport(shared, provider, OUTCOME_REGISTER_DATASET, asOf, true,
      (_db, references) => { seen.push(...references); return true; });
    assert.equal(report.status, "ok");
    assert.deepEqual(seen, [...[SPLIT, KEPT].sort(), ...[SPLIT, KEPT].sort()], "authorized when planned and again at the fence");
    assert.deepEqual(report.evidence, expected);
    const denied = await partitionedSourceRegisterReport(shared, provider, OUTCOME_REGISTER_DATASET, asOf, true,
      (_db, references) => references.every((reference) => reference === SPLIT));
    assert.deepEqual(denied, { status: "denied" });
    // A row of another case smuggled into a partition is refused rather than aggregated.
    await provider.store(shared, SPLIT).commit((db) => db.prepare(`INSERT INTO reporting_source_records VALUES (?, 9999, 'FOREIGN', 'case',
      ?, 's', '1', '2026-01-01T00:00:00Z', '2026-01-01T00:00:00Z', 'o', NULL, '{}')`).run(OUTCOME_REGISTER_DATASET, KEPT));
    await assert.rejects(partitionedSourceRegisterReport(shared, provider, OUTCOME_REGISTER_DATASET, asOf, true, () => true),
      (error) => error instanceof PartitionedReportRefused && error.reason === "partition-row-mismatch" && error.caseReference === SPLIT);
  } finally { await shared.close(); }
});

test("a register report fails closed when a member case is unsplit, and the shared route refuses moved members", async () => {
  const { asOf, shared, provider } = await registerSplitAcrossPartitions([SPLIT]);
  try {
    // An unauthorized caller is denied before any refusal could name the unsplit member.
    assert.deepEqual(await partitionedSourceRegisterReport(shared, provider, OUTCOME_REGISTER_DATASET, asOf, true, () => false),
      { status: "denied" });
    await assert.rejects(partitionedSourceRegisterReport(shared, provider, OUTCOME_REGISTER_DATASET, asOf, true, () => true),
      (error) => error instanceof PartitionedReportRefused && error.reason === "case-content-in-shared" && error.caseReference === KEPT);
    await shared.commit((db) => {
      db.prepare("DELETE FROM reporting_source_records WHERE dataset_id = ? AND case_id = ?").run(OUTCOME_REGISTER_DATASET, KEPT);
      db.prepare("DELETE FROM reporting_dataset_cases WHERE dataset_id = ? AND case_reference = ?").run(OUTCOME_REGISTER_DATASET, KEPT);
      db.prepare("INSERT INTO reporting_source_records VALUES (?, 9998, 'UNINDEXED', 'case', ?, 's', '1', ?, ?, 'o', NULL, '{}')")
        .run(OUTCOME_REGISTER_DATASET, KEPT, "2026-01-01T00:00:00Z", "2026-01-01T00:00:00Z");
    });
    assert.deepEqual(await partitionedSourceRegisterReport(shared, provider, OUTCOME_REGISTER_DATASET, asOf, true, () => false),
      { status: "denied" }, "the unindexed stray is not named to an unauthorized caller");
    await assert.rejects(partitionedSourceRegisterReport(shared, provider, OUTCOME_REGISTER_DATASET, asOf, true, () => true),
      (error) => error instanceof PartitionedReportRefused && error.reason === "membership-incomplete" && error.caseReference === null
        && !error.message.includes(KEPT), "a stray outside the authorized membership is never named");
    await shared.commit((db) => {
      const principal = db.prepare(`INSERT INTO workspace_mock_principals VALUES (?, 0, 0, 0, 1, 0, 1, NULL, NULL, 'active')`);
      for (const identity of ["reporting-stranger", "reporting-kept-only", "reporting-split-reader"]) principal.run(identity);
      const grant = db.prepare("INSERT INTO workspace_case_permissions VALUES (?, ?, ?, 'active')");
      for (const permission of ["reporting-outcomes", "reporting-audit"]) grant.run("reporting-kept-only", KEPT, permission);
      // workspace_case_permissions is shared-authoritative, so a per-case reporting grant for a moved case is kept in shared.
      grant.run("reporting-split-reader", SPLIT, "reporting-outcomes");
    });
    await shared.run((db) => assert.ok(db.prepare(
      "SELECT 1 FROM workspace_case_permissions WHERE identity = ? AND case_reference = ? AND permission = 'reporting-outcomes'")
      .get("reporting-split-reader", SPLIT)));
    await serve(shared, {}, async (call) => {
      const view = `/reporting/views/outcomes/${OUTCOME_REGISTER_DATASET}/kpi-view`;
      // Neither a caller without any grant nor one entitled only to the stray, unmoved case learns the moved reference.
      for (const identity of ["reporting-stranger", "reporting-kept-only"]) {
        const denied = await call(view, { identity });
        assert.equal(denied.status, 403, identity);
        assert.ok(!(await denied.text()).includes(SPLIT), `${identity} must not learn the moved case reference`);
      }
      // Only a caller entitled to the moved case is told which case is not yet routed.
      const response = await call(view, { identity: "reporting-split-reader" });
      assert.equal(response.status, 409);
      assert.deepEqual(await response.json(), { status: "case-partition-not-routed", case_reference: SPLIT });
    });
  } finally { await shared.close(); }
});

test("a grant revoked or membership changed while partitions are read releases no case data", async () => {
  const { asOf, shared, provider } = await registerSplitAcrossPartitions([SPLIT, KEPT]);
  try {
    // The grant lives in shared; the interleaving provider revokes it after the first partition has been read.
    await shared.commit((db) => db.exec("CREATE TABLE probe_grants (case_reference TEXT PRIMARY KEY)"));
    await shared.commit((db) => { for (const r of [SPLIT, KEPT]) db.prepare("INSERT INTO probe_grants VALUES (?)").run(r); });
    const authorize = (db, references) => references.every((r) => db.prepare("SELECT 1 FROM probe_grants WHERE case_reference = ?").get(r));
    const interleaved = (during) => ({ store: (s, reference) => {
      const store = provider.store(s, reference);
      return { run: async (read) => { const rows = await store.run(read); await during(reference); return rows; } };
    } });
    let reads = 0;
    const revoke = interleaved(async (reference) => {
      reads += 1;
      await shared.commit((db) => db.prepare("DELETE FROM probe_grants WHERE case_reference = ?").run(reference));
    });
    assert.deepEqual(await partitionedSourceRegisterReport(shared, revoke, OUTCOME_REGISTER_DATASET, asOf, true, authorize),
      { status: "denied" });
    assert.equal(reads, 2, "the revocation happened after the partitions were planned and read");

    await shared.commit((db) => { for (const r of [SPLIT, KEPT]) db.prepare("INSERT OR IGNORE INTO probe_grants VALUES (?)").run(r); });
    const shrink = interleaved(async (reference) => {
      if (reference === KEPT) await shared.commit((db) => db.prepare(
        "DELETE FROM reporting_dataset_cases WHERE dataset_id = ? AND case_reference = ?").run(OUTCOME_REGISTER_DATASET, KEPT));
    });
    await assert.rejects(partitionedSourceRegisterReport(shared, shrink, OUTCOME_REGISTER_DATASET, asOf, true, authorize),
      (error) => error instanceof PartitionedReportRefused && error.reason === "membership-changed");
  } finally { await shared.close(); }
});
