// A write-ahead journal of government-agent model calls, kept outside the workspace transaction. A call is journaled
// durably before its request is sent, so a process that stops before the operation commits cannot lose the call:
// reconciliation later writes it into the workspace against its case.
//
// The journal is append-only, so every entry that could identify a case or describe its calls is sealed with a key
// held for that call alone in a separate, mutable key table. The key is erased when the call is reconciled into the
// workspace, or when its case partition has been released, so the journal keeps no readable case data after that.
import { createCipheriv, createDecipheriv, randomBytes, randomUUID } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import type { InferenceClient, ModelBinding, TokenUsage } from "./inference.ts";
import type { WorkspaceStore } from "../storage/workspace.ts";
import { casePartitionOf } from "../storage/case-partition-map.ts";
import { recoverJournaledCall } from "./runtime.ts";

export type JournaledCallStart = {
  callId: string; runId: string; caseReference: string; agentId: string; agentVersion: string; model: ModelBinding; startedAt: string;
};
export type JournaledCallOutcome = {
  outcome: "answered" | "failed"; servedModel: string | null; usage: TokenUsage | null; completedAt: string;
};
export type JournaledCall = JournaledCallStart & { instance: string; outcome: JournaledCallOutcome | null };
/** A sealed call whose key was already erased: it can no longer be read or attributed, only closed. */
export type ErasedJournaledCall = { callId: string; erased: true };
export type OpenJournaledCall = JournaledCall | ErasedJournaledCall;
export type JournalEvent = "started" | "answered" | "failed" | "reconciled";

export interface InferenceCallJournal {
  /** The process that journals calls. Its own unreconciled calls cannot still be in flight once its store is idle. */
  readonly instance: string;
  /** Must durably hold the call's key and sealed entry when it resolves; the model is not called if it rejects. */
  begin(start: JournaledCallStart): Promise<void>;
  settle(callId: string, outcome: JournaledCallOutcome): Promise<void>;
  /** Started calls not yet confirmed in the workspace, oldest first. */
  open(limit: number): Promise<OpenJournaledCall[]>;
  /** Erases each call's key, then closes it; a call whose key is erased is never readable again. */
  reconciled(callIds: string[]): Promise<void>;
  close(): Promise<void>;
}

export const PROCESS_INSTANCE = randomUUID();
const CALL_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export function journalCallId(callId: string): string {
  if (!CALL_ID.test(callId)) throw new Error("Journaled call IDs must be UUIDs");
  return callId;
}

const SEALED_FORMAT = 2;
type SealedEntry = { v: typeof SEALED_FORMAT; iv: string; tag: string; data: string };
export const newJournalKey = () => randomBytes(32);
const aad = (callId: string, event: JournalEvent) => Buffer.from(`inference-call-journal|${callId.toLowerCase()}|${event}`);

/** Seals one journal entry with its call's key, bound to the call and event so it cannot be replayed elsewhere. */
export function sealJournalEntry(key: Buffer, callId: string, event: JournalEvent, entry: unknown): string {
  if (key.length !== 32) throw new Error("Journal keys must be 32 bytes");
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  cipher.setAAD(aad(callId, event));
  const data = Buffer.concat([cipher.update(JSON.stringify(entry), "utf8"), cipher.final()]);
  const sealed: SealedEntry = { v: SEALED_FORMAT, iv: iv.toString("base64"), tag: cipher.getAuthTag().toString("base64"), data: data.toString("base64") };
  return JSON.stringify(sealed);
}

const isSealed = (value: unknown): value is SealedEntry =>
  typeof value === "object" && value !== null && (value as SealedEntry).v === SEALED_FORMAT && typeof (value as SealedEntry).data === "string";

// Reads one entry. Plaintext entries are legacy rows written before entries were sealed (synthetic-only); a sealed
// entry whose key is erased returns undefined.
function readEntry(json: string, key: Buffer | null, callId: string, event: JournalEvent): unknown {
  const parsed = JSON.parse(json) as unknown;
  if (!isSealed(parsed)) return parsed;
  if (!key) return undefined;
  const decipher = createDecipheriv("aes-256-gcm", key, Buffer.from(parsed.iv, "base64"));
  decipher.setAAD(aad(callId, event));
  decipher.setAuthTag(Buffer.from(parsed.tag, "base64"));
  return JSON.parse(Buffer.concat([decipher.update(Buffer.from(parsed.data, "base64")), decipher.final()]).toString("utf8"));
}

// Rebuilds one call from its journal events: the started entry and, when it was settled, its outcome entry.
export function journaledCall(
  callId: string, started: string, outcomeEvent: string | null, outcome: string | null, key: Buffer | null = null,
): OpenJournaledCall {
  const entry = readEntry(started, key, callId, "started") as (JournaledCallStart & { instance: string }) | undefined;
  if (!entry) return { callId, erased: true };
  const settled = outcomeEvent && outcome
    ? readEntry(outcome, key, callId, outcomeEvent as JournalEvent) as Omit<JournaledCallOutcome, "outcome"> | undefined : undefined;
  return { ...entry, outcome: settled ? { ...settled, outcome: outcomeEvent as "answered" | "failed" } : null };
}

export const isErasedCall = (call: OpenJournaledCall): call is ErasedJournaledCall => "erased" in call;

/** A local SQLite journal for single-process workspaces, flushed to disk before each call is made. */
export function sqliteCallJournal(path: string, instance = PROCESS_INSTANCE): InferenceCallJournal {
  const db = new DatabaseSync(path);
  // secure_delete overwrites an erased key's bytes; a truncating checkpoint after erasure drops its earlier WAL pages.
  db.exec(`PRAGMA journal_mode = WAL; PRAGMA synchronous = FULL; PRAGMA secure_delete = ON;
    CREATE TABLE IF NOT EXISTS inference_call_journal (
      call_id TEXT NOT NULL, event TEXT NOT NULL CHECK (event IN ('started', 'answered', 'failed', 'reconciled')),
      entry_json TEXT NOT NULL, recorded_at TEXT NOT NULL, PRIMARY KEY (call_id, event)
    );
    CREATE TABLE IF NOT EXISTS inference_call_key (
      call_id TEXT PRIMARY KEY, secret BLOB NOT NULL CHECK (length(secret) = 32), created_at TEXT NOT NULL
    );`);
  const insert = db.prepare(
    "INSERT OR IGNORE INTO inference_call_journal (call_id, event, entry_json, recorded_at) VALUES (?, ?, ?, ?)");
  const keyOf = (callId: string) => {
    const row = db.prepare("SELECT secret FROM inference_call_key WHERE call_id = ?").get(callId) as { secret: Uint8Array } | undefined;
    return row ? Buffer.from(row.secret) : null;
  };
  const transaction = (work: () => void) => {
    db.exec("BEGIN IMMEDIATE");
    try { work(); db.exec("COMMIT"); } catch (error) { db.exec("ROLLBACK"); throw error; }
  };
  return {
    instance,
    async begin(start) {
      const callId = journalCallId(start.callId), key = newJournalKey(), now = new Date().toISOString();
      transaction(() => {
        db.prepare("INSERT INTO inference_call_key (call_id, secret, created_at) VALUES (?, ?, ?)").run(callId, key, now);
        db.prepare("INSERT INTO inference_call_journal (call_id, event, entry_json, recorded_at) VALUES (?, 'started', ?, ?)")
          .run(callId, sealJournalEntry(key, callId, "started", { ...start, instance }), now);
      });
    },
    async settle(callId, { outcome, ...rest }) {
      const key = keyOf(journalCallId(callId));
      if (!key) throw new Error("The journaled call's key is erased");
      insert.run(callId, outcome, sealJournalEntry(key, callId, outcome, rest), new Date().toISOString());
    },
    async open(limit) {
      return db.prepare(`SELECT s.call_id, s.entry_json AS started, o.event AS outcome_event, o.entry_json AS outcome, k.secret
        FROM inference_call_journal s
        LEFT JOIN inference_call_journal o ON o.call_id = s.call_id AND o.event IN ('answered', 'failed')
        LEFT JOIN inference_call_key k ON k.call_id = s.call_id
        WHERE s.event = 'started' AND NOT EXISTS (SELECT 1 FROM inference_call_journal r WHERE r.call_id = s.call_id AND r.event = 'reconciled')
        ORDER BY s.recorded_at, s.call_id LIMIT ?`).all(limit)
        .map((row) => journaledCall(row.call_id as string, row.started as string, row.outcome_event as string | null,
          row.outcome as string | null, row.secret ? Buffer.from(row.secret as Uint8Array) : null));
    },
    async reconciled(callIds) {
      for (const callId of callIds) {
        journalCallId(callId);
        transaction(() => {
          db.prepare("DELETE FROM inference_call_key WHERE call_id = ?").run(callId);
          insert.run(callId, "reconciled", "{}", new Date().toISOString());
        });
      }
      db.exec(`DELETE FROM inference_call_key WHERE call_id IN (SELECT call_id FROM inference_call_journal WHERE event = 'reconciled');
        PRAGMA wal_checkpoint(TRUNCATE);`);
    },
    async close() { db.close(); },
  };
}

/** Gives every agent run that uses this client a durable journal for its model calls. */
export function journaledInference(client: InferenceClient, journal: InferenceCallJournal): InferenceClient {
  return { binding: client.binding, callJournal: journal, complete: (request) => client.complete(request) };
}

export const RECONCILE_BATCH = 500;
// Longer than an agent run's own execution bound, so another replica's in-flight call is not taken as interrupted.
export const RECONCILE_STALE_AFTER_MS = 15 * 60 * 1000;

/**
 * Writes journaled calls that no committed operation recorded into the workspace, marked as recovered after a process
 * interruption, then erases their keys and marks them reconciled. A call this process started is reconciled as soon as
 * the store is idle, because the store serialises operations; another process's call waits until it is older than
 * `staleAfterMs`. A call whose case partition has been released is erased without being recorded, so the journal does
 * not outlive the case's shredding; a call for an active case partition is left open (`unrouted`), because this store
 * is the shared workspace and may not write that case's rows.
 */
export async function reconcileInferenceCallJournal(
  store: WorkspaceStore, journal: InferenceCallJournal, options: { staleAfterMs?: number; now?: () => number; limit?: number } = {},
): Promise<{ recovered: number; confirmed: number; deferred: number; erased: number; unrouted: number }> {
  const staleAfterMs = options.staleAfterMs ?? RECONCILE_STALE_AFTER_MS;
  const now = options.now ?? Date.now;
  const outcome = await store.run(async (db) => {
    const done: string[] = [];
    let recovered = 0, deferred = 0, erased = 0, unrouted = 0;
    for (const call of await journal.open(options.limit ?? RECONCILE_BATCH)) {
      if (isErasedCall(call)) { erased++; done.push(call.callId); continue; }
      if (call.instance !== journal.instance && now() - Date.parse(call.startedAt) < staleAfterMs) { deferred++; continue; }
      const partition = casePartitionOf(db, call.caseReference);
      if (partition?.status === "released") { erased++; done.push(call.callId); continue; }
      if (partition) { unrouted++; continue; }
      if (recoverJournaledCall(db, call)) recovered++;
      done.push(call.callId);
    }
    return { done, recovered, deferred, erased, unrouted };
  });
  if (outcome.done.length) await journal.reconciled(outcome.done);
  const { recovered, deferred, erased, unrouted } = outcome;
  return { recovered, confirmed: outcome.done.length - recovered - erased, deferred, erased, unrouted };
}
