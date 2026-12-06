import { test } from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { changedRows } from "../../src/storage/changeset.ts";
import {
  createMemoryLedgerRepository, openLedgerWorkspace, snapshotChange, verifyChain,
} from "../../src/storage/ledger-store.ts";
import { initializeWorkspace } from "../../src/storage/initialize.ts";
import { openLocalWorkspace } from "../../src/storage/workspace.ts";
import { createMemoryCaseLedger, openCaseLedgerWorkspace } from "../../src/storage/case-ledger.ts";
import { offerAudit } from "../../src/officer-workspace/offers.ts";
import {
  applyPrivacyRetention, beginPrivacyAccess, finishPrivacyAccess, resolvePrivacyAuditPolicy,
} from "../../src/identity/privacy-audit.ts";

const fixture = (db) => {
  db.exec(`CREATE TABLE IF NOT EXISTS items (id INTEGER PRIMARY KEY AUTOINCREMENT, label TEXT, amount REAL, raw BLOB, note TEXT);
    CREATE TABLE IF NOT EXISTS item_events (seq INTEGER PRIMARY KEY AUTOINCREMENT, item INTEGER, kind TEXT);
    CREATE TRIGGER IF NOT EXISTS item_inserted AFTER INSERT ON items BEGIN INSERT INTO item_events (item, kind) VALUES (NEW.id, 'inserted'); END;`);
};

function legacyOfferWorkspace(db) {
  initializeWorkspace(db);
  db.prepare(`INSERT INTO offer_confirmations (action_id, confirmation_json, resolved_at, tender_id)
    VALUES ('fixture-offer-A-v2', '{"confirmed":true}', '2020-04-30T00:00:01.000Z', 'SYN-REVIEW-001')`).run();
  // Legacy evidence and confirmations had no tender column, so objects that read it are not recreated.
  const objects = db.prepare(`SELECT sql FROM sqlite_master WHERE tbl_name IN
    ('offer_submissions', 'offer_submission_evidence', 'offer_confirmations')
    AND type IN ('index', 'trigger') AND sql IS NOT NULL
    AND NOT (tbl_name <> 'offer_submissions' AND instr(sql, 'tender_id') > 0) ORDER BY type, name`).all();
  db.exec(`PRAGMA foreign_keys = OFF;
    CREATE TABLE offer_submissions_legacy (
      action_id TEXT PRIMARY KEY, tender_id TEXT NOT NULL, supplier_org TEXT NOT NULL, actor_id TEXT NOT NULL,
      offer_version TEXT NOT NULL, signed_version TEXT NOT NULL, amount_eur INTEGER NOT NULL, payload TEXT NOT NULL,
      evidence_ids_json TEXT NOT NULL, request_hash TEXT NOT NULL, status TEXT NOT NULL, accepted INTEGER NOT NULL,
      signature_mode TEXT NOT NULL, secondary_confirmation TEXT NOT NULL, confirmation_within_timeout INTEGER NOT NULL,
      acknowledged INTEGER NOT NULL, reason TEXT NOT NULL, created_at TEXT NOT NULL,
      case_limits_version TEXT, case_policy_version TEXT, action_kind TEXT NOT NULL DEFAULT 'submit'
    );
    INSERT INTO offer_submissions_legacy SELECT * FROM offer_submissions;
    CREATE TABLE offer_submission_evidence_legacy (
      action_id TEXT NOT NULL REFERENCES offer_submissions_legacy(action_id), evidence_id TEXT NOT NULL,
      content_snapshot TEXT NOT NULL, content_sha256 TEXT NOT NULL, PRIMARY KEY (action_id, evidence_id)
    );
    INSERT INTO offer_submission_evidence_legacy SELECT action_id, evidence_id, content_snapshot, content_sha256
      FROM offer_submission_evidence;
    CREATE TABLE offer_confirmations_legacy (
      action_id TEXT PRIMARY KEY REFERENCES offer_submissions_legacy(action_id), confirmation_json TEXT NOT NULL, resolved_at TEXT NOT NULL
    );
    INSERT INTO offer_confirmations_legacy SELECT action_id, confirmation_json, resolved_at FROM offer_confirmations;
    DROP TABLE offer_submission_evidence;
    DROP TABLE offer_confirmations;
    DROP TABLE offer_submissions;
    ALTER TABLE offer_submissions_legacy RENAME TO offer_submissions;
    ALTER TABLE offer_submission_evidence_legacy RENAME TO offer_submission_evidence;
    ALTER TABLE offer_confirmations_legacy RENAME TO offer_confirmations;`);
  for (const object of objects) db.exec(object.sql);
  db.exec("PRAGMA foreign_keys = ON");
}

async function seeded(initialize, options) {
  const repository = createMemoryLedgerRepository(options);
  const db = new DatabaseSync(":memory:");
  initialize(db);
  await repository.append(snapshotChange(db, "test-genesis"));
  db.close();
  return repository;
}

// Each replica is a separate workspace over the same repository, as two container replicas would be.
const replica = (repository, initialize) => openLedgerWorkspace({ ...repository, close: async () => {} }, initialize);

test("a small concurrent load converges with a valid chain and every conflicted write retried to commit", async () => {
  const { memoryLoadTarget, runLedgerLoadTest } = await import("../../src/storage/ledger-load-test.ts");
  const target = await memoryLoadTarget(2);
  const result = await runLedgerLoadTest({
    replicas: 3, operationsPerReplica: 12, hotShare: 0.3, readShare: 0.3, maxAttempts: 20, openRepository: target.openRepository,
  });
  assert.equal(result.converged, true);
  assert.equal(result.writes_failed_after_retries, 0);
  assert.ok(result.conflicts > 0, "concurrent replicas genuinely contend");
  assert.equal(result.inserted_observed, result.inserted_committed);
  assert.equal(target.chain().verified, true);
});

test("the changeset parser names the primary key of every changed row, including trigger-written rows", () => {
  const db = new DatabaseSync(":memory:");
  fixture(db);
  db.exec("CREATE TABLE pairs (a TEXT, b INTEGER, v TEXT, PRIMARY KEY (a, b))");
  db.prepare("INSERT INTO items (label) VALUES (?)").run("seed");
  db.exec("INSERT INTO pairs VALUES ('x', 1, 'old')");
  const session = db.createSession();
  db.prepare("INSERT INTO items (label, amount, raw) VALUES (?, ?, ?)").run("new", 1.5, Buffer.from([1, 2]));
  db.exec("UPDATE pairs SET v = 'new' WHERE a = 'x'; DELETE FROM items WHERE id = 1");
  const rows = changedRows(session.changeset()).map((row) => `${row.table}:${row.key.map(String).join("|")}`).sort();
  session.close();
  assert.deepEqual(rows, ["item_events:2", "items:1", "items:2", "pairs:x|1"]);
});

test("replicas converge on every value type without replaying triggers, and stale writes are conflicts", async () => {
  const repository = await seeded(fixture);
  const a = await replica(repository, fixture);
  const b = await replica(repository, fixture);
  try {
    const big = 9007199254740993n;
    // exec avoids node:sqlite converting the returned rowid to a JavaScript number.
    await a.run((db) => db.exec(`INSERT INTO items (id, label, amount, raw, note) VALUES (${big}, 'exact', 0.1, x'00ff', NULL)`));
    const seen = await b.run((db) => {
      const select = db.prepare("SELECT * FROM items WHERE id = ?");
      select.setReadBigInts(true);
      const sequence = db.prepare("SELECT seq FROM sqlite_sequence WHERE name = 'items'");
      sequence.setReadBigInts(true);
      return { item: select.get(big), events: db.prepare("SELECT COUNT(*) AS n FROM item_events").get().n, next: sequence.get().seq };
    });
    assert.equal(seen.item.id, big);
    assert.equal(seen.item.amount, 0.1);
    assert.deepEqual([...seen.item.raw], [0, 255]);
    assert.equal(seen.item.note, null);
    assert.equal(seen.events, 1, "the trigger row replicates once and does not fire again on the other replica");
    assert.equal(BigInt(seen.next), big);

    // A write that loses the race is rejected, repaired from SQL, and succeeds when retried.
    const order = [];
    const writes = await Promise.allSettled([
      a.run((db) => { db.exec("UPDATE items SET label = 'from-a'"); order.push("a"); }),
      b.run((db) => { db.exec("UPDATE items SET label = 'from-b'"); order.push("b"); }),
    ]);
    const rejected = writes.filter((w) => w.status === "rejected");
    assert.equal(rejected.length, 1);
    assert.match(rejected[0].reason.message, /Checkpoint conflict/);
    const loser = writes[0].status === "rejected" ? a : b;
    const winner = writes[0].status === "rejected" ? "from-b" : "from-a";
    assert.equal(await loser.run((db) => db.prepare("SELECT label FROM items").get().label), winner,
      "the rejected local write is discarded before the next operation");
    await loser.run((db) => db.exec("UPDATE items SET label = 'retried'"));
    assert.equal(await (loser === a ? b : a).run((db) => db.prepare("SELECT label FROM items").get().label), "retried");
    assert.deepEqual(verifyChain(repository.changes), { verified: true, changes: repository.changes.length, failure: null });
  } finally {
    await a.close();
    await b.close();
  }
});

test("a read-only operation appends nothing, and a failed operation leaves no local trace", async () => {
  const repository = await seeded(fixture);
  const store = await replica(repository, fixture);
  try {
    const before = repository.changes.length;
    const { commit } = await store.commit((db) => db.prepare("SELECT COUNT(*) AS n FROM items").get());
    assert.equal(repository.changes.length, before);
    assert.equal(commit.version, before);
    await assert.rejects(store.run((db) => { db.exec("INSERT INTO items (label) VALUES ('half')"); throw new Error("boom"); }), /boom/);
    assert.equal(await store.run((db) => db.prepare("SELECT COUNT(*) AS n FROM items").get().n), 0);
    assert.equal(repository.changes.length, before);
  } finally {
    await store.close();
  }
});

test("a schema change is committed with every live row and rebuilds other replicas", async () => {
  const repository = await seeded(fixture);
  const a = await replica(repository, fixture);
  const b = await replica(repository, fixture);
  try {
    await a.run((db) => db.exec("INSERT INTO items (label) VALUES ('kept')"));
    await a.run((db) => db.exec("ALTER TABLE items ADD COLUMN owner TEXT DEFAULT 'nobody'; CREATE INDEX items_label ON items(label)"));
    assert.notEqual(repository.changes.at(-1).schema, null);
    const row = await b.run((db) => db.prepare("SELECT label, owner FROM items").get());
    assert.deepEqual({ ...row }, { label: "kept", owner: "nobody" });
    assert.equal(await b.run((db) => db.prepare("SELECT COUNT(*) AS n FROM sqlite_master WHERE name = 'item_inserted'").get().n), 1);
  } finally {
    await a.close();
    await b.close();
  }
});

test("an empty ledger is never silently initialized", async () => {
  await assert.rejects(openLedgerWorkspace(createMemoryLedgerRepository(), fixture), /import the checkpoint/);
});

test("the real workspace schema replicates between replicas", async () => {
  const repository = await seeded(initializeWorkspace);
  const a = await replica(repository, initializeWorkspace);
  const b = await replica(repository, initializeWorkspace);
  try {
    const tables = await a.run((db) => db.prepare("SELECT COUNT(*) AS n FROM sqlite_master WHERE type = 'table'").get().n);
    assert.ok(tables > 50);
    await a.run((db) => db.prepare("INSERT INTO cases VALUES (?, ?, ?, ?, ?)").run("CASE-LEDGER-1", "Ledger", "officer", 1, "2026-01-01T00:00:00Z"));
    assert.equal(await b.run((db) => db.prepare("SELECT need FROM cases WHERE reference = ?").get("CASE-LEDGER-1").need), "Ledger");
    assert.equal(verifyChain(repository.changes).verified, true);
  } finally {
    await a.close();
    await b.close();
  }
});

test("legacy offer actions migrate without losing evidence, confirmations or observation history", async () => {
  const directory = await mkdtemp(join(tmpdir(), "legacy-offer-actions-"));
  const path = join(directory, "workspace.sqlite");
  const db = new DatabaseSync(path);
  legacyOfferWorkspace(db);
  const originalEvents = db.prepare("SELECT COUNT(*) AS n FROM offer_events").get().n;
  db.close();
  let store;
  try {
    store = await openLocalWorkspace(path, initializeWorkspace);
    await store.run((workspace) => {
      const original = offerAudit(workspace, "SYN-REVIEW-001").submissions.find((entry) => entry.action_id === "fixture-offer-A-v2");
      assert.equal(original.confirmation.confirmed, true);
      assert.equal(original.protected_evidence.integrity, "verified");
      assert.equal(workspace.prepare("SELECT COUNT(*) AS n FROM offer_events").get().n, originalEvents);
      assert.deepEqual(workspace.prepare("PRAGMA foreign_key_check").all(), []);
      workspace.exec(`INSERT INTO offer_submissions
        SELECT action_id, 'SYN-LIMIT-001', supplier_org, actor_id, offer_version, signed_version, amount_eur, payload,
          evidence_ids_json, request_hash, status, accepted, signature_mode, secondary_confirmation,
          confirmation_within_timeout, acknowledged, reason, created_at, case_limits_version, case_policy_version, action_kind
        FROM offer_submissions WHERE tender_id = 'SYN-REVIEW-001' AND action_id = 'fixture-offer-A-v2'`);
      assert.equal(workspace.prepare("SELECT COUNT(*) AS n FROM offer_events").get().n, originalEvents + 1);
      assert.throws(() => workspace.prepare(`INSERT INTO offer_submission_evidence
        (action_id, evidence_id, content_snapshot, content_sha256, tender_id) VALUES (?, ?, ?, ?, ?)`)
        .run("fixture-offer-A-v2", "invalid", "x", "x", "NO-SUCH-CASE"), /FOREIGN KEY/);
    });
    await store.close();
    store = await openLocalWorkspace(path, initializeWorkspace);
    await store.run((workspace) => {
      assert.equal(workspace.prepare("SELECT COUNT(*) AS n FROM offer_events").get().n, originalEvents + 1);
      assert.equal(offerAudit(workspace, "SYN-REVIEW-001").submissions
        .find((entry) => entry.action_id === "fixture-offer-A-v2").protected_evidence.integrity, "verified");
      assert.deepEqual(workspace.prepare("PRAGMA foreign_key_check").all(), []);
    });
  } finally {
    await store?.close();
    await rm(directory, { recursive: true, force: true });
  }
});

test("legacy offer migration rejects orphaned evidence without replacing or dropping the original records", async () => {
  const directory = await mkdtemp(join(tmpdir(), "legacy-offer-invalid-"));
  const path = join(directory, "workspace.sqlite");
  const db = new DatabaseSync(path);
  legacyOfferWorkspace(db);
  db.exec("PRAGMA foreign_keys = OFF");
  db.prepare("INSERT INTO offer_submission_evidence VALUES (?, ?, ?, ?)")
    .run("missing-action", "orphan-evidence", "unmatched", "unmatched");
  const originalCount = db.prepare("SELECT COUNT(*) AS n FROM offer_submission_evidence").get().n;
  db.close();
  try {
    await assert.rejects(openLocalWorkspace(path, initializeWorkspace), /Cannot migrate orphaned offer evidence or confirmations/);
    const unchanged = new DatabaseSync(path);
    try {
      assert.equal(unchanged.prepare("SELECT COUNT(*) AS n FROM offer_submission_evidence").get().n, originalCount);
      assert.equal(unchanged.prepare("SELECT content_snapshot FROM offer_submission_evidence WHERE evidence_id = ?")
        .get("orphan-evidence").content_snapshot, "unmatched");
      assert.equal(unchanged.prepare("SELECT pk FROM pragma_table_info('offer_submissions') WHERE name = 'action_id'").get().pk, 1);
      assert.equal(unchanged.prepare("SELECT COUNT(*) AS n FROM sqlite_master WHERE name LIKE '%_scoped'").get().n, 0);
    } finally { unchanged.close(); }
  } finally { await rm(directory, { recursive: true, force: true }); }
});

test("legacy offer actions migrate through the workspace ledger and replicate their composite identities", async () => {
  const repository = await seeded(legacyOfferWorkspace);
  const a = await replica(repository, initializeWorkspace);
  const b = await replica(repository, initializeWorkspace);
  try {
    const original = await b.run((db) => offerAudit(db, "SYN-REVIEW-001").submissions
      .find((entry) => entry.action_id === "fixture-offer-A-v2"));
    assert.equal(original.confirmation.confirmed, true);
    assert.equal(original.protected_evidence.integrity, "verified");
    await a.run((db) => db.exec(`INSERT INTO offer_submissions
      SELECT action_id, 'SYN-LIMIT-001', supplier_org, actor_id, offer_version, signed_version, amount_eur, payload,
        evidence_ids_json, request_hash, status, accepted, signature_mode, secondary_confirmation,
        confirmation_within_timeout, acknowledged, reason, created_at, case_limits_version, case_policy_version, action_kind
      FROM offer_submissions WHERE tender_id = 'SYN-REVIEW-001' AND action_id = 'fixture-offer-A-v2'`));
    assert.equal(await b.run((db) => db.prepare("SELECT COUNT(*) AS n FROM offer_submissions WHERE action_id = ?")
      .get("fixture-offer-A-v2").n), 2);
    assert.equal(verifyChain(repository.changes).verified, true);
  } finally {
    await a.close();
    await b.close();
  }
});

test("legacy offer actions migrate in the encrypted case ledger without losing their receipts", async () => {
  const ledger = createMemoryCaseLedger();
  const repository = ledger.forCase("shared-synthetic");
  const db = new DatabaseSync(":memory:");
  legacyOfferWorkspace(db);
  await repository.append(snapshotChange(db, "legacy-offer-test"));
  db.close();
  const store = await openCaseLedgerWorkspace(repository, initializeWorkspace);
  try {
    const original = await store.run((workspace) => offerAudit(workspace, "SYN-REVIEW-001").submissions
      .find((entry) => entry.action_id === "fixture-offer-A-v2"));
    assert.equal(original.confirmation.confirmed, true);
    assert.equal(original.protected_evidence.integrity, "verified");
    await store.run((workspace) => workspace.exec(`INSERT INTO offer_submissions
      SELECT action_id, 'SYN-LIMIT-001', supplier_org, actor_id, offer_version, signed_version, amount_eur, payload,
        evidence_ids_json, request_hash, status, accepted, signature_mode, secondary_confirmation,
        confirmation_within_timeout, acknowledged, reason, created_at, case_limits_version, case_policy_version, action_kind
      FROM offer_submissions WHERE tender_id = 'SYN-REVIEW-001' AND action_id = 'fixture-offer-A-v2'`));
    assert.equal(await store.run((workspace) => workspace.prepare("SELECT COUNT(*) AS n FROM offer_submissions WHERE action_id = ?")
      .get("fixture-offer-A-v2").n), 2);
    assert.equal((await ledger.evidence("shared-synthetic")).chain.verified, true);
  } finally {
    await store.close();
  }
});

test("a model call survives when its ledger operation fails or its append is rejected, and only call-touching failures are preserved", async () => {
  const { inferenceCallPreservation, recordInferenceCall } = await import("../../src/agent-runtime/runtime.ts");
  const repository = await seeded(initializeWorkspace);
  let rejectNext = false;
  const flaky = {
    ...repository, close: async () => {},
    append: async (change) => {
      if (rejectNext) { rejectNext = false; throw new Error("append failed"); }
      return repository.append(change);
    },
  };
  let preserved = 0;
  const lost = [];
  const preservation = {
    ...inferenceCallPreservation,
    preserve: (discarded, target, reason) => { preserved++; return inferenceCallPreservation.preserve(discarded, target, reason); },
    lost: (error) => lost.push(error),
  };
  const store = await openLedgerWorkspace(flaky, initializeWorkspace, { preserveOnDiscard: preservation });
  const call = (callId, caseReference) => ({
    callId, runId: `run-${callId}`, caseReference, agentId: "agent", agentVersion: "1", model: { deployment: "m" },
    servedModel: "m", outcome: "answered", usage: { inputTokens: 10, outputTokens: 2 },
    startedAt: "2026-01-01T00:00:00.000Z", completedAt: "2026-01-01T00:00:01.000Z",
  });
  try {
    await assert.rejects(store.run((db) => { recordInferenceCall(db, call("c1", "CASE-1")); throw new Error("after inference"); }),
      /after inference/);
    rejectNext = true;
    await assert.rejects(store.run((db) => recordInferenceCall(db, call("c2", "CASE-2"))), /append failed/);
    await assert.rejects(store.run(() => { throw new Error("no call made"); }), /no call made/);
    assert.equal(preserved, 2, "a failure that touched no call is not preserved");

    const fresh = await openLedgerWorkspace({ ...repository, close: async () => {} }, initializeWorkspace);
    const rows = await fresh.run((db) =>
      db.prepare("SELECT call_id, case_reference, recovery_reason FROM inference_calls ORDER BY call_id").all().map((row) => ({ ...row })));
    await fresh.close();
    assert.deepEqual(rows, [
      { call_id: "c1", case_reference: "CASE-1", recovery_reason: "operation-failed" },
      { call_id: "c2", case_reference: "CASE-2", recovery_reason: "commit-failed" },
    ]);

    const broken = await openLedgerWorkspace({ ...repository, close: async () => {} }, initializeWorkspace, {
      preserveOnDiscard: { ...preservation, preserve: () => { throw new Error("cannot copy"); } },
    });
    const errors = console.error;
    console.error = () => {};
    try {
      await assert.rejects(broken.run((db) => { recordInferenceCall(db, call("c3", "CASE-3")); throw new Error("again"); }), /again/);
    } finally { console.error = errors; await broken.close(); }
    assert.match(String(lost.at(-1)), /cannot copy/);

    const memory = await openLedgerWorkspace({ ...repository, close: async () => {} }, initializeWorkspace,
      { memoryOnly: true, discardAfterOperation: true, preserveOnDiscard: preservation });
    try {
      await assert.rejects(memory.run((db) => { recordInferenceCall(db, call("c4", "CASE-4")); throw new Error("memory"); }), /memory/);
      assert.equal(await memory.run((db) => db.prepare("SELECT recovery_reason FROM inference_calls WHERE call_id = 'c4'").get()
        ?.recovery_reason), "operation-failed");
    } finally { await memory.close(); }
  } finally {
    await store.close();
  }
});

test("a model call that never returns is attributed to its case after its ledger replica stops", async () => {
  const { runAgent } = await import("../../src/agent-runtime/runtime.ts");
  const { bindJournalToStore, journaledInference, reconcileInferenceCallJournal, sqliteCallJournal } = await import("../../src/agent-runtime/call-journal.ts");
  const { mkdtemp, rm } = await import("node:fs/promises");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const repository = await seeded((db) => {
    initializeWorkspace(db);
    db.prepare("INSERT INTO cases VALUES (?, ?, ?, 1, ?)").run("CALL-JOURNAL-LEDGER", "synthetic need", "officer-case-001", "2026-12-01T08:00:00Z");
  });
  const directory = await mkdtemp(join(tmpdir(), "procurement-call-journal-"));
  const shared = { kind: "shared" };
  const crashedJournal = bindJournalToStore(sqliteCallJournal(join(directory, "calls.sqlite"), "crashed-replica"), shared);
  const survivingJournal = bindJournalToStore(sqliteCallJournal(join(directory, "calls.sqlite"), "surviving-replica"), shared);
  const agent = {
    agentId: "journal-test", agentVersion: "journal-test@1", instructions: "Return JSON.", permittedActions: ["noop"],
    outputSchema: { type: "object" }, renderInput: () => "synthetic", proposeActions: () => [],
  };
  let requested;
  const sent = new Promise((resolve) => { requested = resolve; });
  const hanging = { binding: { provider: "fake", deployment: "d", modelName: "m", modelVersion: "1", endpointHost: "fake.invalid" },
    complete() { requested(); return new Promise(() => {}); } };
  try {
    const crashed = await replica(repository, initializeWorkspace);
    void crashed.run((db) => runAgent(agent, {}, { db, caseReference: "CALL-JOURNAL-LEDGER", requestedBy: "officer-case-001",
      requesterAuthorised: true, inference: journaledInference(hanging, crashedJournal) }));
    await sent;

    const surviving = await replica(repository, initializeWorkspace);
    try {
      assert.deepEqual(await reconcileInferenceCallJournal(surviving, survivingJournal, { now: () => Date.now() + 16 * 60 * 1000 }),
        { recovered: 1, confirmed: 0, deferred: 0, erased: 0, unrouted: 0 });
      const rows = await surviving.run((db) => db.prepare(`SELECT case_reference, agent_id, outcome, usage_json, completed_at, recovery_reason
        FROM inference_calls`).all().map((row) => ({ ...row })));
      assert.deepEqual(rows, [{ case_reference: "CALL-JOURNAL-LEDGER", agent_id: "journal-test", outcome: "interrupted",
        usage_json: null, completed_at: null, recovery_reason: "process-interrupted" }],
      "the call is attributed with its usage unknown rather than lost");
    } finally { await surviving.close(); }
    const reader = await replica(repository, initializeWorkspace);
    try {
      assert.equal(await reader.run((db) => db.prepare("SELECT COUNT(*) AS n FROM inference_calls").get().n), 1, "the recovery is committed to the ledger");
    } finally { await reader.close(); }
  } finally {
    await crashedJournal.close();
    await survivingJournal.close();
    await rm(directory, { recursive: true, force: true });
  }
});

test("privacy access events and active-row retention replicate across ledger replicas", async () => {
  const repository = await seeded(initializeWorkspace);
  const a = await replica(repository, initializeWorkspace);
  const b = await replica(repository, initializeWorkspace);
  const policy = resolvePrivacyAuditPolicy({
    PRIVACY_AUDIT_ENABLED: "true", PRIVACY_AUDIT_HMAC_KEY: "a1".repeat(32), PRIVACY_AUDIT_RETENTION_DAYS: "1",
  });
  try {
    await a.run((db) => {
      const id = beginPrivacyAccess(db, policy, { method: "GET", url: "/cases/fictional" },
        { oid: "aaaaaaaa-0000-4000-8000-000000000001", role: "Procurement.Officer" }, new Date("2026-01-01T00:00:00Z"));
      finishPrivacyAccess(db, id, 403);
    });
    assert.equal(await b.run((db) => db.prepare("SELECT status_code FROM privacy_access_events").get().status_code), 403);
    await a.run((db) => applyPrivacyRetention(db, policy, new Date("2026-12-06T00:00:00Z")));
    assert.equal(await b.run((db) => db.prepare("SELECT count(*) AS n FROM privacy_access_events").get().n), 0);
  } finally {
    await a.close();
    await b.close();
  }
});
