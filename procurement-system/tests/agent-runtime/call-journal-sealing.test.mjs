import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { initializeWorkspace } from "../../src/storage/initialize.ts";
import { registerCasePartition, releaseCasePartition, requireCasePartitions } from "../../src/storage/case-partition-map.ts";
import { createMemoryCaseLedger } from "../../src/storage/case-ledger.ts";
import { runCaseRetention } from "../../src/storage/case-retention-job.ts";
import { registerTenderPartition, releaseTenderWorkspace } from "../../src/storage/tender-workspaces.ts";
import {
  bindJournalToStore, journaledCallRoute, journalStoreLocatorOf, journaledCall, newJournalKey, reconcileInferenceCallJournal, sealJournalEntry, sqliteCallJournal, syntheticJournalKeyExpiry,
} from "../../src/agent-runtime/call-journal.ts";

const CASE = "SEALED-JOURNAL-CASE-7731";
const start = (callId, caseReference = CASE, startedAt = new Date().toISOString()) => ({
  callId, runId: randomUUID(), caseReference, agentId: "sealing-agent-x", agentVersion: "sealing-agent-x@1",
  model: { provider: "fake", deployment: "d", modelName: "m", modelVersion: "1", endpointHost: "fake.invalid" },
  startedAt,
});
const ref = (callId, caseReference = CASE) => ({ callId, caseReference });
const outcome = { outcome: "answered", servedModel: "served-model-x", usage: { inputTokens: 987654, outputTokens: 4321 }, completedAt: new Date().toISOString() };

async function setup(keyExpiry) {
  const directory = await mkdtemp(join(tmpdir(), "procurement-journal-"));
  const db = new DatabaseSync(":memory:");
  initializeWorkspace(db);
  db.prepare("INSERT INTO cases VALUES (?, ?, ?, 1, ?)").run(CASE, "synthetic need", "officer-case-001", "2026-12-01T08:00:00Z");
  const store = { run: async (work) => work(db) };
  const journal = sqliteCallJournal(join(directory, "calls.sqlite"), "this-process", keyExpiry);
  // As the server binds it outside case-ledger mode, where every call runs in the shared store.
  const located = bindJournalToStore(journal, { kind: "shared" });
  const files = async () => Buffer.concat(await Promise.all((await readdir(directory)).map((name) => readFile(join(directory, name)))));
  const raw = () => new DatabaseSync(join(directory, "calls.sqlite"));
  return { directory, db, store, journal, located, files, raw,
    async cleanup() { await journal.close(); db.close(); await rm(directory, { recursive: true, force: true }); } };
}

test("journal entries are sealed, and reconciliation still attributes the call before erasing its key", async () => {
  const { db, store, journal, located, files, raw, cleanup } = await setup();
  try {
    const callId = randomUUID();
    await located.begin(start(callId));
    await journal.settle(ref(callId), outcome);
    const check0 = raw();
    try {
      const entries = JSON.stringify(check0.prepare("SELECT entry_json FROM inference_call_journal").all());
      for (const secret of [CASE, "sealing-agent-x", "served-model-x", "987654"]) assert.ok(!entries.includes(secret), `${secret} is sealed`);
      // Only the erasable key row names the case, so its erasure covers the reference too.
      assert.equal(check0.prepare("SELECT case_reference FROM inference_call_key").get().case_reference, CASE);
    } finally { check0.close(); }

    assert.deepEqual(await reconcileInferenceCallJournal(store, journal), { recovered: 1, confirmed: 0, deferred: 0, erased: 0, unrouted: 0 });
    const bytes = (await files()).toString("latin1");
    for (const secret of [CASE, "sealing-agent-x", "served-model-x", "987654"]) assert.ok(!bytes.includes(secret), `${secret} is gone from disk`);
    assert.deepEqual({ ...db.prepare("SELECT case_reference, agent_id, served_model, outcome FROM inference_calls").get() },
      { case_reference: CASE, agent_id: "sealing-agent-x", served_model: "served-model-x", outcome: "answered" });
    const check = raw();
    try { assert.equal(check.prepare("SELECT count(*) AS n FROM inference_call_key").get().n, 0, "the key is erased"); } finally { check.close(); }
    await assert.rejects(journal.settle(ref(callId), outcome), /erased/);
  } finally { await cleanup(); }
});

test("a call whose key was erased belongs to no case: it is never read, recovered or reopened", async () => {
  const { db, store, journal, raw, cleanup } = await setup();
  try {
    const callId = randomUUID();
    await journal.begin(start(callId));
    const check = raw();
    try { check.prepare("DELETE FROM inference_call_key WHERE call_id = ?").run(callId); } finally { check.close(); }
    assert.deepEqual(await journal.open(CASE, 10), []);
    assert.deepEqual(await reconcileInferenceCallJournal(store, journal), { recovered: 0, confirmed: 0, deferred: 0, erased: 0, unrouted: 0 });
    assert.equal(db.prepare("SELECT count(*) AS n FROM inference_calls").get().n, 0);
    await assert.rejects(journal.settle(ref(callId), outcome), /erased/);
  } finally { await cleanup(); }
});

test("a legacy plaintext journal entry is never routed by its case reference", async () => {
  const { db, store, journal, raw, cleanup } = await setup();
  try {
    const callId = randomUUID();
    const check = raw();
    try {
      check.prepare("INSERT INTO inference_call_journal VALUES (?, 'started', ?, ?)")
        .run(callId, JSON.stringify({ ...start(callId), instance: "this-process" }), new Date().toISOString());
    } finally { check.close(); }
    // It has no key, so it is bound to no case and is never read: its reference alone cannot say which store it ran in.
    assert.deepEqual(await journal.open(CASE, 10), []);
    assert.deepEqual(await reconcileInferenceCallJournal(store, journal), { recovered: 0, confirmed: 0, deferred: 0, erased: 0, unrouted: 0 });
    assert.equal(db.prepare("SELECT count(*) AS n FROM inference_calls").get().n, 0);
    const after = raw();
    try { assert.equal(after.prepare("SELECT count(*) AS n FROM inference_call_journal WHERE call_id = ?").get(callId).n, 1, "it is untouched"); }
    finally { after.close(); }
  } finally { await cleanup(); }
});

test("a released case partition erases its own calls unrecorded; an active one leaves them open and unrouted", async () => {
  const { db, store, journal, raw, cleanup } = await setup();
  try {
    registerCasePartition(db, CASE, "officer-case-001");
    const inPartition = bindJournalToStore(journal, { kind: "case-partition", partitionId: `case_${CASE}` });
    const callId = randomUUID();
    await inPartition.begin(start(callId));
    assert.deepEqual(await reconcileInferenceCallJournal(store, journal), { recovered: 0, confirmed: 0, deferred: 0, erased: 0, unrouted: 1 });
    assert.equal((await journal.open(CASE, 10)).length, 1, "the call stays open while its partition is active");

    assert.ok(releaseCasePartition(db, CASE));
    assert.deepEqual(await reconcileInferenceCallJournal(store, journal), { recovered: 0, confirmed: 0, deferred: 0, erased: 1, unrouted: 0 });
    assert.equal(db.prepare("SELECT count(*) AS n FROM inference_calls").get().n, 0);
    const check = raw();
    try { assert.equal(check.prepare("SELECT count(*) AS n FROM inference_call_key").get().n, 0); } finally { check.close(); }
  } finally { await cleanup(); }
});

test("a tender or unlocated call whose reference collides with a released case is neither erased nor written", async () => {
  const { db, store, journal, raw, cleanup } = await setup();
  try {
    // A tender store's case reference equals a case mapped, then released, in the shared case map.
    registerCasePartition(db, CASE, "officer-case-001");
    assert.ok(releaseCasePartition(db, CASE));
    const tender = bindJournalToStore(journal, { kind: "tender-partition", workspaceId: "TENDER-COLLIDE-SYNTHETIC" });
    const tenderCall = randomUUID(), unlocated = randomUUID();
    await tender.begin(start(tenderCall));
    await journal.begin(start(unlocated));
    assert.deepEqual(await reconcileInferenceCallJournal(store, journal), { recovered: 0, confirmed: 0, deferred: 0, erased: 0, unrouted: 2 });
    assert.equal(db.prepare("SELECT count(*) AS n FROM inference_calls").get().n, 0, "nothing is written to the shared workspace");
    const check = raw();
    try { assert.equal(check.prepare("SELECT count(*) AS n FROM inference_call_key").get().n, 2, "no key is erased"); } finally { check.close(); }
    assert.deepEqual((await journal.open(CASE, 10)).map((call) => call.callId).sort(), [tenderCall, unlocated].sort());
  } finally { await cleanup(); }
});

test("begin fails closed when the call's key cannot be written", async () => {
  const { journal, raw, cleanup } = await setup();
  try {
    const callId = randomUUID();
    await journal.begin(start(callId));
    await assert.rejects(journal.begin(start(callId)), /UNIQUE|constraint/i, "a duplicate key write rejects");
    const check = raw();
    try {
      check.exec("DROP TABLE inference_call_key");
      check.exec("CREATE TABLE inference_call_key (call_id TEXT PRIMARY KEY, secret BLOB NOT NULL CHECK (0), created_at TEXT NOT NULL)");
    } finally { check.close(); }
    const refused = randomUUID();
    await assert.rejects(journal.begin(start(refused)));
    const after = raw();
    try { assert.equal(after.prepare("SELECT count(*) AS n FROM inference_call_journal WHERE call_id = ?").get(refused).n, 0, "no entry without its key"); }
    finally { after.close(); }
  } finally { await cleanup(); }
});

test("a shred erases the case's journal keys and references with the reconciler stopped", async () => {
  const { db, store, journal, located, files, raw, cleanup } = await setup();
  try {
    db.prepare("INSERT INTO cases VALUES (?, ?, ?, 1, ?)").run("KEPT-JOURNAL-CASE-1", "kept need", "officer-case-001", "2026-12-01T08:00:00Z");
    registerCasePartition(db, CASE, "officer-case-001");
    const shredded = [randomUUID(), randomUUID()], kept = randomUUID();
    for (const callId of shredded) await located.begin(start(callId));
    await journal.settle(ref(shredded[0]), outcome);
    await located.begin(start(kept, "KEPT-JOURNAL-CASE-1"));

    assert.equal(await journal.eraseCase(CASE), 2);
    assert.equal(await journal.eraseCase(CASE), 0, "erasing again is a no-op");
    assert.ok(!(await files()).toString("latin1").includes(CASE), "the case reference is gone from disk");
    const check = raw();
    try {
      assert.deepEqual(check.prepare("SELECT call_id FROM inference_call_key").all().map((row) => row.call_id), [kept]);
    } finally { check.close(); }
    await assert.rejects(journal.settle(ref(shredded[1]), outcome), /erased/, "an in-flight call can no longer settle");

    // The shredded calls belong to no case any more and are never read again; the other case's call still recovers.
    assert.deepEqual(await journal.open(CASE, 10), []);
    assert.deepEqual(await reconcileInferenceCallJournal(store, journal), { recovered: 1, confirmed: 0, deferred: 0, erased: 0, unrouted: 0 });
    assert.deepEqual(db.prepare("SELECT case_reference FROM inference_calls").all().map((row) => row.case_reference), ["KEPT-JOURNAL-CASE-1"]);
  } finally { await cleanup(); }
});

test("reconciliation pages past more open calls than one batch, so unrouted calls never starve newer ones", async () => {
  const { db, store, journal, located, cleanup } = await setup();
  try {
    const recoverable = "RECOVER-JOURNAL-CASE", released = "RELEASED-JOURNAL-CASE";
    for (const reference of [recoverable, released]) {
      db.prepare("INSERT INTO cases VALUES (?, ?, ?, 1, ?)").run(reference, "synthetic need", "officer-case-001", "2026-12-01T08:00:00Z");
    }
    registerCasePartition(db, CASE, "officer-case-001");
    registerCasePartition(db, released, "officer-case-001");
    assert.ok(releaseCasePartition(db, released));
    // Five calls for an active partition sort first and stay open; the calls that can close sort after them.
    for (let n = 1; n <= 5; n++) await located.begin(start(`00000000-0000-4000-8000-00000000000${n}`));
    await bindJournalToStore(journal, { kind: "case-partition", partitionId: `case_${released}` })
      .begin(start("ffffffff-ffff-4fff-8fff-fffffffffffe", released));
    await located.begin(start("ffffffff-ffff-4fff-8fff-ffffffffffff", recoverable));

    const options = { limit: 2 };
    assert.deepEqual(await reconcileInferenceCallJournal(store, journal, options), { recovered: 1, confirmed: 0, deferred: 0, erased: 1, unrouted: 5 });
    assert.deepEqual(db.prepare("SELECT case_reference FROM inference_calls").all().map((row) => row.case_reference), [recoverable]);
    assert.deepEqual(await reconcileInferenceCallJournal(store, journal, options), { recovered: 0, confirmed: 0, deferred: 0, erased: 0, unrouted: 5 });
    assert.equal((await journal.open(CASE, 2, "00000000-0000-4000-8000-000000000004")).length, 1, "open pages after a call id");
  } finally { await cleanup(); }
});

test("a live call in a separate tender store is neither copied into the shared workspace nor erased by the shared reconciler", async () => {
  const { db, store, journal, raw, cleanup } = await setup();
  try {
    // Same process, same journal; the call runs in a tender partition's own store and its case is not in the shared map.
    const callId = randomUUID(), tenderCase = "TENDER-CASE-SYNTHETIC";
    await journal.begin(start(callId, tenderCase));
    const keys = () => { const check = raw(); try { return check.prepare("SELECT count(*) AS n FROM inference_call_key").get().n; } finally { check.close(); } };

    // The shared reconciler visits only the shared workspace's own cases, so it never reads this call.
    assert.deepEqual(await reconcileInferenceCallJournal(store, journal), { recovered: 0, confirmed: 0, deferred: 0, erased: 0, unrouted: 0 });
    assert.equal(db.prepare("SELECT count(*) AS n FROM inference_calls").get().n, 0, "no interrupted copy in the shared workspace");
    assert.equal(keys(), 1, "the key is not erased while the call may still be live");

    // The call then settles in its tender store; the shared reconciler still leaves it alone.
    await journal.settle(ref(callId, tenderCase), outcome);
    const [settled] = await journal.open(tenderCase, 10);
    assert.equal(settled.outcome.outcome, "answered");
    assert.deepEqual(await reconcileInferenceCallJournal(store, journal), { recovered: 0, confirmed: 0, deferred: 0, erased: 0, unrouted: 0 });
    assert.equal(db.prepare("SELECT count(*) AS n FROM inference_calls").get().n, 0);
    assert.equal(keys(), 1);
  } finally { await cleanup(); }
});

test("a call's owning store is sealed with it, and only a call located in the shared workspace is recovered there", async () => {
  const { db, store, journal, raw, cleanup } = await setup();
  try {
    const keys = () => { const check = raw(); try { return check.prepare("SELECT count(*) AS n FROM inference_call_key").get().n; } finally { check.close(); } };
    const shared = bindJournalToStore(journal, { kind: "shared" });
    const tender = bindJournalToStore(journal, { kind: "tender-partition", workspaceId: "TENDER-LOCATOR-SYNTHETIC" });
    const sharedCall = randomUUID(), tenderCall = randomUUID(), unlocated = randomUUID();
    await shared.begin(start(sharedCall));
    // Same case reference: only the routing context's locator, not the reference, says where each call ran.
    await tender.begin(start(tenderCall));
    await journal.begin(start(unlocated));
    const check = raw();
    try {
      const entries = JSON.stringify(check.prepare("SELECT entry_json FROM inference_call_journal").all());
      for (const secret of ["TENDER-LOCATOR-SYNTHETIC", "tender-partition", "shared"]) assert.ok(!entries.includes(secret), `${secret} is sealed`);
    } finally { check.close(); }
    const open = new Map((await journal.open(CASE, 10)).map((call) => [call.callId, call.store]));
    assert.deepEqual(open.get(tenderCall), { kind: "tender-partition", workspaceId: "TENDER-LOCATOR-SYNTHETIC" });
    assert.equal(open.get(unlocated), undefined);

    // Only the call located in the shared workspace is recovered; the tender and unlocated calls stay sealed.
    assert.deepEqual(await reconcileInferenceCallJournal(store, journal), { recovered: 1, confirmed: 0, deferred: 0, erased: 0, unrouted: 2 });
    assert.deepEqual(db.prepare("SELECT call_id FROM inference_calls").all().map((row) => row.call_id), [sharedCall]);
    assert.equal(keys(), 2, "the tender and unlocated calls keep their keys");
  } finally { await cleanup(); }
});

test("a store binding cannot be substituted: another store's or another case's locator is refused at begin", async () => {
  const { journal, raw, cleanup } = await setup();
  try {
    const shared = bindJournalToStore(journal, { kind: "shared" });
    await assert.rejects(shared.begin({ ...start(randomUUID()), store: { kind: "tender-partition", workspaceId: "TENDER-OTHER-SYNTHETIC" } }),
      /does not match the store/);
    const otherCase = bindJournalToStore(journal, { kind: "case-partition", partitionId: "case_OTHER-CASE-1" });
    await assert.rejects(otherCase.begin(start(randomUUID())), /does not belong to the call's case/);
    // An unbound journal still refuses a client-supplied locator for another case's partition, and malformed ones.
    await assert.rejects(journal.begin({ ...start(randomUUID()), store: { kind: "case-partition", partitionId: "case_OTHER-CASE-1" } }),
      /does not belong to the call's case/);
    await assert.rejects(journal.begin({ ...start(randomUUID()), store: { kind: "shared", workspaceId: "x" } }), /not a store locator/);
    await assert.rejects(journal.begin({ ...start(randomUUID()), store: { kind: "tender-partition", workspaceId: "../shared" } }), /not a store locator/);
    const check = raw();
    try { assert.equal(check.prepare("SELECT count(*) AS n FROM inference_call_journal").get().n, 0, "nothing was journaled"); } finally { check.close(); }
    assert.throws(() => bindJournalToStore(journal, { kind: "workspace" }), /Invalid journal store binding/);
  } finally { await cleanup(); }
});

test("a located call is routed only to its own store while the case map and tender registry still assign it there", () => {
  const root = new DatabaseSync(":memory:");
  try {
    initializeWorkspace(root);
    const TENDER = "TENDER-ROUTE-SYNTHETIC", MAPPED = "ROUTE-MAPPED-1", RELEASED = "ROUTE-RELEASED-1";
    registerTenderPartition(root, TENDER, "synthetic-test");
    registerCasePartition(root, MAPPED, "officer-case-001");
    registerCasePartition(root, RELEASED, "officer-case-001");
    releaseCasePartition(root, RELEASED);
    const shared = { kind: "shared" }, tender = { kind: "tender-partition", workspaceId: TENDER };
    const mapped = { kind: "case-partition", partitionId: `case_${MAPPED}` };
    const call = (caseReference, store) => ({ ...start(randomUUID(), caseReference), instance: "x", outcome: null, ...(store ? { store } : {}) });
    const route = (caseReference, store, self) => journaledCallRoute(root, call(caseReference, store), self);

    assert.deepEqual(route(CASE, shared, shared), { route: "recover" });
    assert.deepEqual(route(CASE, tender, tender), { route: "recover" });
    assert.deepEqual(route(MAPPED, mapped, mapped), { route: "recover" });
    // Never redirected to the store doing the reconciling.
    assert.deepEqual(route(CASE, tender, shared), { route: "defer", reason: "other-store" });
    assert.deepEqual(route(MAPPED, mapped, shared), { route: "defer", reason: "other-store" });
    // The authority no longer assigns the call's case to its store.
    assert.deepEqual(route(MAPPED, shared, shared), { route: "defer", reason: "mismatched" });
    assert.deepEqual(route(RELEASED, shared, shared), { route: "defer", reason: "mismatched" });
    // A tender store's cases are its own: a colliding reference in the shared case map neither redirects nor erases them.
    assert.deepEqual(route(MAPPED, tender, tender), { route: "recover" });
    assert.deepEqual(route(RELEASED, tender, tender), { route: "recover" });
    assert.deepEqual(route(RELEASED, tender, shared), { route: "defer", reason: "other-store" });
    assert.deepEqual(route("ROUTE-UNMAPPED-1", { kind: "case-partition", partitionId: "case_ROUTE-UNMAPPED-1" },
      { kind: "case-partition", partitionId: "case_ROUTE-UNMAPPED-1" }), { route: "defer", reason: "mismatched" });
    // A sealed locator naming another case's partition is never trusted, even by that partition.
    assert.deepEqual(journaledCallRoute(root, { ...call(CASE), store: mapped }, mapped), { route: "defer", reason: "mismatched" });
    // A released tender is no longer registered.
    releaseTenderWorkspace(root, TENDER);
    assert.deepEqual(route(CASE, tender, tender), { route: "defer", reason: "unknown-store" });
    // Legacy and unbound calls are never routed by their case reference.
    assert.deepEqual(route(CASE, undefined, shared), { route: "defer", reason: "unlocated" });
    // A call located in a released case partition is erased by any reconciler; an unlocated one never is.
    assert.deepEqual(route(RELEASED, { kind: "case-partition", partitionId: `case_${RELEASED}` }, shared), { route: "erase", reason: "released" });
    assert.deepEqual(route(RELEASED, undefined, shared), { route: "defer", reason: "unlocated" });
    requireCasePartitions(root, "synthetic-test");
    assert.deepEqual(route(CASE, shared, shared), { route: "defer", reason: "unretained" });
    assert.throws(() => journalStoreLocatorOf(null, CASE), /not a store locator/);
  } finally { root.close(); }
});

test("once partitions are required, an unmapped case's call stays sealed rather than entering the unretained shared workspace", async () => {
  const { db, store, journal, located, raw, cleanup } = await setup();
  try {
    requireCasePartitions(db, "synthetic-test");
    const callId = randomUUID();
    await located.begin(start(callId));
    assert.deepEqual(await reconcileInferenceCallJournal(store, journal), { recovered: 0, confirmed: 0, deferred: 0, erased: 0, unrouted: 1 });
    assert.equal(db.prepare("SELECT count(*) AS n FROM inference_calls").get().n, 0);
    const check = raw();
    try { assert.equal(check.prepare("SELECT count(*) AS n FROM inference_call_key").get().n, 1); } finally { check.close(); }
  } finally { await cleanup(); }
});

test("retention expiry erases an active mapped case's journal keys without the reconciler, and confirms it on the secondary", async () => {
  const startedAt = "2026-03-01T09:00:00.000Z", due = "2026-03-02T09:00:00.000Z";
  const { db, store, journal, raw, cleanup } = await setup(syntheticJournalKeyExpiry({ CASE_LEDGER_SYNTHETIC_RETENTION_DAYS: "1" }));
  try {
    registerCasePartition(db, CASE, "officer-case-001");
    const expiring = randomUUID(), later = randomUUID();
    await journal.begin(start(expiring, CASE, startedAt));
    await journal.settle(ref(expiring), outcome);
    await journal.begin(start(later, CASE, "2026-03-01T10:00:00.000Z"));
    assert.equal(await journal.expiredKeys("2026-03-02T08:59:59.999Z"), 0);
    assert.equal(await journal.expiredKeys(due), 1);

    // The app's reconciler is not running; a lagging secondary still sees the due key until it catches up.
    const ledger = createMemoryCaseLedger();
    let replicated = await journal.expiredKeys(due), polls = 0;
    const secondary = {
      async role() { return "geo-secondary"; }, async heldKeys() { return 0; },
      async expiredKeys(now) { if (++polls === 2) replicated = await journal.expiredKeys(now); return replicated; },
      async erasedJournalKeys() { return 1; },
    };
    const counted = { retainKeys: journal.retainKeys, expiredKeys: journal.expiredKeys, erasedKeys: async () => 1 };
    const report = await runCaseRetention(ledger, {}, due, { journal: counted, secondary, pollMs: 1, timeoutMs: 1000 });
    assert.deepEqual(report.journal_keys, { erased: 1, primary_expired_remaining: 0 });
    assert.equal(report.secondary_erasure.confirmed, true);
    assert.equal(report.secondary_erasure.polls, 2);
    assert.equal(await journal.expiredKeys(due), 0);
    assert.equal(await journal.expiredKeys("2026-03-02T10:00:00.000Z"), 1, "a key not yet due survives");
    const check = raw();
    try {
      assert.deepEqual(check.prepare("SELECT call_id FROM inference_call_key").all().map((row) => row.call_id), [later]);
    } finally { check.close(); }

    const unconfigured = await runCaseRetention(ledger, {}, due);
    assert.deepEqual(unconfigured.journal_keys, { covered: false, reason: "no-call-journal-configured" });

    // When reconciliation resumes, the expired call is no longer readable by its case; the case's other call stays open.
    assert.deepEqual((await journal.open(CASE, 10)).map((call) => call.callId), [later]);
    assert.deepEqual(await reconcileInferenceCallJournal(store, journal), { recovered: 0, confirmed: 0, deferred: 0, erased: 0, unrouted: 1 });
  } finally { await cleanup(); }
});

test("journal key expiry is unset without a synthetic retention schedule, and invalid schedules are refused", () => {
  const call = start(randomUUID(), CASE, "2026-03-01T09:00:00.000Z");
  assert.equal(syntheticJournalKeyExpiry({})(call), null);
  assert.equal(syntheticJournalKeyExpiry({ CASE_LEDGER_SYNTHETIC_RETENTION_DAYS: "30" })(call), "2026-03-31T09:00:00.000Z");
  assert.throws(() => syntheticJournalKeyExpiry({ CASE_LEDGER_SYNTHETIC_RETENTION_DAYS: "0" }), /positive whole number/);
});

test("journal entries can hold only call metadata, never case content", async () => {
  const key = newJournalKey(), callId = randomUUID();
  const smuggled = { ...start(callId), instance: "this-process", prompt: "the tender's confidential pricing",
    model: { ...start(callId).model, apiKey: "secret-value" } };
  const read = journaledCall(callId, sealJournalEntry(key, callId, "started", smuggled), "answered",
    sealJournalEntry(key, callId, "answered", { ...outcome, answer: "drafted award letter", usage: { ...outcome.usage, text: "x" } }), key);
  const json = JSON.stringify(read);
  for (const content of ["prompt", "confidential", "apiKey", "\"answer\"", "award letter", "\"text\""]) assert.ok(!json.includes(content), `${content} is dropped`);
  assert.equal(read.caseReference, CASE);
  assert.equal(read.outcome.usage.inputTokens, 987654);

  assert.throws(() => sealJournalEntry(key, callId, "started", { ...smuggled, agentId: "x".repeat(257) }), /not call metadata/);
  assert.throws(() => sealJournalEntry(key, callId, "answered", { ...outcome, servedModel: { text: "content" } }), /not call metadata/);
  assert.throws(() => sealJournalEntry(key, callId, "answered", { ...outcome, usage: { inputTokens: "many" } }), /not call metadata/);
  const { journal, cleanup } = await setup();
  try {
    const refused = randomUUID();
    await assert.rejects(journal.begin({ ...start(refused), runId: "r".repeat(300) }), /not call metadata/);
    assert.deepEqual(await journal.open(CASE, 10), [], "nothing is journaled, so the model is not called");
  } finally { await cleanup(); }
});

test("retention erases journal and case keys independently in one run, and confirms shredded journal keys on the secondary", async () => {
  const due = "2026-03-02T09:00:00.000Z";
  const calls = [];
  const ledger = (fail) => ({
    async retain() { throw new Error("the deleted key ids are used"); },
    async retainKeyIds() { calls.push("cases"); if (fail) throw new Error("case keys unavailable"); return [randomUUID(), randomUUID()]; },
    async shreddedKeyIds() { return []; },
    async expiredKeys() { return 0; },
  });
  const verified = { async role() { return "geo-secondary"; }, async heldKeys() { return 0; } };
  const journal = (fail) => ({
    async retainKeys() { calls.push("journal"); if (fail) throw new Error("journal keys unavailable"); return 1; },
    async expiredKeys() { return 0; }, async erasedKeys() { return 7; },
  });
  await assert.rejects(runCaseRetention(ledger(true), {}, due, { journal: journal(false) }), (error) =>
    error instanceof AggregateError && error.errors.map((e) => e.message).join() === "case keys unavailable");
  assert.deepEqual(calls.splice(0), ["cases", "journal"], "journal keys are erased although case retention failed");
  await assert.rejects(runCaseRetention(ledger(false), {}, due, { journal: journal(true) }), /did not complete/);
  assert.deepEqual(calls.splice(0), ["cases", "journal"], "case keys are deleted although journal retention failed");

  // Shredded and reconciled journal keys carry no expiry; the secondary confirms them by its erased-key count.
  let seen = 5;
  const secondary = { ...verified, async expiredKeys() { return 0; }, async erasedJournalKeys() { return seen++; } };
  const report = await runCaseRetention(ledger(false), {}, due, { journal: journal(false), secondary, pollMs: 1, timeoutMs: 1000 });
  assert.deepEqual({ ...report.secondary_erasure, elapsed_ms: undefined }, {
    confirmed: true, remaining: 0, keys_deleted_on_primary: 2, keys_deleted_this_run: 2, deleted_keys_held_on_secondary: 0, polls: 3,
    elapsed_ms: undefined, method: "secondary-key-absence",
    journal_keys_erased_on_primary: 7, journal_keys_erased_on_secondary: 7,
  });
  const stuck = { ...verified, async expiredKeys() { return 0; }, async erasedJournalKeys() { return 6; } };
  const unconfirmed = await runCaseRetention(ledger(false), {}, due, { journal: journal(false), secondary: stuck, pollMs: 1, timeoutMs: 10 });
  assert.equal(unconfirmed.secondary_erasure.confirmed, false);
});

test("with journal retention configured, missing erased-key counts report the secondary as unconfirmed, never confirmed", async () => {
  const due = "2026-03-02T09:00:00.000Z";
  const ledger = { async retain() { return 0; }, async retainKeyIds() { return []; }, async shreddedKeyIds() { return []; },
    async expiredKeys() { return 0; } };
  const verified = { async role() { return "geo-secondary"; }, async heldKeys() { return 0; } };
  const counted = { async retainKeys() { return 0; }, async expiredKeys() { return 0; }, async erasedKeys() { return 3; } };
  const { erasedKeys: _, ...uncounted } = counted;
  // The secondary sees no due keys, which alone would have read as confirmed, but nothing proves shredded keys replicated.
  const secondaryCounted = { ...verified, async expiredKeys() { return 0; }, async erasedJournalKeys() { return 3; } };
  const secondaryUncounted = { ...verified, async expiredKeys() { return 0; } };
  for (const [journal, secondary] of [[uncounted, secondaryCounted], [counted, secondaryUncounted], [uncounted, secondaryUncounted]]) {
    const report = await runCaseRetention(ledger, {}, due, { journal, secondary, pollMs: 1, timeoutMs: 10 });
    assert.equal(report.secondary_erasure.confirmed, false);
    assert.equal(report.secondary_erasure.reason, "journal-erased-key-counts-unavailable");
  }
  const confirmed = await runCaseRetention(ledger, {}, due, { journal: counted, secondary: secondaryCounted, pollMs: 1, timeoutMs: 10 });
  assert.equal(confirmed.secondary_erasure.confirmed, true);
});

test("a case fence serialises begin with eraseCase: an earlier begin is erased, a later one is refused, across processes", async () => {
  const { directory, journal, files, raw, cleanup } = await setup();
  const other = sqliteCallJournal(join(directory, "calls.sqlite"), "another-process");
  try {
    const before = randomUUID(), after = randomUUID(), unrelated = randomUUID();
    await other.begin(start(before));
    await other.begin(start(unrelated, "OTHER-FENCE-CASE"));
    assert.equal(await journal.eraseCase(CASE), 1, "a begin committed before the erasure is included in it");
    await assert.rejects(other.begin(start(after)), /shredded/, "a begin after the erasure is refused");
    await assert.rejects(journal.begin(start(randomUUID())), /shredded/);
    await other.begin(start(randomUUID(), "OTHER-FENCE-CASE"));
    assert.equal(await journal.eraseCase(CASE), 0, "erasing a fenced case again is a no-op");

    const check = raw();
    try {
      assert.equal(check.prepare("SELECT count(*) AS n FROM inference_call_key WHERE case_reference = ?").get(CASE).n, 0);
      assert.equal(check.prepare("SELECT count(*) AS n FROM inference_call_journal WHERE call_id = ?").get(after).n, 0);
      assert.throws(() => check.exec("DELETE FROM inference_call_case_fence"), /permanent/);
      assert.throws(() => check.exec("UPDATE inference_call_case_fence SET fenced_at = 'x'"), /permanent/);
    } finally { check.close(); }
    assert.ok(!(await files()).toString("latin1").includes(CASE), "the fence keeps no case reference in clear");
  } finally { await other.close(); await cleanup(); }
});

test("journal reads and writes are bound to one case: another case's calls cannot be read, settled, closed or erased", async () => {
  const { db, store, journal, located, raw, cleanup } = await setup();
  try {
    const OTHER = "OTHER-ISOLATED-CASE-1";
    db.prepare("INSERT INTO cases VALUES (?, ?, ?, 1, ?)").run(OTHER, "other need", "officer-case-001", "2026-12-01T08:00:00Z");
    const mine = randomUUID(), theirs = randomUUID();
    await located.begin(start(mine));
    await located.begin(start(theirs, OTHER));
    assert.deepEqual((await journal.open(CASE, 10)).map((call) => call.callId), [mine]);
    assert.deepEqual((await journal.open(OTHER, 10)).map((call) => call.callId), [theirs]);
    await assert.rejects(journal.settle(ref(theirs, CASE), outcome), /erased/, "a call settles only under its own case");
    await journal.reconciled(CASE, [theirs]);
    assert.deepEqual((await journal.open(OTHER, 10)).map((call) => call.callId), [theirs], "another case's call stays open");
    const check = raw();
    try {
      assert.equal(check.prepare("SELECT count(*) AS n FROM inference_call_key WHERE call_id = ?").get(theirs).n, 1, "and keeps its key");
      assert.equal(check.prepare("SELECT count(*) AS n FROM inference_call_journal WHERE call_id = ? AND event = 'answered'").get(theirs).n, 0);
    } finally { check.close(); }
    assert.deepEqual(await reconcileInferenceCallJournal(store, journal), { recovered: 2, confirmed: 0, deferred: 0, erased: 0, unrouted: 0 });
  } finally { await cleanup(); }
});

test("a key row's store binding authenticates the sealed locator: a fixed, unsubstitutable, case-bound binding", async () => {
  const { db, store, journal, located, raw, cleanup } = await setup();
  try {
    const tender = bindJournalToStore(journal, { kind: "tender-partition", workspaceId: "TENDER-BINDING-SYNTHETIC" });
    const sharedCall = randomUUID(), tenderCall = randomUUID();
    await located.begin(start(sharedCall));
    await tender.begin(start(tenderCall));
    const check = raw();
    try {
      const rows = new Map(check.prepare("SELECT call_id, secret, store_binding FROM inference_call_key").all()
        .map((row) => [row.call_id, row]));
      assert.equal(rows.get(sharedCall).store_binding.length, 32);
      assert.throws(() => check.prepare("UPDATE inference_call_key SET store_binding = ? WHERE call_id = ?")
        .run(rows.get(tenderCall).store_binding, sharedCall), /fixed/, "a live key row cannot change");
      // Rewriting the row around the trigger with the tender call's binding does not authenticate the shared locator.
      const swapped = rows.get(sharedCall);
      check.prepare("DELETE FROM inference_call_key WHERE call_id = ?").run(sharedCall);
      check.prepare("INSERT INTO inference_call_key (call_id, secret, case_reference, created_at, store_binding) VALUES (?, ?, ?, ?, ?)")
        .run(sharedCall, swapped.secret, CASE, new Date().toISOString(), rows.get(tenderCall).store_binding);
    } finally { check.close(); }
    const open = new Map((await journal.open(CASE, 10)).map((call) => [call.callId, call]));
    assert.deepEqual(open.get(sharedCall), { callId: sharedCall, unreadable: true });
    assert.equal(open.get(tenderCall).store.kind, "tender-partition");
    assert.deepEqual(await reconcileInferenceCallJournal(store, journal), { recovered: 0, confirmed: 0, deferred: 0, erased: 0, unrouted: 2 });
    assert.equal(db.prepare("SELECT count(*) AS n FROM inference_calls").get().n, 0, "an unauthenticated call is never recovered");
  } finally { await cleanup(); }
});

test("a key row moved to another case, or a located entry under a pre-binding key, is never recovered by locator", async () => {
  const { db, store, journal, located, raw, cleanup } = await setup();
  try {
    const OTHER = "OTHER-MOVED-CASE-1";
    db.prepare("INSERT INTO cases VALUES (?, ?, ?, 1, ?)").run(OTHER, "other need", "officer-case-001", "2026-12-01T08:00:00Z");
    const moved = randomUUID(), legacy = randomUUID();
    await located.begin(start(moved));
    await located.begin(start(legacy));
    const check = raw();
    try {
      const rewrite = (callId, caseReference, binding) => {
        const row = check.prepare("SELECT secret, store_binding FROM inference_call_key WHERE call_id = ?").get(callId);
        check.prepare("DELETE FROM inference_call_key WHERE call_id = ?").run(callId);
        check.prepare("INSERT INTO inference_call_key (call_id, secret, case_reference, created_at, store_binding) VALUES (?, ?, ?, ?, ?)")
          .run(callId, row.secret, caseReference, new Date().toISOString(), binding === undefined ? row.store_binding : binding);
      };
      rewrite(moved, OTHER);
      // A key written before bindings existed: its sealed locator is not trusted, so the call is unlocated.
      rewrite(legacy, CASE, null);
    } finally { check.close(); }
    assert.deepEqual(await journal.open(OTHER, 10), [{ callId: moved, unreadable: true }]);
    const [unlocated] = await journal.open(CASE, 10);
    assert.equal(unlocated.callId, legacy);
    assert.equal(unlocated.store, undefined);
    assert.deepEqual(await reconcileInferenceCallJournal(store, journal), { recovered: 0, confirmed: 0, deferred: 0, erased: 0, unrouted: 2 });
  } finally { await cleanup(); }
});

test("a tender or case partition recovers its own calls only, validated against the shared authority's current map", async () => {
  const { db: root, store: authority, journal, raw, cleanup } = await setup();
  const partitionStore = (reference) => {
    const db = new DatabaseSync(":memory:");
    initializeWorkspace(db);
    db.prepare("INSERT INTO cases VALUES (?, ?, ?, 1, ?)").run(reference, "synthetic need", "officer-case-001", "2026-12-01T08:00:00Z");
    return { db, store: { run: async (work) => work(db) } };
  };
  const TENDER = "TENDER-SELF-SYNTHETIC", TENDER_CASE = "TENDER-SELF-CASE-1", MAPPED = "PARTITION-SELF-CASE-1";
  const tenderStore = partitionStore(TENDER_CASE), caseStore = partitionStore(MAPPED);
  try {
    registerTenderPartition(root, TENDER, "synthetic-test");
    registerCasePartition(root, MAPPED, "officer-case-001");
    const tenderSelf = { kind: "tender-partition", workspaceId: TENDER };
    const caseSelf = { kind: "case-partition", partitionId: `case_${MAPPED}` };
    const tenderCall = randomUUID(), sharedCall = randomUUID(), caseCall = randomUUID(), inFlight = randomUUID();
    await bindJournalToStore(journal, tenderSelf).begin(start(tenderCall, TENDER_CASE));
    // Same reference, located in the shared workspace: the tender reconciler does not take it.
    await bindJournalToStore(journal, { kind: "shared" }).begin(start(sharedCall, TENDER_CASE));
    await bindJournalToStore(journal, caseSelf).begin(start(caseCall, MAPPED));
    await assert.rejects(reconcileInferenceCallJournal(tenderStore.store, journal, { self: tenderSelf }), /shared authority/);
    // A partition waits the lease for every call, this instance's included.
    assert.deepEqual(await reconcileInferenceCallJournal(tenderStore.store, journal, { self: tenderSelf, authority }),
      { recovered: 0, confirmed: 0, deferred: 2, erased: 0, unrouted: 0 });
    const lapsed = { staleAfterMs: 0 };

    // The shared-located call is left to the shared reconciler, so the tender reconciler does not count it unrouted.
    assert.deepEqual(await reconcileInferenceCallJournal(tenderStore.store, journal, { ...lapsed, self: tenderSelf, authority }),
      { recovered: 1, confirmed: 0, deferred: 0, erased: 0, unrouted: 0 });
    assert.deepEqual(tenderStore.db.prepare("SELECT call_id FROM inference_calls").all().map((row) => row.call_id), [tenderCall]);
    assert.deepEqual(await reconcileInferenceCallJournal(caseStore.store, journal, { ...lapsed, self: caseSelf, authority }),
      { recovered: 1, confirmed: 0, deferred: 0, erased: 0, unrouted: 0 });
    assert.deepEqual(caseStore.db.prepare("SELECT call_id FROM inference_calls").all().map((row) => row.call_id), [caseCall]);
    assert.equal(root.prepare("SELECT count(*) AS n FROM inference_calls").get().n, 0, "nothing falls back to the shared workspace");

    // A call in flight when its partition is released is erased, not recovered, and can no longer settle.
    await bindJournalToStore(journal, caseSelf).begin(start(inFlight, MAPPED));
    assert.ok(releaseCasePartition(root, MAPPED));
    assert.deepEqual(await reconcileInferenceCallJournal(caseStore.store, journal, { ...lapsed, self: caseSelf, authority }),
      { recovered: 0, confirmed: 0, deferred: 0, erased: 1, unrouted: 0 });
    await assert.rejects(journal.settle(ref(inFlight, MAPPED), outcome), /erased/);
    assert.equal(caseStore.db.prepare("SELECT count(*) AS n FROM inference_calls").get().n, 1);

    // Once the tender is released, its remaining calls are deferred rather than recovered anywhere.
    const late = randomUUID();
    await bindJournalToStore(journal, tenderSelf).begin(start(late, TENDER_CASE));
    releaseTenderWorkspace(root, TENDER);
    assert.deepEqual(await reconcileInferenceCallJournal(tenderStore.store, journal, { ...lapsed, self: tenderSelf, authority }),
      { recovered: 0, confirmed: 0, deferred: 0, erased: 0, unrouted: 1 });
    const check = raw();
    try { assert.equal(check.prepare("SELECT count(*) AS n FROM inference_call_key WHERE call_id = ?").get(late).n, 1); } finally { check.close(); }
  } finally { tenderStore.db.close(); caseStore.db.close(); await cleanup(); }
});