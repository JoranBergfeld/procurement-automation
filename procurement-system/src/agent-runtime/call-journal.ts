// A write-ahead journal of government-agent model calls, kept outside the workspace transaction. A call is journaled
// durably before its request is sent, so a process that stops before the operation commits cannot lose the call:
// reconciliation later writes it into the workspace against its case.
//
// The journal is append-only, so every entry that could identify a case or describe its calls is sealed with a key
// held for that call alone in a separate, mutable key table. The key row also holds the call's case reference and an
// expiry on the case retention schedule. The key is erased when the call is reconciled into the workspace, when its
// case is shredded, when its case partition has been released, or by the retention job once it expires, so the
// journal keeps no readable case data after any of those.
import { createCipheriv, createDecipheriv, createHash, createHmac, randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import type { InferenceClient, ModelBinding, TokenUsage } from "./inference.ts";
import type { WorkspaceStore } from "../storage/workspace.ts";
import {
  IncompleteCasePartition, UnknownCasePartition, casePartitionId, casePartitionOf, casePartitionsRequired, isCaseReference,
  listCasePartitions,
} from "../storage/case-partition-map.ts";
import {
  UnknownTenderWorkspace, isTenderPartition, listTenderWorkspaces, validTenderWorkspaceId,
} from "../storage/tender-workspaces.ts";
import { recoverJournaledCall } from "./runtime.ts";

/**
 * The store a call runs in and must be recovered into: the shared workspace, a registered tender partition or the
 * call's mapped case partition. It is set by the trusted workspace-routing context through `bindJournalToStore`, never
 * from a request, and is sealed with the case reference under the call's key, so neither can be substituted without
 * that key. An entry without one (legacy, or unbound) is unlocated.
 */
export type JournalStoreLocator =
  | { kind: "shared" }
  | { kind: "tender-partition"; workspaceId: string }
  | { kind: "case-partition"; partitionId: string };

export type JournaledCallStart = {
  callId: string; runId: string; caseReference: string; agentId: string; agentVersion: string; model: ModelBinding; startedAt: string;
  store?: JournalStoreLocator;
};
export type JournaledCallOutcome = {
  outcome: "answered" | "failed"; servedModel: string | null; usage: TokenUsage | null; completedAt: string;
};
export type JournaledCall = JournaledCallStart & { instance: string; outcome: JournaledCallOutcome | null };
/** A sealed call whose key was already erased: it can no longer be read or attributed, only closed. */
export type ErasedJournaledCall = { callId: string; erased: true };
/** A call whose key row's locator does not authenticate its sealed entry: it stays sealed and is never routed. */
export type UnreadableJournaledCall = { callId: string; unreadable: true };
export type OpenJournaledCall = JournaledCall | ErasedJournaledCall | UnreadableJournaledCall;
/** Which call settles: its case binds the operation to that case's row-level security scope. */
export type JournaledCallRef = { callId: string; caseReference: string };
export type JournalEvent = "started" | "answered" | "failed" | "reconciled";

export interface InferenceCallJournal {
  /** The process that journals calls. Its own unreconciled calls cannot still be in flight once its store is idle. */
  readonly instance: string;
  /** Must durably hold the call's key and sealed entry when it resolves; the model is not called if it rejects. */
  begin(start: JournaledCallStart): Promise<void>;
  settle(call: JournaledCallRef, outcome: JournaledCallOutcome): Promise<void>;
  /**
   * Up to `limit` of one case's started calls not yet confirmed in the workspace, in call-id order after `after`, read
   * while bound to that case alone. Paging with the last call id returned reaches every open call of the case. A call
   * whose key is erased, and a legacy entry with no key, belong to no case and are never returned.
   */
  open(caseReference: string, limit: number, after?: string): Promise<OpenJournaledCall[]>;
  /** Closes each of the case's calls, then erases its key; a call whose key is erased is never readable again. */
  reconciled(caseReference: string, callIds: string[]): Promise<void>;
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
    const caseReference = metadataText(entry.caseReference, "caseReference") as string;
    return {
      callId: metadataText(entry.callId, "callId"), runId: metadataText(entry.runId, "runId"),
      caseReference, agentId: metadataText(entry.agentId, "agentId"),
      agentVersion: metadataText(entry.agentVersion, "agentVersion"),
      model: Object.fromEntries((["provider", "deployment", "modelName", "modelVersion", "endpointHost"] as const)
        .map((field) => [field, metadataText(model[field], `model.${field}`)])),
      startedAt: metadataText(entry.startedAt, "startedAt"), instance: metadataText(entry.instance, "instance"),
      ...(entry.store === undefined ? {} : { store: journalStoreLocatorOf(entry.store, caseReference) }),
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

const locatorKey = (store: JournalStoreLocator) => store.kind === "shared" ? "shared"
  : store.kind === "tender-partition" ? `tender-partition:${store.workspaceId}` : `case-partition:${store.partitionId}`;

/**
 * The key row's store binding: an HMAC of the call and its owning store under the call's own key, or null for an
 * unlocated call. It names the store without revealing it once the key is erased, so erasure need not clear it, and
 * it cannot be substituted without the call's key.
 */
export function journalStoreBinding(key: Buffer, callId: string, store: JournalStoreLocator | undefined): Buffer | null {
  if (store === undefined) return null;
  return createHmac("sha256", key).update(`inference-call-store|${callId.toLowerCase()}|${locatorKey(store)}`).digest();
}

/** What the call's key row says about it, checked against the sealed entry before the call is trusted. */
export type JournalKeyRow = { caseReference: string; storeBinding: Buffer | null };

// Rebuilds one call from its journal events: the started entry and, when it was settled, its outcome entry. Given its
// key row, a call is unreadable unless that row's case and store binding authenticate the sealed entry's; a row
// without a binding (a call begun before bindings, or without a locator) leaves the call unlocated.
export function journaledCall(
  callId: string, started: string, outcomeEvent: string | null, outcome: string | null, key: Buffer | null = null,
  row?: JournalKeyRow,
): OpenJournaledCall {
  let entry: (JournaledCallStart & { instance: string }) | undefined;
  let settled: Omit<JournaledCallOutcome, "outcome"> | undefined;
  try {
    if (row && !isSealed(JSON.parse(started))) return { callId, unreadable: true };
    entry = readEntry(started, key, callId, "started") as typeof entry;
    if (!entry) return { callId, erased: true };
    settled = outcomeEvent && outcome
      ? readEntry(outcome, key, callId, outcomeEvent as JournalEvent) as typeof settled : undefined;
  } catch (error) {
    if (row) return { callId, unreadable: true };
    throw error;
  }
  const call = { ...entry, outcome: settled ? { ...settled, outcome: outcomeEvent as "answered" | "failed" } : null };
  if (!row) return call;
  if (entry.caseReference !== row.caseReference || !key) return { callId, unreadable: true };
  const { store, ...unlocated } = call;
  if (row.storeBinding === null) return unlocated;
  try {
    const expected = journalStoreBinding(key, callId, journalStoreLocatorOf(store, entry.caseReference));
    if (expected && expected.length === row.storeBinding.length && timingSafeEqual(expected, row.storeBinding)) return call;
  } catch { /* an invalid sealed locator is unreadable, below */ }
  return { callId, unreadable: true };
}

export const isErasedCall = (call: OpenJournaledCall): call is ErasedJournaledCall => "erased" in call;
export const isUnreadableCall = (call: OpenJournaledCall): call is UnreadableJournaledCall => "unreadable" in call;

/**
 * Validates a store locator for a call of `caseReference`. A case-partition locator must name that case's own
 * partition, so a call cannot be journaled as owned by another case's store.
 */
export function journalStoreLocatorOf(value: unknown, caseReference: string): JournalStoreLocator {
  const locator = value as Record<string, unknown> | null;
  if (typeof locator !== "object" || locator === null || Array.isArray(locator)) throw new Error("Journal field store is not a store locator");
  const fields = Object.keys(locator).length;
  if (locator.kind === "shared" && fields === 1) return { kind: "shared" };
  if (locator.kind === "tender-partition" && fields === 2 && typeof locator.workspaceId === "string"
    && validTenderWorkspaceId(locator.workspaceId)) return { kind: "tender-partition", workspaceId: locator.workspaceId };
  if (locator.kind === "case-partition" && fields === 2 && typeof locator.partitionId === "string") {
    if (!isCaseReference(caseReference) || locator.partitionId !== casePartitionId(caseReference)) {
      throw new Error("Journal store locator does not belong to the call's case");
    }
    return { kind: "case-partition", partitionId: locator.partitionId };
  }
  throw new Error("Journal field store is not a store locator");
}

const sameStore = (a: JournalStoreLocator, b: JournalStoreLocator) =>
  a.kind === b.kind && (a.kind === "shared"
    || (a.kind === "tender-partition" && a.workspaceId === (b as typeof a).workspaceId)
    || (a.kind === "case-partition" && a.partitionId === (b as typeof a).partitionId));

/**
 * A journal whose every call is located in one store, as the workspace-routing context that opened that store knows
 * it. A start that already names a different store is refused rather than overridden. A case-partition binding is
 * also refused for any other case's call.
 */
export function bindJournalToStore(journal: InferenceCallJournal, store: JournalStoreLocator): InferenceCallJournal {
  const kind = store.kind;
  if (kind !== "shared" && kind !== "tender-partition" && kind !== "case-partition") throw new Error("Invalid journal store binding");
  const bound = Object.freeze({ ...store }) as JournalStoreLocator;
  return {
    instance: journal.instance,
    begin(start) {
      if (start.store !== undefined && !sameStore(journalStoreLocatorOf(start.store, start.caseReference), bound)) {
        return Promise.reject(new Error("Journal store locator does not match the store this journal is bound to"));
      }
      try { journalStoreLocatorOf(bound, start.caseReference); } catch (error) { return Promise.reject(error); }
      return journal.begin({ ...start, store: bound });
    },
    settle: (call, outcome) => journal.settle(call, outcome),
    open: (caseReference, limit, after) => journal.open(caseReference, limit, after),
    reconciled: (caseReference, callIds) => journal.reconciled(caseReference, callIds),
    eraseCase: (caseReference) => journal.eraseCase(caseReference),
    retainKeys: (now) => journal.retainKeys(now),
    expiredKeys: (now) => journal.expiredKeys(now),
    close: () => journal.close(),
  };
}

export type JournaledCallRoute =
  | { route: "recover" }
  | { route: "erase"; reason: "released" }
  | { route: "defer"; reason: "unlocated" | "other-store" | "unknown-store" | "mismatched" | "unretained" };

/**
 * Where a readable open call may go, decided from its sealed store locator against the current authority: `root`, the
 * shared workspace that holds the case partition map and tender registry. Nothing is decided from the case reference
 * alone, because a tender store's case reference can equal a mapped case's: an unlocated call is deferred, sealed and
 * unerased, never written, routed or erased. Only a call located in `self` is recovered, and only while that store
 * still owns its case: a shared call whose case has since moved to a partition, a case-partition call whose case is not
 * mapped there (or not active), and a tender call whose tender is no longer registered are all deferred, never
 * redirected. A call located in a case partition that is now released is erased unrecorded by any reconciler, since
 * its sealed locator, not its reference, names that partition.
 */
export function journaledCallRoute(root: DatabaseSync, call: JournaledCall, self: JournalStoreLocator): JournaledCallRoute {
  if (call.store === undefined) return { route: "defer", reason: "unlocated" };
  let store: JournalStoreLocator;
  try { store = journalStoreLocatorOf(call.store, call.caseReference); } catch { return { route: "defer", reason: "mismatched" }; }
  // A tender store's cases are its own: the shared case map does not describe them, so it neither erases nor redirects.
  const partition = store.kind === "tender-partition" ? undefined : casePartitionOf(root, call.caseReference);
  if (store.kind === "case-partition" && partition?.partition_id === store.partitionId && partition.status === "released") {
    return { route: "erase", reason: "released" };
  }
  if (!sameStore(store, self)) return { route: "defer", reason: "other-store" };
  if (store.kind === "case-partition") {
    return partition?.partition_id === store.partitionId ? { route: "recover" } : { route: "defer", reason: "mismatched" };
  }
  if (partition) return { route: "defer", reason: "mismatched" };
  if (store.kind === "tender-partition") {
    return isTenderPartition(root, store.workspaceId) ? { route: "recover" } : { route: "defer", reason: "unknown-store" };
  }
  return casePartitionsRequired(root) ? { route: "defer", reason: "unretained" } : { route: "recover" };
}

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
      BEGIN SELECT RAISE(ABORT, 'A case fence is permanent'); END;
    CREATE TRIGGER IF NOT EXISTS inference_call_key_fixed BEFORE UPDATE ON inference_call_key
      BEGIN SELECT RAISE(ABORT, 'A journal key is fixed until it is erased'); END;`);
  if (!(db.prepare("PRAGMA table_info(inference_call_key)").all() as { name: string }[]).some((column) => column.name === "store_binding")) {
    db.exec("ALTER TABLE inference_call_key ADD COLUMN store_binding BLOB NULL CHECK (store_binding IS NULL OR length(store_binding) = 32)");
  }
  const insert = db.prepare(
    "INSERT OR IGNORE INTO inference_call_journal (call_id, event, entry_json, recorded_at) VALUES (?, ?, ?, ?)");
  const keyOf = (callId: string, caseReference: string) => {
    const row = db.prepare("SELECT secret FROM inference_call_key WHERE call_id = ? AND case_reference = ?")
      .get(callId, caseReference) as { secret: Uint8Array } | undefined;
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
        db.prepare(`INSERT INTO inference_call_key (call_id, secret, case_reference, created_at, expires_at, store_binding)
          VALUES (?, ?, ?, ?, ?, ?)`).run(callId, key, start.caseReference, now, expiresAt, journalStoreBinding(key, callId, start.store));
        db.prepare("INSERT INTO inference_call_journal (call_id, event, entry_json, recorded_at) VALUES (?, 'started', ?, ?)")
          .run(callId, sealed, now);
      });
    },
    async settle({ callId, caseReference }, { outcome, ...rest }) {
      const key = keyOf(journalCallId(callId), caseReference);
      if (!key) throw new Error("The journaled call's key is erased");
      insert.run(callId, outcome, sealJournalEntry(key, callId, outcome, rest), new Date().toISOString());
    },
    async open(caseReference, limit, after = "") {
      return db.prepare(`SELECT s.call_id, s.entry_json AS started, o.event AS outcome_event, o.entry_json AS outcome, k.secret,
          k.case_reference, k.store_binding
        FROM inference_call_journal s
        JOIN inference_call_key k ON k.call_id = s.call_id AND k.case_reference = ?
        LEFT JOIN inference_call_journal o ON o.call_id = s.call_id AND o.event IN ('answered', 'failed')
        WHERE s.event = 'started' AND s.call_id > ?
          AND NOT EXISTS (SELECT 1 FROM inference_call_journal r WHERE r.call_id = s.call_id AND r.event = 'reconciled')
        ORDER BY s.call_id LIMIT ?`).all(caseReference, after, limit)
        .map((row) => journaledCall(row.call_id as string, row.started as string, row.outcome_event as string | null,
          row.outcome as string | null, Buffer.from(row.secret as Uint8Array), {
            caseReference: row.case_reference as string,
            storeBinding: row.store_binding ? Buffer.from(row.store_binding as Uint8Array) : null,
          }));
    },
    async reconciled(caseReference, callIds) {
      for (const callId of callIds) {
        journalCallId(callId);
        transaction(() => {
          if (!keyOf(callId, caseReference)) return;
          insert.run(callId, "reconciled", "{}", new Date().toISOString());
          db.prepare("DELETE FROM inference_call_key WHERE call_id = ?").run(callId);
        });
      }
      // Erases any key of the case a lost earlier pass left behind for an already reconciled call.
      erase("case_reference = ? AND call_id IN (SELECT call_id FROM inference_call_journal WHERE event = 'reconciled')", caseReference);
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
 * Writes journaled calls that no committed operation recorded into `store`, marked as recovered after a process
 * interruption, then erases their keys and marks them reconciled.
 *
 * The journal is read one case at a time, bound to that case alone, for each case the store holds: a reconciler never
 * reads another case's calls, and a call of a case the store does not hold is never visited. `self` is the store's own
 * locator (shared by default); `authority` is the shared workspace that holds the case partition map and tender
 * registry, and is required for any other store. Every call is routed by its authenticated store locator against that
 * authority (`journaledCallRoute`), never by its case reference. A call located in `self` is recovered while its case
 * still belongs there; one located in a released case partition is erased without being recorded; any other call is
 * left open and sealed until its case is shredded or its key expires, as is a call whose key row does not
 * authenticate its entry. An unlocated call is never written, routed or erased here.
 *
 * The shared store serialises its operations, so there routing and recovery happen in one operation and a call this
 * process started is reconciled as soon as the store is idle. A partition store does not serialise operations within
 * this process, so routing is decided in its own operation on the authority before the partition is opened (the two
 * stores are never nested), and every call, this process's included, waits for the `staleAfterMs` lease. The map can
 * change between routing and recovery; the release fence and the shredder's key erasure cover that window, and a
 * partition that becomes unavailable before recovery leaves its calls open for the next pass.
 *
 * `unrouted` counts the calls this store's reconciler leaves open that no reconciler will take: unlocated, mismatched,
 * unreadable and unknown-store calls everywhere, and, in the shared store (which runs last), calls located elsewhere.
 * A partition does not count a call located in another store, whose own reconciler takes it.
 */
export async function reconcileInferenceCallJournal(
  store: WorkspaceStore, journal: InferenceCallJournal,
  options: {
    staleAfterMs?: number; now?: () => number; limit?: number; self?: JournalStoreLocator; authority?: WorkspaceStore;
  } = {},
): Promise<{ recovered: number; confirmed: number; deferred: number; erased: number; unrouted: number }> {
  const staleAfterMs = options.staleAfterMs ?? RECONCILE_STALE_AFTER_MS;
  const now = options.now ?? Date.now;
  const limit = options.limit ?? RECONCILE_BATCH;
  const self = options.self ?? { kind: "shared" } as JournalStoreLocator;
  if (self.kind !== "shared" && !options.authority) throw new Error("Reconciling a partition needs its shared authority");
  const authority = options.authority ?? store;
  const serialised = self.kind === "shared" && authority === store;
  const totals = { recovered: 0, confirmed: 0, deferred: 0, erased: 0, unrouted: 0 };
  const cases = await store.run((db) =>
    (db.prepare("SELECT reference FROM cases ORDER BY reference").all() as { reference: string }[]).map((row) => row.reference));
  const fresh = (call: JournaledCall) =>
    (!serialised || call.instance !== journal.instance) && now() - Date.parse(call.startedAt) < staleAfterMs;
  const uncounted = (route: JournaledCallRoute) => self.kind !== "shared" && route.route === "defer" && route.reason === "other-store";
  for (const caseReference of cases) {
    let after = "";
    for (;;) {
      const calls = await journal.open(caseReference, limit, after);
      const readable = calls.filter((call): call is JournaledCall => !isErasedCall(call) && !isUnreadableCall(call));
      const due = readable.filter((call) => !fresh(call));
      const page = { done: [] as string[], recovered: 0, erased: 0, unrouted: calls.length - readable.length };
      const settle = (routes: JournaledCallRoute[]) => {
        const recover: JournaledCall[] = [];
        due.forEach((call, index) => {
          const route = routes[index];
          if (route.route === "erase") { page.erased++; page.done.push(call.callId); return; }
          if (route.route === "defer") { if (!uncounted(route)) page.unrouted++; return; }
          recover.push(call);
        });
        return recover;
      };
      if (serialised) {
        await store.run((db) => {
          for (const call of settle(due.map((call) => journaledCallRoute(db, call, self)))) {
            if (recoverJournaledCall(db, call)) page.recovered++;
            page.done.push(call.callId);
          }
        });
      } else {
        const recover = settle(await authority.run((root) => due.map((call) => journaledCallRoute(root, call, self))));
        if (recover.length) {
          try {
            page.recovered += await store.run((db) => {
              let count = 0;
              for (const call of recover) if (recoverJournaledCall(db, call)) count++;
              return count;
            });
            page.done.push(...recover.map((call) => call.callId));
          } catch (error) {
            if (!(error instanceof UnknownCasePartition || error instanceof IncompleteCasePartition
              || error instanceof UnknownTenderWorkspace)) throw error;
            page.unrouted += recover.length;
          }
        }
      }
      if (page.done.length) await journal.reconciled(caseReference, page.done);
      totals.recovered += page.recovered;
      totals.confirmed += page.done.length - page.recovered - page.erased;
      totals.deferred += readable.length - due.length;
      totals.erased += page.erased;
      totals.unrouted += page.unrouted;
      if (calls.length < limit || !calls.at(-1)) break;
      after = calls.at(-1)!.callId;
    }
  }
  return totals;
}

/**
 * Reconciles the calls located in one partition store, `self`, opened as `store`: a registered tender partition or an
 * active case partition, routed against `root`, the shared workspace holding the case map and tender registry.
 */
export async function reconcileLocatedInferenceCallJournal(
  root: WorkspaceStore, store: WorkspaceStore, self: JournalStoreLocator, journal: InferenceCallJournal,
  options: { staleAfterMs?: number; now?: () => number; limit?: number } = {},
): Promise<{ recovered: number; confirmed: number; deferred: number; erased: number; unrouted: number }> {
  if (self.kind === "shared") throw new Error("Use reconcileInferenceCallJournal for the shared store");
  return reconcileInferenceCallJournal(store, journal, { ...options, self, authority: root });
}

/**
 * One reconciler per store: every registered tender partition and every routable case partition, each recovering only
 * the calls sealed as located in it, then the shared workspace. `stores` opens a partition's store.
 */
export async function reconcileInferenceCallJournalByStore(
  shared: WorkspaceStore, journal: InferenceCallJournal,
  stores: { tender?: (workspaceId: string) => WorkspaceStore; casePartition?: (reference: string) => WorkspaceStore },
  options: { staleAfterMs?: number; now?: () => number; limit?: number } = {},
): Promise<{ store: JournalStoreLocator; unrouted: number }[]> {
  const results: { store: JournalStoreLocator; unrouted: number }[] = [];
  const { tenders, cases } = await shared.run((db) => ({
    tenders: stores.tender ? listTenderWorkspaces(db).map((row) => String(row.workspace_id))
      .filter((id) => isTenderPartition(db, id)) : [],
    cases: stores.casePartition ? listCasePartitions(db).filter((entry) => entry.routable) : [],
  }));
  for (const workspaceId of tenders) {
    const self: JournalStoreLocator = { kind: "tender-partition", workspaceId };
    const outcome = await reconcileLocatedInferenceCallJournal(shared, stores.tender!(workspaceId), self, journal, options);
    results.push({ store: self, unrouted: outcome.unrouted });
  }
  for (const entry of cases) {
    const self: JournalStoreLocator = { kind: "case-partition", partitionId: entry.partition_id };
    const outcome = await reconcileLocatedInferenceCallJournal(
      shared, stores.casePartition!(entry.case_reference), self, journal, options);
    results.push({ store: self, unrouted: outcome.unrouted });
  }
  // Last, so a call already recovered into its partition is not counted as unrouted here.
  const own = await reconcileInferenceCallJournal(shared, journal, options);
  results.push({ store: { kind: "shared" }, unrouted: own.unrouted });
  return results;
}
