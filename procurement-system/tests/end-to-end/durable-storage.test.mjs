import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { openLocalWorkspace } from "../../src/storage/workspace.ts";
import { openCheckpointWorkspace } from "../../src/storage/checkpoint.ts";
import { createServer } from "node:http";
import { serveStoredRequest } from "../../src/storage/http.ts";
import { initializeWorkspace } from "../../src/storage/initialize.ts";
import { recordOfferAction } from "../../src/officer-workspace/offers.ts";

test("Azure SQL never acknowledges a simulated secondary result, including a replay imported from SQLite", async () => {
  const store = await openLocalWorkspace(":memory:", initializeWorkspace);
  const original = process.env.WORKSPACE_STORAGE;
  const values = new URLSearchParams({
    action_id: "datastore-simulated-001", offer_version: "offer-A-v1", signed_version: "offer-A-v1",
    amount_eur: "50000", evidence_ids: "evidence-A-v1-spec,evidence-A-v1-price",
    confidential_content: "SYNTHETIC-CONFIDENTIAL-OFFER-A-7f31c4",
  });
  try {
    delete process.env.WORKSPACE_STORAGE;
    await store.run((db) => {
      db.prepare(`INSERT INTO case_limit_versions VALUES
        ('SYN-LIMIT-001', 999, 'datastore-fixture-v1', 'published', 'fixture-policy', 'synthetic', '2026-01-01',
        '{"maximum_total_value_eur":85000}', '{}', NULL, 'officer-case-001', '2026-01-01')`).run();
    });
    const simulated = await store.run((db) => recordOfferAction(db, "SYN-LIMIT-001", "org-amber-pine", "supplier-amber-pine", values, "positive"));
    assert.equal(simulated.body.acknowledged, true, "the local fixture is otherwise valid");
    process.env.WORKSPACE_STORAGE = "azure-sql-checkpoint";
    const replay = await store.run((db) => recordOfferAction(db, "SYN-LIMIT-001", "org-amber-pine", "supplier-amber-pine", values, "positive"));
    assert.equal(replay.body.acknowledged, false);
    assert.equal(replay.body.accepted, false);
    values.set("action_id", "datastore-azure-002");
    values.set("offer_version", "offer-A-v2");
    values.set("signed_version", "offer-A-v2");
    values.set("amount_eur", "51000");
    values.set("evidence_ids", "evidence-A-v2-spec");
    values.set("confidential_content", "SYNTHETIC-OFFER-A-V2");
    const attempt = await store.run((db) => recordOfferAction(db, "SYN-LIMIT-001", "org-amber-pine", "supplier-amber-pine", values, "positive"));
    assert.equal(attempt.body.status, "retryable-failure");
    assert.equal(attempt.body.acknowledged, false);
    assert.equal(attempt.body.secondary_confirmation, "missing");
  } finally {
    if (original === undefined) delete process.env.WORKSPACE_STORAGE;
    else process.env.WORKSPACE_STORAGE = original;
    await store.close();
  }
});

test("an HTTP success is withheld until durable commit, and a commit failure returns no success", async () => {
  let release;
  const committed = new Promise((resolve) => { release = resolve; });
  let prepared;
  const ready = new Promise((resolve) => { prepared = resolve; });
  const store = {
    async run(operation) {
      const result = await operation(undefined);
      prepared();
      await committed;
      throw new Error("Checkpoint conflict");
    },
  };
  const server = createServer((req, res) => {
    serveStoredRequest(store, req, res, async (_db, buffered) => {
      buffered.writeHead(201, { "content-type": "application/json" });
      buffered.end('{"accepted":true}');
    }).catch(() => { res.writeHead(503).end("Not committed"); });
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  let received = false;
  const response = fetch(`http://127.0.0.1:${server.address().port}`).then((res) => { received = true; return res; });
  try {
    await ready;
    await new Promise((resolve) => setTimeout(resolve, 20));
    assert.equal(received, false);
    release();
    const result = await response;
    assert.equal(result.status, 503);
    assert.equal(await result.text(), "Not committed");
  } finally { server.closeAllConnections(); await new Promise((resolve) => server.close(resolve)); }
});

test("the local workspace preserves domain writes when reopened", async () => {
  const directory = await mkdtemp(join(tmpdir(), "procurement-store-"));
  const path = join(directory, "cases.sqlite");
  try {
    let workspace = await openLocalWorkspace(path, (db) => {
      db.exec("CREATE TABLE IF NOT EXISTS cases (reference TEXT PRIMARY KEY, need TEXT NOT NULL)");
    });

    await workspace.run((db) => {
      db.prepare("INSERT INTO cases VALUES (?, ?)").run("CASE-DURABLE", "Reusable equipment");
    });
    await workspace.close();
    workspace = await openLocalWorkspace(path, () => {});
    assert.equal(await workspace.run((db) => db.prepare("SELECT need FROM cases WHERE reference = ?").get("CASE-DURABLE").need),
      "Reusable equipment");
    await workspace.close();
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("concurrent writers reject a stale checkpoint and restart from the committed state", async () => {
  const directory = await mkdtemp(join(tmpdir(), "procurement-checkpoint-"));
  const path = join(directory, "seed.sqlite");
  const db = new DatabaseSync(path);
  db.exec("CREATE TABLE cases (reference TEXT PRIMARY KEY); INSERT INTO cases VALUES ('initial')");
  db.close();
  let state = { version: 1, bytes: await readFile(path) };
  // The external checkpoint service is unavailable locally; model its atomic CAS boundary.
  const repository = {
    async load() { return { ...state }; },
    async compareExchange(expected, bytes) {
      if (state.version !== expected) throw new Error("Checkpoint conflict");
      state = { version: state.version + 1, bytes };
    },
    async close() {},
  };
  const first = await openCheckpointWorkspace(repository);
  const second = await openCheckpointWorkspace(repository);
  let release;
  const barrier = new Promise((resolve) => { release = resolve; });
  let started;
  const ready = new Promise((resolve) => { started = resolve; });
  try {
    const stale = first.run(async (db) => {
      db.prepare("INSERT INTO cases VALUES (?)").run("stale");
      started();
      await barrier;
      return "must-not-be-acknowledged";
    });
    await ready;
    await second.run((db) => { db.prepare("INSERT INTO cases VALUES (?)").run("committed"); });
    release();
    await assert.rejects(stale, /Checkpoint conflict/);
    await first.close();
    const restarted = await openCheckpointWorkspace(repository);
    try {
      await assert.rejects(restarted.run((db) => {
        db.prepare("INSERT INTO cases VALUES (?)").run("aborted-before-commit");
        throw new Error("Process failed before durable commit");
      }), /Process failed/);
      assert.deepEqual(await restarted.run((db) => db.prepare("SELECT reference FROM cases ORDER BY reference").all().map((row) => row.reference)),
        ["committed", "initial"]);
    } finally { await restarted.close(); }
  } finally {
    await second.close();
    await rm(directory, { recursive: true, force: true });
  }
});

test("a model call survives when its checkpoint operation fails, conflicts or cannot be recovered", async () => {
  const { runAgent, inferenceCallPreservation } = await import("../../src/agent-runtime/runtime.ts");
  const directory = await mkdtemp(join(tmpdir(), "procurement-checkpoint-"));
  const path = join(directory, "seed.sqlite");
  const db = new DatabaseSync(path);
  initializeWorkspace(db);
  db.prepare("INSERT INTO cases VALUES (?, ?, ?, 1, ?)").run("CALL-LEDGER-SYNTHETIC", "synthetic need", "officer-case-001", "2026-12-01T08:00:00Z");
  db.close();
  let state = { version: 1, bytes: await readFile(path) };
  let conflictNext = false, failCommits = false;
  const repository = {
    async load() { return { ...state }; },
    async compareExchange(expected, bytes) {
      if (failCommits) throw new Error("datastore unavailable");
      if (conflictNext) { conflictNext = false; state = { ...state, version: state.version + 1 }; }
      if (state.version !== expected) throw new Error("Checkpoint conflict");
      state = { version: state.version + 1, bytes };
    },
    async close() {},
  };
  const lost = [];
  const store = await openCheckpointWorkspace(repository, initializeWorkspace,
    { preserveOnDiscard: { preserve: inferenceCallPreservation.preserve, lost: (error) => lost.push(error) } });
  const agent = {
    agentId: "ledger-test", agentVersion: "ledger-test@1", instructions: "Return JSON.", permittedActions: ["noop"],
    outputSchema: { type: "object" }, renderInput: () => "synthetic", proposeActions: () => [{ action: "noop", summary: "noop", payload: {} }],
  };
  const inference = { binding: { provider: "fake", deployment: "d", modelName: "m", modelVersion: "1", endpointHost: "fake.invalid" },
    async complete() { return { content: "{}", servedModel: null, usage: { inputTokens: 9, outputTokens: 3 } }; } };
  const run = (db) => runAgent(agent, {}, { db, caseReference: "CALL-LEDGER-SYNTHETIC", requestedBy: "officer-case-001", requesterAuthorised: true, inference });
  try {
    await assert.rejects(store.run(async (db) => { await run(db); throw new Error("handler failed after inference"); }), /handler failed/);
    conflictNext = true;
    await assert.rejects(store.run(run), /Checkpoint conflict/);
    const stored = () => {
      const copy = join(directory, `read-${state.version}.sqlite`);
      return import("node:fs/promises").then(({ writeFile }) => writeFile(copy, state.bytes)).then(() => {
        const read = new DatabaseSync(copy, { readOnly: true });
        try {
          return {
            calls: read.prepare("SELECT case_reference, recovery_reason, usage_json FROM inference_calls ORDER BY started_at, call_id").all(),
            runs: read.prepare("SELECT COUNT(*) AS n FROM agent_runs").get().n,
          };
        } finally { read.close(); }
      });
    };
    const { calls, runs } = await stored();
    assert.equal(runs, 0, "the discarded operations' run records are not committed");
    assert.deepEqual(calls.map((call) => [call.case_reference, call.recovery_reason]),
      [["CALL-LEDGER-SYNTHETIC", "operation-failed"], ["CALL-LEDGER-SYNTHETIC", "commit-failed"]]);
    assert.ok(calls.every((call) => JSON.parse(call.usage_json).inputTokens === 9));
    assert.deepEqual(lost, []);

    const before = state.version;
    failCommits = true;
    await assert.rejects(store.run(async (db) => { await run(db); throw new Error("handler failed again"); }), /handler failed again/);
    assert.equal(lost.length, 1, "an unrecoverable call is reported rather than silently dropped");
    assert.equal(state.version, before);
  } finally {
    failCommits = false;
    await store.close();
    await rm(directory, { recursive: true, force: true });
  }
});

test("a model call is attributed to its case when the process stops before its checkpoint operation commits", async () => {
  const { runAgent } = await import("../../src/agent-runtime/runtime.ts");
  const { bindJournalToStore, journaledInference, reconcileInferenceCallJournal, sqliteCallJournal } = await import("../../src/agent-runtime/call-journal.ts");
  const directory = await mkdtemp(join(tmpdir(), "procurement-checkpoint-"));
  const path = join(directory, "seed.sqlite");
  const db = new DatabaseSync(path);
  initializeWorkspace(db);
  db.prepare("INSERT INTO cases VALUES (?, ?, ?, 1, ?)").run("CALL-JOURNAL-SYNTHETIC", "synthetic need", "officer-case-001", "2026-12-01T08:00:00Z");
  db.close();
  let state = { version: 1, bytes: await readFile(path) };
  const repository = {
    async load() { return { ...state }; },
    async compareExchange(expected, bytes) {
      if (state.version !== expected) throw new Error("Checkpoint conflict");
      state = { version: state.version + 1, bytes };
    },
    async close() {},
  };
  const agent = {
    agentId: "journal-test", agentVersion: "journal-test@1", instructions: "Return JSON.", permittedActions: ["noop"],
    outputSchema: { type: "object" }, renderInput: () => "synthetic", proposeActions: () => [{ action: "noop", summary: "noop", payload: {} }],
  };
  const model = { binding: { provider: "fake", deployment: "d", modelName: "m", modelVersion: "1", endpointHost: "fake.invalid" },
    async complete() { return { content: "{}", servedModel: "m-served", usage: { inputTokens: 11, outputTokens: 4 } }; } };
  const context = (db, inference) => ({ db, caseReference: "CALL-JOURNAL-SYNTHETIC", requestedBy: "officer-case-001", requesterAuthorised: true, inference });
  const journalPath = join(directory, "calls.sqlite");
  // Outside case-ledger mode every call runs in the shared store, so the server binds its journal there.
  const crashedJournal = bindJournalToStore(sqliteCallJournal(journalPath, "crashed-process"), { kind: "shared" });
  const restartedJournal = bindJournalToStore(sqliteCallJournal(journalPath, "restarted-process"), { kind: "shared" });
  try {
    // The first process makes the call, then stops before its operation commits: it never resolves and is never closed.
    const crashed = await openCheckpointWorkspace(repository, initializeWorkspace);
    let called;
    const answered = new Promise((resolve) => { called = resolve; });
    void crashed.run(async (db) => { await runAgent(agent, {}, context(db, journaledInference(model, crashedJournal))); called(); await new Promise(() => {}); });
    await answered;
    assert.equal(state.version, 1, "nothing was committed");

    const restarted = await openCheckpointWorkspace(repository, initializeWorkspace);
    try {
      const startedAt = Date.now();
      assert.deepEqual(await reconcileInferenceCallJournal(restarted, restartedJournal),
        { recovered: 0, confirmed: 0, deferred: 1, erased: 0, unrouted: 0 }, "another process's recent call may still be in flight");
      await restarted.run((db) => runAgent(agent, {}, context(db, journaledInference(model, restartedJournal))));
      assert.deepEqual(await reconcileInferenceCallJournal(restarted, restartedJournal, { now: () => startedAt + 16 * 60 * 1000 }),
        { recovered: 1, confirmed: 1, deferred: 0, erased: 0, unrouted: 0 });
      assert.deepEqual(await reconcileInferenceCallJournal(restarted, restartedJournal), { recovered: 0, confirmed: 0, deferred: 0, erased: 0, unrouted: 0 });
      const rows = await restarted.run((db) => db.prepare(`SELECT case_reference, outcome, served_model, usage_json, recovery_reason
        FROM inference_calls ORDER BY recovery_reason IS NULL, started_at`).all().map((row) => ({ ...row })));
      assert.deepEqual(rows, [
        { case_reference: "CALL-JOURNAL-SYNTHETIC", outcome: "answered", served_model: "m-served",
          usage_json: JSON.stringify({ inputTokens: 11, outputTokens: 4 }), recovery_reason: "process-interrupted" },
        { case_reference: "CALL-JOURNAL-SYNTHETIC", outcome: "answered", served_model: "m-served",
          usage_json: JSON.stringify({ inputTokens: 11, outputTokens: 4 }), recovery_reason: null },
      ], "the interrupted call is recovered once and the committed call is not duplicated");
    } finally { await restarted.close(); }
  } finally {
    await crashedJournal.close();
    await restartedJournal.close();
    await rm(directory, { recursive: true, force: true });
  }
});

test("a checkpoint seeded before newer workspace tables existed still serves the private journey", async () => {
  const { createOfficerServer } = await import("../../src/officer-workspace/server.ts");
  const { once } = await import("node:events");
  const directory = await mkdtemp(join(tmpdir(), "procurement-checkpoint-"));
  const path = join(directory, "seed.sqlite");
  const db = new DatabaseSync(path);
  initializeWorkspace(db);
  // Model a checkpoint bootstrapped before the agent runtime, requirement and privacy audit tables.
  db.exec(`DROP TABLE agent_pauses; DROP TABLE agent_pin_changes; DROP TABLE agent_version_pins;
    DROP TABLE agent_run_applications; DROP TABLE agent_run_decisions; DROP TABLE agent_runs;
    DROP TABLE structured_requirements; DROP TABLE requirement_proposal_inputs; DROP TABLE privacy_access_events;
    INSERT INTO common_clarifications (id, case_reference, question_id, text, actor, created_at,
      case_limits_version, policy_version, policy_source) VALUES
      ('legacy-clarification', 'SYN-LIMIT-001', 'legacy-question', 'Previously published text',
       'officer-case-001', '2026-01-01', 'v1', 'policy', 'source');
    DROP TABLE clarification_disclosure_clearances;
    ALTER TABLE common_clarifications DROP COLUMN disclosure_clearance_id;`);
  db.close();
  let state = { version: 1, bytes: await readFile(path) };
  const store = await openCheckpointWorkspace({
    async load() { return { ...state }; },
    async compareExchange(expected, bytes) {
      if (state.version !== expected) throw new Error("Checkpoint conflict");
      state = { version: state.version + 1, bytes };
    },
    async close() {},
  }, initializeWorkspace);
  const server = createOfficerServer(store);
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const base = `http://127.0.0.1:${server.address().port}`;
  const headers = { cookie: "mock_session=officer-case-001" };
  try {
    const created = await fetch(`${base}/cases`, {
      method: "POST", redirect: "manual",
      headers: { ...headers, "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ reference: "JOURNEY-1-SYNTHETIC", need: "Synthetic recovery journey", quantity: "1" }),
    });
    assert.equal(created.status, 303);
    assert.equal((await fetch(`${base}/cases/JOURNEY-1-SYNTHETIC`, { headers })).status, 200);
    const restored = await store.run((restoredDb) => ({
      legacy: restoredDb.prepare("SELECT text, disclosure_clearance_id FROM common_clarifications WHERE id = ?").get("legacy-clarification"),
      reviews: restoredDb.prepare("SELECT count(*) AS count FROM clarification_disclosure_clearances").get().count,
      privacyEvents: restoredDb.prepare("SELECT count(*) AS count FROM privacy_access_events").get().count,
    }));
    assert.equal(restored.legacy.text, "Previously published text");
    assert.equal(restored.legacy.disclosure_clearance_id, null);
    assert.equal(restored.reviews, 0);
    assert.equal(restored.privacyEvents, 0);
  } finally {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
    await store.close();
    await rm(directory, { recursive: true, force: true });
  }
});
