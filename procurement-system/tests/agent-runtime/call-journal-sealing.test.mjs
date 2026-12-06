import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { initializeWorkspace } from "../../src/storage/initialize.ts";
import { registerCasePartition, releaseCasePartition } from "../../src/storage/case-partition-map.ts";
import { reconcileInferenceCallJournal, sqliteCallJournal } from "../../src/agent-runtime/call-journal.ts";

const CASE = "SEALED-JOURNAL-CASE-7731";
const start = (callId, caseReference = CASE) => ({
  callId, runId: randomUUID(), caseReference, agentId: "sealing-agent-x", agentVersion: "sealing-agent-x@1",
  model: { provider: "fake", deployment: "d", modelName: "m", modelVersion: "1", endpointHost: "fake.invalid" },
  startedAt: new Date().toISOString(),
});
const outcome = { outcome: "answered", servedModel: "served-model-x", usage: { inputTokens: 987654, outputTokens: 4321 }, completedAt: new Date().toISOString() };

async function setup() {
  const directory = await mkdtemp(join(tmpdir(), "procurement-journal-"));
  const db = new DatabaseSync(":memory:");
  initializeWorkspace(db);
  db.prepare("INSERT INTO cases VALUES (?, ?, ?, 1, ?)").run(CASE, "synthetic need", "officer-case-001", "2026-12-01T08:00:00Z");
  const store = { run: async (work) => work(db) };
  const journal = sqliteCallJournal(join(directory, "calls.sqlite"), "this-process");
  const files = async () => Buffer.concat(await Promise.all((await readdir(directory)).map((name) => readFile(join(directory, name)))));
  const raw = () => new DatabaseSync(join(directory, "calls.sqlite"));
  return { directory, db, store, journal, files, raw,
    async cleanup() { await journal.close(); db.close(); await rm(directory, { recursive: true, force: true }); } };
}

test("journal entries are sealed, and reconciliation still attributes the call before erasing its key", async () => {
  const { db, store, journal, files, raw, cleanup } = await setup();
  try {
    const callId = randomUUID();
    await journal.begin(start(callId));
    await journal.settle(callId, outcome);
    const bytes = (await files()).toString("latin1");
    for (const secret of [CASE, "sealing-agent-x", "served-model-x", "987654"]) assert.ok(!bytes.includes(secret), `${secret} is sealed`);

    assert.deepEqual(await reconcileInferenceCallJournal(store, journal), { recovered: 1, confirmed: 0, deferred: 0, erased: 0, unrouted: 0 });
    assert.deepEqual({ ...db.prepare("SELECT case_reference, agent_id, served_model, outcome FROM inference_calls").get() },
      { case_reference: CASE, agent_id: "sealing-agent-x", served_model: "served-model-x", outcome: "answered" });
    const check = raw();
    try { assert.equal(check.prepare("SELECT count(*) AS n FROM inference_call_key").get().n, 0, "the key is erased"); } finally { check.close(); }
    await assert.rejects(journal.settle(callId, outcome), /erased/);
  } finally { await cleanup(); }
});

test("a call whose key was erased before it was closed is closed without being readable", async () => {
  const { db, store, journal, raw, cleanup } = await setup();
  try {
    const callId = randomUUID();
    await journal.begin(start(callId));
    const check = raw();
    try { check.prepare("DELETE FROM inference_call_key WHERE call_id = ?").run(callId); } finally { check.close(); }
    assert.deepEqual(await journal.open(10), [{ callId, erased: true }]);
    assert.deepEqual(await reconcileInferenceCallJournal(store, journal), { recovered: 0, confirmed: 0, deferred: 0, erased: 1, unrouted: 0 });
    assert.equal(db.prepare("SELECT count(*) AS n FROM inference_calls").get().n, 0);
    assert.deepEqual(await journal.open(10), []);
  } finally { await cleanup(); }
});

test("a legacy plaintext journal entry still reconciles", async () => {
  const { db, store, journal, raw, cleanup } = await setup();
  try {
    const callId = randomUUID();
    const check = raw();
    try {
      check.prepare("INSERT INTO inference_call_journal VALUES (?, 'started', ?, ?)")
        .run(callId, JSON.stringify({ ...start(callId), instance: "this-process" }), new Date().toISOString());
    } finally { check.close(); }
    assert.deepEqual(await reconcileInferenceCallJournal(store, journal), { recovered: 1, confirmed: 0, deferred: 0, erased: 0, unrouted: 0 });
    assert.equal(db.prepare("SELECT outcome FROM inference_calls WHERE call_id = ?").get(callId).outcome, "interrupted");
  } finally { await cleanup(); }
});

test("a released case partition erases its calls unrecorded; an active one leaves them open and unrouted", async () => {
  const { db, store, journal, raw, cleanup } = await setup();
  try {
    registerCasePartition(db, CASE, "officer-case-001");
    const callId = randomUUID();
    await journal.begin(start(callId));
    assert.deepEqual(await reconcileInferenceCallJournal(store, journal), { recovered: 0, confirmed: 0, deferred: 0, erased: 0, unrouted: 1 });
    assert.equal((await journal.open(10)).length, 1, "the call stays open while its partition is active");

    assert.ok(releaseCasePartition(db, CASE));
    assert.deepEqual(await reconcileInferenceCallJournal(store, journal), { recovered: 0, confirmed: 0, deferred: 0, erased: 1, unrouted: 0 });
    assert.equal(db.prepare("SELECT count(*) AS n FROM inference_calls").get().n, 0);
    const check = raw();
    try { assert.equal(check.prepare("SELECT count(*) AS n FROM inference_call_key").get().n, 0); } finally { check.close(); }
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
    assert.equal((await journal.open(10)).some((call) => call.callId === refused), false, "no entry without its key");
  } finally { await cleanup(); }
});
