// A write-ahead journal of government-agent model calls, kept outside the workspace transaction. A call is journaled
// durably before its request is sent, so a process that stops before the operation commits cannot lose the call:
// reconciliation later writes it into the workspace against its case.
//
// The journal is append-only, so every entry that could identify a case or describe its calls is sealed with a key
// held for that call alone in a separate, mutable key table. The key row also holds the call's case reference and an
// expiry on the case retention schedule. The key is erased when the call is reconciled into the workspace, when its
// case is shredded, when its case partition has been released, or by the retention job once it expires, so the
// journal keeps no readable case data after any of those.
import { createCipheriv, createDecipheriv, createHash, randomBytes, randomUUID } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import type { InferenceClient, ModelBinding, TokenUsage } from "./inference.ts";
import type { WorkspaceStore } from "../storage/workspace.ts";
import { casePartitionOf, casePartitionsRequired } from "../storage/case-partition-map.ts";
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
  /**
   * Up to `limit` started calls not yet confirmed in the workspace, in call-id order after `after`. Paging with the
   * last call id returned reaches every open call, however many earlier ones stay open.
   */
  open(limit: number, after?: string): Promise<OpenJournaledCall[]>;
  /** Erases each call's key, then closes it; a call whose key is erased is never readable again. */
  reconciled(callIds: string[]): Promise<void>;
  /**
   * Fences the case permanently, then erases the keys of every unreconciled call for it, in one transaction; returns
   * how many it erased. A `begin` for the case either commits first, and its key is erased here, or waits and is then
   * refused, so no key for the case can be written after this resolves.
   */
  eraseCase(caseReference: string): Promise<number>;
  /** Erases every key whose retention expiry is at or before `now`; returns how many it erased. */
  retainKeys(now: string): Promise<number>;
  /** Keys due at `now` that are still readable; zero once retention has run. */
  expiredKeys(now: string): Promise<number>;
  close(): Promise<void>;
}

/** When a call's key expires, on the same schedule as the case data written with it; null never expires. */
export type JournalKeyExpiry = (start: JournaledCallStart) => string | null;
export const NO_KEY_EXPIRY: JournalKeyExpiry = () => null;

/**
 * The synthetic case-partition retention schedule (CASE_LEDGER_SYNTHETIC_RETENTION_DAYS), measured from the call's
 * start. Every call's key gets it, even a call for a shared-workspace case, which is never later than the schedule of
 * any case row written with or after the call. Unset means no expiry, as for case partitions.
 */
export function syntheticJournalKeyExpiry(env: NodeJS.ProcessEnv): JournalKeyExpiry {
  const value = env.CASE_LEDGER_SYNTHETIC_RETENTION_DAYS;
  if (value === undefined || value === "") return NO_KEY_EXPIRY;
  const days = Number(value);
  if (!Number.isInteger(days) || days < 1) throw new Error("CASE_LEDGER_SYNTHETIC_RETENTION_DAYS must be a positive whole number");
  return (start) => new Date(Date.parse(start.startedAt) + days * 86_400_000).toISOString();
}

export function journalKeyExpiryOf(expiry: JournalKeyExpiry, start: JournaledCallStart): string | null {
  const expiresAt = expiry(start);
  if (expiresAt !== null && (!Number.isFinite(Date.parse(expiresAt)) || new Date(expiresAt).toISOString() !== expiresAt)) {
    throw new Error("Journal key expiry must be an explicit UTC timestamp");
  }
  return expiresAt;
}

export function retentionClock(now: string): string {
  if (!Number.isFinite(Date.parse(now))) throw new Error("Invalid retention clock");
  return new Date(now).toISOString();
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

// The journal sits outside case-scoped row-level security, so it may hold call metadata only, never case content
// (prompts, answers, documents). Every entry is rebuilt from this allowlist: other fields are dropped, and any
// metadata string longer than a label or identifier is refused.
const METADATA_TEXT_LIMIT = 256;
function metadataText(value: unknown, field: string, nullable = false): string | null {
  if (nullable && value === null) return null;
  if (typeof value !== "string" || value.length > METADATA_TEXT_LIMIT) throw new Error(`Journal field ${field} is not call metadata`);
  return value;
}
function metadataCount(value: unknown, field: string): number | undefined {
  if (value === undefined) return undefined;
  if (!Number.isSafeInteger(value) || (value as number) < 0) throw new Error(`Journal field ${field} is not call metadata`);
  return value as number;
}
type EntryFields = Record<string, unknown>;
export function journalMetadataOf(event: JournalEvent, entry: EntryFields): EntryFields {
  if (event === "started") {
    const model = entry.model as EntryFields | null;
    if (typeof model !== "object" || model === null) throw new Error("Journal field model is not call metadata");
    return {
      callId: metadataText(entry.callId, "callId"), runId: metadataText(entry.runId, "runId"),
      caseReference: metadataText(entry.caseReference, "caseReference"), agentId: metadataText(entry.agentId, "agentId"),
      agentVersion: metadataText(entry.agentVersion, "agentVersion"),
      model: Object.fromEntries((["provider", "deployment", "modelName", "modelVersion", "endpointHost"] as const)
        .map((field) => [field, metadataText(model[field], `model.${field}`)])),
      startedAt: metadataText(entry.startedAt, "startedAt"), instance: metadataText(entry.instance, "instance"),
    };
  }
  if (event === "answered" || event === "failed") {
    const usage = entry.usage as EntryFields | null;
    if (usage !== null && (typeof usage !== "object" || Array.isArray(usage))) throw new Error("Journal field usage is not call metadata");
    return {
      servedModel: metadataText(entry.servedModel, "servedModel", true),
      usage: usage === null ? null : JSON.parse(JSON.stringify({
        inputTokens: metadataCount(usage.inputTokens, "usage.inputTokens") ?? 0,
        outputTokens: metadataCount(usage.outputTokens, "usage.outputTokens") ?? 0,
        cachedInputTokens: metadataCount(usage.cachedInputTokens, "usage.cachedInputTokens"),
        unmeasuredRetryAttempts: metadataCount(usage.unmeasuredRetryAttempts, "usage.unmeasuredRetryAttempts"),
      })),
      completedAt: metadataText(entry.completedAt, "completedAt"),
    };
  }
  throw new Error(`Journal event ${event} carries no sealed entry`);
}

/** Seals one journal entry with its call's key, bound to the call and event so it cannot be replayed elsewhere. */
export function sealJournalEntry(key: Buffer, callId: string, event: JournalEvent, entry: EntryFields): string {
  if (key.length !== 32) throw new Error("Journal keys must be 32 bytes");
  const metadata = journalMetadataOf(event, entry);
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  cipher.setAAD(aad(callId, event));
  const data = Buffer.concat([cipher.update(JSON.stringify(metadata), "utf8"), cipher.final()]);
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

/**
 * A shredded case's fence holds this digest, not its reference, so the fence keeps no case identifier in clear.
 * It hashes the UTF-16LE form so SQL row-level security can recompute it from the bound nvarchar case reference.
 */
export const caseFenceDigest = (caseReference: string) => createHash("sha256").update(caseReference, "utf16le").digest();
export const CASE_FENCED = "The case of this call is shredded; its calls cannot be journaled";

/** A local SQLite journal for single-process workspaces, flushed to disk before each call is made. */
export function sqliteCallJournal(
  path: string, instance = PROCESS_INSTANCE, keyExpiry: JournalKeyExpiry = NO_KEY_EXPIRY,
): InferenceCallJournal {
  const db = new DatabaseSync(path);
  // secure_delete overwrites an erased key's bytes; a truncating checkpoint after erasure drops its earlier WAL pages.
  db.exec(`PRAGMA journal_mode = WAL; PRAGMA synchronous = FULL; PRAGMA secure_delete = ON;
    CREATE TABLE IF NOT EXISTS inference_call_journal (
      call_id TEXT NOT NULL, event TEXT NOT NULL CHECK (event IN ('started', 'answered', 'failed', 'reconciled')),
      entry_json TEXT NOT NULL, recorded_at TEXT NOT NULL, PRIMARY KEY (call_id, event)
    );
    CREATE TABLE IF NOT EXISTS inference_call_key (
      call_id TEXT PRIMARY KEY, secret BLOB NOT NULL CHECK (length(secret) = 32), case_reference TEXT NOT NULL,
      created_at TEXT NOT NULL, expires_at TEXT NULL
    );
    CREATE INDEX IF NOT EXISTS inference_call_key_case ON inference_call_key (case_reference);
    CREATE INDEX IF NOT EXISTS inference_call_key_expiry ON inference_call_key (expires_at) WHERE expires_at IS NOT NULL;
    CREATE TABLE IF NOT EXISTS inference_call_case_fence (case_digest BLOB PRIMARY KEY CHECK (length(case_digest) = 32), fenced_at TEXT NOT NULL);
    CREATE TRIGGER IF NOT EXISTS inference_call_case_fence_final BEFORE DELETE ON inference_call_case_fence
      BEGIN SELECT RAISE(ABORT, 'A case fence is permanent'); END;
    CREATE TRIGGER IF NOT EXISTS inference_call_case_fence_fixed BEFORE UPDATE ON inference_call_case_fence
      BEGIN SELECT RAISE(ABORT, 'A case fence is permanent'); END;`);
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
  // Deleting a key row drops the secret and the case reference together; the checkpoint drops their WAL copies.
  const erase = (where: string, ...params: string[]) => {
    const erased = Number(db.prepare(`DELETE FROM inference_call_key WHERE ${where}`).run(...params).changes);
    db.exec("PRAGMA wal_checkpoint(TRUNCATE)");
    return erased;
  };
  return {
    instance,
    async begin(start) {
      const callId = journalCallId(start.callId), key = newJournalKey(), now = new Date().toISOString();
      const expiresAt = journalKeyExpiryOf(keyExpiry, start);
      const sealed = sealJournalEntry(key, callId, "started", { ...start, instance });
      transaction(() => {
        if (db.prepare("SELECT 1 FROM inference_call_case_fence WHERE case_digest = ?").get(caseFenceDigest(start.caseReference))) {
          throw new Error(CASE_FENCED);
        }
        db.prepare("INSERT INTO inference_call_key (call_id, secret, case_reference, created_at, expires_at) VALUES (?, ?, ?, ?, ?)")
          .run(callId, key, start.caseReference, now, expiresAt);
        db.prepare("INSERT INTO inference_call_journal (call_id, event, entry_json, recorded_at) VALUES (?, 'started', ?, ?)")
          .run(callId, sealed, now);
      });
    },
    async settle(callId, { outcome, ...rest }) {
      const key = keyOf(journalCallId(callId));
      if (!key) throw new Error("The journaled call's key is erased");
      insert.run(callId, outcome, sealJournalEntry(key, callId, outcome, rest), new Date().toISOString());
    },
    async open(limit, after = "") {
      return db.prepare(`SELECT s.call_id, s.entry_json AS started, o.event AS outcome_event, o.entry_json AS outcome, k.secret
        FROM inference_call_journal s
        LEFT JOIN inference_call_journal o ON o.call_id = s.call_id AND o.event IN ('answered', 'failed')
        LEFT JOIN inference_call_key k ON k.call_id = s.call_id
        WHERE s.event = 'started' AND s.call_id > ?
          AND NOT EXISTS (SELECT 1 FROM inference_call_journal r WHERE r.call_id = s.call_id AND r.event = 'reconciled')
        ORDER BY s.call_id LIMIT ?`).all(after, limit)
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
      erase("call_id IN (SELECT call_id FROM inference_call_journal WHERE event = 'reconciled')");
    },
    async eraseCase(caseReference) {
      // BEGIN IMMEDIATE serialises this with every begin, here and in any other process sharing the file.
      let erased = 0;
      transaction(() => {
        db.prepare("INSERT OR IGNORE INTO inference_call_case_fence (case_digest, fenced_at) VALUES (?, ?)")
          .run(caseFenceDigest(caseReference), new Date().toISOString());
        erased = Number(db.prepare("DELETE FROM inference_call_key WHERE case_reference = ?").run(caseReference).changes);
      });
      db.exec("PRAGMA wal_checkpoint(TRUNCATE)");
      return erased;
    },
    async retainKeys(now) { return erase("expires_at IS NOT NULL AND expires_at <= ?", retentionClock(now)); },
    async expiredKeys(now) {
      return Number((db.prepare("SELECT count(*) AS n FROM inference_call_key WHERE expires_at IS NOT NULL AND expires_at <= ?")
        .get(retentionClock(now)) as { n: number }).n);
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
 * not outlive the case's shredding. A call that this store may not record is left open and sealed (`unrouted`) until
 * its case is shredded or its key expires: one for an active case partition, because this store is the shared
 * workspace and may not write that case's rows, and, once case partitions are required, one for an unmapped case,
 * because the shared workspace has no retention schedule for it. Each pass pages through every open call, so calls
 * left open never hold back newer ones.
 *
 * Recovery into this store, and the same-process shortcut, are sound only when every call for a case without a
 * partition runs through this store (`sharedStoreHoldsUnmappedCases`). Case-ledger tender partitions run on their own
 * stores and share this process's journal, and the journal does not record which store a call ran in, so this store
 * can neither tell that such a call has settled nor that it belongs elsewhere. Unless the caller asserts the store is
 * exclusive, an unmapped call is therefore left open and unrouted, never recovered here and never erased early.
 */
export async function reconcileInferenceCallJournal(
  store: WorkspaceStore, journal: InferenceCallJournal,
  options: { staleAfterMs?: number; now?: () => number; limit?: number; sharedStoreHoldsUnmappedCases?: boolean } = {},
): Promise<{ recovered: number; confirmed: number; deferred: number; erased: number; unrouted: number }> {
  const exclusive = options.sharedStoreHoldsUnmappedCases === true;
  const staleAfterMs = options.staleAfterMs ?? RECONCILE_STALE_AFTER_MS;
  const now = options.now ?? Date.now;
  const limit = options.limit ?? RECONCILE_BATCH;
  const totals = { recovered: 0, confirmed: 0, deferred: 0, erased: 0, unrouted: 0 };
  let after = "";
  for (;;) {
    const page = await store.run(async (db) => {
      const calls = await journal.open(limit, after);
      const done: string[] = [];
      let recovered = 0, deferred = 0, erased = 0, unrouted = 0;
      for (const call of calls) {
        if (isErasedCall(call)) { erased++; done.push(call.callId); continue; }
        if (call.instance !== journal.instance && now() - Date.parse(call.startedAt) < staleAfterMs) { deferred++; continue; }
        const partition = casePartitionOf(db, call.caseReference);
        if (partition?.status === "released") { erased++; done.push(call.callId); continue; }
        if (partition || !exclusive || casePartitionsRequired(db)) { unrouted++; continue; }
        if (recoverJournaledCall(db, call)) recovered++;
        done.push(call.callId);
      }
      return { last: calls.at(-1)?.callId, full: calls.length >= limit, done, recovered, deferred, erased, unrouted };
    });
    if (page.done.length) await journal.reconciled(page.done);
    totals.recovered += page.recovered;
    totals.confirmed += page.done.length - page.recovered - page.erased;
    totals.deferred += page.deferred;
    totals.erased += page.erased;
    totals.unrouted += page.unrouted;
    if (!page.full || !page.last) return totals;
    after = page.last;
  }
}
