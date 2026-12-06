import { test } from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { createMemoryCaseLedger, openCaseLedgerWorkspace } from "../../src/storage/case-ledger.ts";
import { buildChange, snapshotChange } from "../../src/storage/ledger-store.ts";
import { assumedRetentionExpiry } from "../../src/storage/case-retention.ts";
import { runCaseRetention } from "../../src/storage/case-retention-job.ts";

const fixture = (db) => db.exec("CREATE TABLE IF NOT EXISTS cases (reference TEXT PRIMARY KEY, need TEXT)");
const seed = async (repository) => {
  const db = new DatabaseSync(":memory:");
  try {
    fixture(db);
    db.exec("INSERT INTO cases VALUES ('CASE-A', 'SYNTHETIC-PRIVATE-NEED')");
    await repository.append(snapshotChange(db, "synthetic-test"));
  } finally { db.close(); }
};

test("case ledger persists ciphertext, recovers the domain row and isolates another case", async () => {
  const ledger = createMemoryCaseLedger();
  const a = ledger.forCase("tenant-a");
  await seed(a);
  const store = await openCaseLedgerWorkspace(a, fixture);
  try {
    assert.equal(await store.run((db) => db.prepare("SELECT need FROM cases").get().need), "SYNTHETIC-PRIVATE-NEED");
    const evidence = await ledger.evidence("tenant-a");
    assert.equal(JSON.stringify(evidence).includes("SYNTHETIC-PRIVATE-NEED"), false);
    assert.equal(evidence.chain.verified, true);
    assert.equal((await ledger.forCase("tenant-b").read(0)).head, null);
  } finally { await store.close(); }
});

test("shredding an older record preserves a newer same-type record and rejects stale resurrection", async () => {
  const ledger = createMemoryCaseLedger();
  const expiry = "2026-07-01T00:00:00.000Z";
  const repo = ledger.forCase("tenant-a", (row) => row.data?.includes("NEW-NEED") ? null : expiry);
  await seed(repo);
  const store = await openCaseLedgerWorkspace(repo, fixture);
  try {
    await store.run((db) => db.exec("INSERT INTO cases VALUES ('CASE-NEW', 'NEW-NEED')"));
    const before = await repo.read(0);
    const old = before.rows.find((row) => row.data.includes("SYNTHETIC-PRIVATE-NEED"));
    assert.equal(await ledger.retain(expiry), 1);
    await assert.rejects(repo.append(buildChange(before.head, [old], null, before.head.sequences)),
      /retention state changed/i);
    const rows = await store.run((db) => db.prepare("SELECT reference,need FROM cases").all());
    assert.deepEqual(rows.map((row) => ({ ...row })), [{ reference: "CASE-NEW", need: "NEW-NEED" }]);
    assert.equal((await ledger.evidence("tenant-a")).chain.verified, true);
  } finally { await store.close(); }
});

test("the retention job refuses real-data and production before deleting any keys", async () => {
  const ledger = createMemoryCaseLedger();
  const expiry = "2026-07-01T00:00:00.000Z";
  await seed(ledger.forCase("tenant-a", () => expiry));
  const backend = { retain: ledger.retain };
  await assert.rejects(runCaseRetention(backend, { DATA_HANDLING_MODE: "real-data" }, expiry), /Refusing/);
  await assert.rejects(runCaseRetention(backend, { NODE_ENV: "production" }, expiry), /Refusing/);
  assert.equal((await ledger.forCase("tenant-a").read(0)).rows.length, 1);
  const report = await runCaseRetention(backend, {}, expiry);
  assert.equal(report.keys_deleted, 1);
  assert.equal(report.synthetic_only, true);
  assert.equal(report.cache_policy, "memory-only-discard-after-operation");
});

test("the retention report confirms erasure on the geo-secondary and states the backup recovery window", async () => {
  const ledger = createMemoryCaseLedger();
  const expiry = "2026-07-01T00:00:00.000Z";
  await seed(ledger.forCase("tenant-a", () => expiry));
  await seed(ledger.forCase("tenant-b", () => expiry));
  const lagging = ledger.replica();
  let polls = 0;
  const secondary = { async expiredKeys(now) { if (++polls === 2) lagging.catchUp(); return lagging.expiredKeys(now); } };
  const report = await runCaseRetention(ledger, { SQL_BACKUP_RETENTION_DAYS: "7" }, expiry, { secondary, pollMs: 1, timeoutMs: 1000 });
  assert.equal(report.keys_deleted, 2);
  assert.equal(report.primary_expired_keys_remaining, 0);
  assert.deepEqual({ ...report.secondary_erasure, elapsed_ms: undefined }, {
    confirmed: true, remaining: 0, polls: 2, elapsed_ms: undefined, method: "secondary-expired-key-count",
  });
  assert.deepEqual(report.backup_erasure, {
    basis: "SQL_BACKUP_RETENTION_DAYS", backup_retention_days: 7, recoverable_until: "2026-07-08T00:00:00.000Z",
    long_term_retention: "must-be-disabled-unverified",
  });

  await seed(ledger.forCase("tenant-c", () => expiry));
  const stuck = ledger.replica();
  const unconfirmed = await runCaseRetention(ledger, {}, expiry, { secondary: stuck, pollMs: 1, timeoutMs: 20 });
  assert.equal(unconfirmed.secondary_erasure.confirmed, false);
  assert.equal(unconfirmed.secondary_erasure.remaining, 1);
  assert.deepEqual(unconfirmed.backup_erasure, {
    basis: "unknown", backup_retention_days: null, recoverable_until: null, long_term_retention: "must-be-disabled-unverified",
  });
  const single = await runCaseRetention(ledger, {}, expiry);
  assert.deepEqual(single.secondary_erasure, { confirmed: null, reason: "no-geo-secondary-configured" });
});

test("conditional schedules use calendar minimums and never invent an award or a held-record expiry", () => {
  assert.equal(assumedRetentionExpiry({ type: "ai-log", occurredAt: "2026-08-31T10:00:00.000Z" }),
    "2027-02-28T10:00:00.000Z");
  assert.equal(assumedRetentionExpiry({ type: "procurement-document", awardAt: "2024-02-29T10:00:00.000Z" }),
    "2027-02-28T10:00:00.000Z");
  assert.equal(assumedRetentionExpiry({ type: "procurement-document", occurredAt: "2026-01-01T00:00:00.000Z" }), null);
  assert.equal(assumedRetentionExpiry({ type: "ai-log", occurredAt: "2026-01-01T00:00:00.000Z", held: true }), null);
  assert.equal(assumedRetentionExpiry({ type: "other" }), null);
  assert.throws(() => assumedRetentionExpiry({ type: "ai-log", occurredAt: "not-a-date" }), /UTC timestamp/);
});

test("retention revokes an in-flight domain read and removes expired content from every replica", async () => {
  const ledger = createMemoryCaseLedger();
  const expiry = "2026-07-01T00:00:00.000Z";
  await seed(ledger.forCase("tenant-a", () => expiry));
  const a = await openCaseLedgerWorkspace(ledger.forCase("tenant-a"), fixture);
  const b = await openCaseLedgerWorkspace(ledger.forCase("tenant-a"), fixture);
  let ready;
  let release;
  const started = new Promise((resolve) => { ready = resolve; });
  const paused = new Promise((resolve) => { release = resolve; });
  try {
    assert.equal(await b.run((db) => db.prepare("SELECT COUNT(*) AS n FROM cases").get().n), 1);
    const read = a.run(async (db) => {
      const result = db.prepare("SELECT need FROM cases").get().need;
      ready();
      await paused;
      return result;
    });
    await started;
    assert.equal(await ledger.retain(expiry), 1);
    release();
    await assert.rejects(read, /retention state changed/i);
    for (const store of [a, b]) {
      assert.equal(await store.run((db) => db.prepare("SELECT COUNT(*) AS n FROM cases").get().n), 0);
    }
    assert.equal((await ledger.evidence("tenant-a")).chain.verified, true);
    assert.equal((await ledger.forCase("tenant-a").read(0)).rows.length, 0);
    assert.equal(await ledger.retain(expiry), 0);
  } finally {
    release();
    await a.close();
    await b.close();
  }
});
