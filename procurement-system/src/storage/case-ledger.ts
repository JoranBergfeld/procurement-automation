import { createCipheriv, createDecipheriv, randomBytes, randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import {
  buildChange, changeDigest, createMemoryLedgerRepository, openLedgerWorkspace, rowsDigest, verifyChain,
  type LedgerChange, type LedgerRead, type LedgerRepository, type LedgerRow,
} from "./ledger-store.ts";

export type CaseDataKey = {
  id: string; caseId: string; recordType: string; rowId: string; secret: Buffer; expiresAt: string | null;
};
export interface CaseLedgerBackend {
  read(caseId: string): Promise<{ read: LedgerRead; keys: CaseDataKey[] }>;
  append(caseId: string, change: LedgerChange, keys: CaseDataKey[], expectedKeys?: string[]): Promise<{ committedAt: string }>;
  retain(now: string): Promise<number>;
  /**
   * Retention that returns the ids of the keys it deleted. Confirming erasure on a geo-secondary checks these ids are
   * gone there, so the confirmation never rests on the secondary's own, possibly not yet replicated, shred markers.
   */
  retainKeyIds?(now: string): Promise<string[]>;
  /**
   * Every key this copy has marked for shredding and no longer holds. Shred markers are never deleted, so this is
   * durable: a later run still confirms an earlier run's shreds, even when it deletes nothing itself. Keys deleted at
   * expiry need no such record, because a copy still holding one counts it as due.
   */
  shreddedKeyIds?(): Promise<string[]>;
  /**
   * Marks for the retention job every key this partition holds for these ledger row ids; returns how many it holds.
   * The runtime only requests; deletion stays with the retention identity.
   */
  requestShred?(caseId: string, rowIds: string[]): Promise<number>;
  /** Keys due at `now` that this copy still holds; zero once retention has reached it. */
  expiredKeys?(now: string): Promise<number>;
  close(): Promise<void>;
}

const due = (expiresAt: string | null, now: string) => expiresAt !== null && Date.parse(expiresAt) <= Date.parse(now);
export type CaseRetention = (row: LedgerRow) => string | null;

export function validateCaseId(caseId: string): string {
  if (!/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,127}$/.test(caseId)) throw new Error("Invalid case partition");
  return caseId;
}

type Envelope = { v: 1; keyId: string; iv: string; tag: string; ciphertext: string };
const aad = (key: Pick<CaseDataKey, "id" | "caseId" | "recordType" | "rowId">) =>
  Buffer.from(JSON.stringify([key.caseId, key.recordType, key.rowId, key.id]));

function encrypt(row: LedgerRow, key: CaseDataKey): LedgerRow {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key.secret, iv);
  cipher.setAAD(aad(key));
  const ciphertext = Buffer.concat([cipher.update(JSON.stringify(row), "utf8"), cipher.final()]);
  const envelope: Envelope = {
    v: 1, keyId: key.id, iv: iv.toString("base64"), tag: cipher.getAuthTag().toString("base64"),
    ciphertext: ciphertext.toString("base64"),
  };
  // Primary-key values may themselves contain personal data, so they are inside the ciphertext too.
  return { rowId: row.rowId, table: row.table, key: "", data: JSON.stringify(envelope) };
}

function decrypt(caseId: string, row: LedgerRow, keys: Map<string, CaseDataKey>): LedgerRow | null {
  if (row.data === null) return null;
  const envelope = JSON.parse(row.data) as Envelope;
  if (envelope.v !== 1) throw new Error("Unknown case ledger ciphertext format");
  const key = keys.get(envelope.keyId);
  if (!key) return null; // A deleted key is an intentional, irreversible removal from the live projection.
  if (key.caseId !== caseId || key.recordType !== row.table || key.rowId !== row.rowId) {
    throw new Error("Case ledger key partition mismatch");
  }
  const decipher = createDecipheriv("aes-256-gcm", key.secret, Buffer.from(envelope.iv, "base64"));
  decipher.setAAD(aad(key));
  decipher.setAuthTag(Buffer.from(envelope.tag, "base64"));
  const plain = JSON.parse(Buffer.concat([
    decipher.update(Buffer.from(envelope.ciphertext, "base64")), decipher.final(),
  ]).toString("utf8")) as LedgerRow;
  if (plain.rowId !== row.rowId || plain.table !== row.table) throw new Error("Case ledger row identity mismatch");
  return plain;
}

/** A case-scoped repository; keys and plaintext are never cached between operations. */
export function caseLedgerRepository(
  backend: CaseLedgerBackend, caseId: string, retention: CaseRetention = () => null,
): LedgerRepository {
  validateCaseId(caseId);
  let readKeyIds = "";
  const keyIds = (keys: CaseDataKey[]) => keys.map((key) => key.id).sort().join(",");
  return {
    async read() {
      const { read, keys } = await backend.read(caseId);
      try {
        readKeyIds = keyIds(keys);
        const byId = new Map(keys.map((key) => [key.id, key]));
        return { ...read, full: true, rows: read.rows.flatMap((row) => {
          const plain = decrypt(caseId, row, byId);
          return plain && plain.data !== null ? [plain] : [];
        }) };
      } finally { for (const key of keys) key.secret.fill(0); }
    },
    async validateRead() {
      const { keys } = await backend.read(caseId);
      try {
        if (keyIds(keys) !== readKeyIds) throw new Error("Checkpoint conflict: case ledger retention state changed; retry the operation");
      } finally { for (const key of keys) key.secret.fill(0); }
    },
    async append(change) {
      if (rowsDigest(change.rows) !== change.rowsSha256 || changeDigest(change) !== change.sha256) {
        throw new Error("Ledger change digest mismatch");
      }
      const keys: CaseDataKey[] = [];
      try {
        const rows = change.rows.map((row) => {
          const expiresAt = retention(row);
          if (expiresAt !== null && (!Number.isFinite(Date.parse(expiresAt)) || new Date(expiresAt).toISOString() !== expiresAt)) {
            throw new Error("Retention expiry must be an explicit UTC timestamp");
          }
          const key = {
            id: randomUUID(), caseId, recordType: row.table, rowId: row.rowId,
            secret: randomBytes(32), expiresAt,
          };
          keys.push(key);
          return encrypt(row, key);
        });
        const encrypted = buildChange(
          { sequence: change.sequence - 1, sha256: change.previousSha256 }, rows,
          change.schema, change.sequences, change.source,
        );
        const result = await backend.append(caseId, encrypted, keys, readKeyIds ? readKeyIds.split(",") : []);
        return { ...result, sha256: encrypted.sha256 };
      } finally { for (const key of keys) key.secret.fill(0); }
    },
    close: () => backend.close(),
  };
}

export function openCaseLedgerWorkspace(repository: LedgerRepository, initialize: (db: DatabaseSync) => void = () => {}) {
  return openLedgerWorkspace(repository, initialize, {
    memoryOnly: true, refreshEveryOperation: true, discardAfterOperation: true,
  });
}

/** Synthetic backend with the same atomic row/key commit boundary as SQL; evidence exposes no keys. */
export function createMemoryCaseLedger() {
  const cases = new Map<string, ReturnType<typeof createMemoryLedgerRepository>>();
  const keys = new Map<string, CaseDataKey>();
  const shreds = new Set<string>();
  let pending: Promise<unknown> = Promise.resolve();
  const atomic = <T>(work: () => T | Promise<T>) => {
    const result = pending.then(work);
    pending = result.then(() => undefined, () => undefined);
    return result;
  };
  const get = (caseId: string) => {
    validateCaseId(caseId);
    let repository = cases.get(caseId);
    if (!repository) { repository = createMemoryLedgerRepository(); cases.set(caseId, repository); }
    return repository;
  };
  const backend: CaseLedgerBackend = {
    read: (caseId) => atomic(async () => ({
        read: await get(caseId).read(0),
        keys: [...keys.values()].filter((key) => key.caseId === caseId).map((key) => ({ ...key, secret: Buffer.from(key.secret) })),
    })),
    append: (caseId, change, added, expected = []) => atomic(async () => {
      const live = [...keys.values()].filter((key) => key.caseId === caseId).map((key) => key.id).sort();
      if (JSON.stringify(live) !== JSON.stringify([...expected].sort())) {
        throw new Error("Checkpoint conflict: case ledger retention state changed; retry the operation");
      }
      const result = await get(caseId).append(change);
      for (const key of added) keys.set(key.id, { ...key, secret: Buffer.from(key.secret) });
      return { committedAt: result?.committedAt ?? new Date().toISOString() };
    }),
    retainKeyIds: (now) => atomic(() => {
      if (!Number.isFinite(Date.parse(now))) throw new Error("Invalid retention clock");
      const removed: string[] = [];
      for (const [id, key] of keys) {
        if (due(key.expiresAt, now) || shreds.has(id)) {
          key.secret.fill(0);
          keys.delete(id);
          removed.push(id);
        }
      }
      return removed;
    }),
    retain: async (now) => (await backend.retainKeyIds!(now)).length,
    shreddedKeyIds: () => atomic(() => [...shreds].filter((id) => !keys.has(id))),
    expiredKeys: (now) => atomic(() => [...keys.values()].filter((key) => due(key.expiresAt, now) || shreds.has(key.id)).length),
    requestShred: (caseId, rowIds) => atomic(() => {
      validateCaseId(caseId);
      const wanted = new Set(rowIds);
      const held = [...keys.values()].filter((key) => key.caseId === caseId && wanted.has(key.rowId));
      for (const key of held) shreds.add(key.id);
      return held.length;
    }),
    async close() {},
  };
  return {
    forCase: (caseId: string, retention?: CaseRetention) => caseLedgerRepository(backend, caseId, retention),
    retain: backend.retain,
    retainKeyIds: backend.retainKeyIds!,
    shreddedKeyIds: backend.shreddedKeyIds!,
    expiredKeys: backend.expiredKeys!,
    shred: backend.requestShred!,
    /**
     * A geo-secondary stand-in. Shred markers and key deletions replicate separately: `catchUpMarkers` applies only the
     * shred requests, `catchUp` applies everything. Its own due count includes marked keys, as on SQL.
     */
    replica() {
      const snapshot = () => new Map([...keys.values()].map((key) => [key.id, key.expiresAt]));
      let copy = snapshot();
      let marked = new Set(shreds);
      let role: "geo-secondary" | "primary" | "unknown" = "geo-secondary";
      return {
        catchUpMarkers() { marked = new Set(shreds); },
        catchUp() { copy = snapshot(); marked = new Set(shreds); },
        promote() { role = "primary"; },
        async role() { return role; },
        async expiredKeys(now: string) { return [...copy].filter(([id, expiresAt]) => due(expiresAt, now) || marked.has(id)).length; },
        async heldKeys(keyIds: string[]) { return keyIds.filter((id) => copy.has(id)).length; },
      };
    },
    async evidence(caseId: string) {
      const repository = get(caseId);
      return { rows: (await repository.read(0)).rows, chain: verifyChain(repository.changes) };
    },
  };
}
