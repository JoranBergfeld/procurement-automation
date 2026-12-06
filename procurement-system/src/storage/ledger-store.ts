import { createHash } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync, type SQLInputValue } from "node:sqlite";
import { changedRows, type ChangesetValue } from "./changeset.ts";
import { PRESERVE_ATTEMPTS, type CheckpointCommit, type DiscardPreservation, type DiscardReason, type SecondaryConfirmation,
  type WorkspaceStore } from "./workspace.ts";

// The system of record held as rows in SQL ledger tables. Each replica keeps a disposable local SQLite cache of the
// workspace, runs every operation against it under a session, and commits the rows the operation touched as one
// numbered, hash-chained change. Changes must follow the head directly, so a stale replica is a "Checkpoint conflict"
// exactly as with the whole-image checkpoint, and existing retries keep their meaning.
export const LEDGER_STORE = "sqlite-row-changes-in-azure-sql-ledger-tables";
export const LEDGER_GENESIS_SHA256 = "0".repeat(64);
const HASH_FORMAT = "procurement-ledger-v1";

type Tagged = ["i", string] | ["r", number | string] | ["t", string] | ["b", string] | null;
export type LedgerRow = { rowId: string; table: string; key: string; data: string | null };
export type LedgerHead = { sequence: number; sha256: string; sequences: string; committedAt: string };
export type LedgerChange = {
  sequence: number; previousSha256: string; sha256: string; rowsSha256: string;
  // Set when the change carries the whole schema and every live row; rows absent from such a change are deleted.
  schema: string | null;
  sequences: string;
  source: string | null;
  rows: LedgerRow[];
};
export type LedgerRead = { head: LedgerHead | null; full: boolean; schema: string | null; rows: LedgerRow[] };

export interface LedgerRepository {
  // Everything committed after `after`, read at one consistent point. A full read (after = 0, or a schema change since
  // `after`) returns every live row and the latest schema. Rows named in `touched` are returned whatever their
  // sequence; a touched row absent from the result has never been committed.
  read(after: number, touched?: string[]): Promise<LedgerRead>;
  // Appends a change that must directly follow the head; otherwise it rejects with a "Checkpoint conflict".
  append(change: LedgerChange): Promise<{ committedAt: string; sha256?: string } | void>;
  validateRead?(): Promise<void>;
  confirmOnSecondary?(commit: CheckpointCommit, timeoutMs: number): Promise<SecondaryConfirmation>;
  close(): Promise<void>;
}

export const sha256 = (text: string | Uint8Array) => createHash("sha256").update(text).digest("hex");
export const ledgerConflict = (sequence: number) =>
  new Error(`Checkpoint conflict: ledger change ${sequence} was already committed by another writer`);

export function rowsDigest(rows: LedgerRow[]) {
  return sha256(JSON.stringify(rows.map((row) => [row.rowId, row.table, row.key, row.data])));
}

export function changeDigest(change: Omit<LedgerChange, "sha256" | "rows">) {
  return sha256([HASH_FORMAT, change.sequence, change.previousSha256, change.rowsSha256, change.schema ?? "",
    change.sequences, change.source ?? ""].join("\n"));
}

export function buildChange(
  head: Pick<LedgerHead, "sequence" | "sha256"> | null, rows: LedgerRow[],
  schema: string | null, sequences: string, source: string | null = null,
): LedgerChange {
  const sorted = [...rows].sort((a, b) => (a.rowId < b.rowId ? -1 : a.rowId > b.rowId ? 1 : 0));
  const base = {
    sequence: (head?.sequence ?? 0) + 1, previousSha256: head?.sha256 ?? LEDGER_GENESIS_SHA256,
    rowsSha256: rowsDigest(sorted), schema, sequences, source,
  };
  return { ...base, sha256: changeDigest(base), rows: sorted };
}

/** Recomputes the hash chain over changes in sequence order and names the first change that breaks it. */
export function verifyChain(changes: Omit<LedgerChange, "rows">[]): { verified: boolean; changes: number; failure: string | null } {
  let previous = LEDGER_GENESIS_SHA256;
  for (const [index, change] of changes.entries()) {
    if (change.sequence !== index + 1) return { verified: false, changes: changes.length, failure: `sequence-gap-at-${index + 1}` };
    if (change.previousSha256 !== previous) return { verified: false, changes: changes.length, failure: `broken-link-at-${change.sequence}` };
    if (changeDigest(change) !== change.sha256) return { verified: false, changes: changes.length, failure: `digest-mismatch-at-${change.sequence}` };
    previous = change.sha256;
  }
  return { verified: true, changes: changes.length, failure: null };
}

function tag(value: unknown): Tagged {
  if (value === null || value === undefined) return null;
  if (typeof value === "bigint") return ["i", value.toString()];
  if (typeof value === "number") return ["r", Number.isFinite(value) ? value : String(value)];
  if (typeof value === "string") return ["t", value];
  if (value instanceof Uint8Array) return ["b", Buffer.from(value).toString("base64")];
  throw new Error(`Unsupported SQLite value ${typeof value}`);
}

function untag(value: Tagged): SQLInputValue {
  if (value === null) return null;
  switch (value[0]) {
    case "i": return BigInt(value[1]);
    case "r": return Number(value[1]);
    case "t": return value[1];
    case "b": return Buffer.from(value[1], "base64");
  }
}

const quote = (name: string) => `"${name.replaceAll('"', '""')}"`;
type TableInfo = { columns: string[]; pk: string[] };

function tableInfo(db: DatabaseSync, cache: Map<string, TableInfo>, table: string): TableInfo {
  let info = cache.get(table);
  if (!info) {
    const columns = db.prepare(`PRAGMA table_info(${quote(table)})`).all() as { name: string; pk: number }[];
    if (columns.length === 0) throw new Error(`Unknown workspace table ${table}`);
    info = { columns: columns.map((c) => c.name), pk: columns.filter((c) => c.pk > 0).map((c) => c.name) };
    cache.set(table, info);
  }
  return info;
}

const keyOf = (values: unknown[]) => JSON.stringify(values.map(tag));
const rowIdOf = (table: string, key: string) => sha256(`${table}\u0000${key}`);

/** Ledger row ids (as used for per-row keys) of the rows of `table` that match `where`. */
export function ledgerRowIdsWhere(db: DatabaseSync, table: string, where: string, ...params: SQLInputValue[]): string[] {
  const info = tableInfo(db, new Map(), table);
  const statement = db.prepare(`SELECT ${info.pk.map(quote).join(", ")} FROM ${quote(table)} WHERE ${where}`);
  statement.setReadBigInts(true);
  return (statement.all(...params) as Record<string, unknown>[]).map((row) => rowIdOf(table, keyOf(info.pk.map((c) => row[c]))));
}

function userTables(db: DatabaseSync): string[] {
  return (db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name").all() as { name: string }[])
    .map((row) => row.name);
}

/** The schema as ordered DDL. Ordering by type then name keeps it stable when triggers are dropped and recreated. */
export function schemaOf(db: DatabaseSync): string {
  return JSON.stringify(db.prepare(`SELECT type, name, sql FROM sqlite_master WHERE sql IS NOT NULL AND name NOT LIKE 'sqlite_%'
    ORDER BY CASE type WHEN 'table' THEN 0 WHEN 'index' THEN 1 WHEN 'view' THEN 2 ELSE 3 END, name`).all()
    .map((row) => [row.type, row.name, row.sql]));
}

export function sequencesOf(db: DatabaseSync): string {
  if (!db.prepare("SELECT 1 FROM sqlite_master WHERE name = 'sqlite_sequence'").get()) return "[]";
  const statement = db.prepare("SELECT name, seq FROM sqlite_sequence ORDER BY name");
  statement.setReadBigInts(true);
  return JSON.stringify(statement.all().map((row) => [row.name, String(row.seq)]));
}

function rowFor(db: DatabaseSync, cache: Map<string, TableInfo>, table: string, key: string): LedgerRow {
  const info = tableInfo(db, cache, table);
  const values = (JSON.parse(key) as Tagged[]).map(untag);
  const statement = db.prepare(`SELECT * FROM ${quote(table)} WHERE ${info.pk.map((c) => `${quote(c)} IS ?`).join(" AND ")}`);
  statement.setReadBigInts(true);
  const found = statement.get(...values) as Record<string, unknown> | undefined;
  return {
    rowId: rowIdOf(table, key), table, key,
    data: found ? JSON.stringify(Object.fromEntries(info.columns.map((c) => [c, tag(found[c])]))) : null,
  };
}

/** Every live row of every table, as committed by a schema-carrying change. */
export function allRows(db: DatabaseSync, cache = new Map<string, TableInfo>()): LedgerRow[] {
  const rows: LedgerRow[] = [];
  for (const table of userTables(db)) {
    const info = tableInfo(db, cache, table);
    if (info.pk.length === 0) throw new Error(`Workspace table ${table} has no primary key and cannot be replicated`);
    const statement = db.prepare(`SELECT * FROM ${quote(table)}`);
    statement.setReadBigInts(true);
    for (const found of statement.iterate() as Iterable<Record<string, unknown>>) {
      const key = keyOf(info.pk.map((c) => found[c]));
      rows.push({ rowId: rowIdOf(table, key), table, key,
        data: JSON.stringify(Object.fromEntries(info.columns.map((c) => [c, tag(found[c])]))) });
    }
  }
  return rows;
}

/** The genesis change for a workspace held in one SQLite database, such as an imported checkpoint image. */
export function snapshotChange(db: DatabaseSync, source: string | null): LedgerChange {
  return buildChange(null, allRows(db), schemaOf(db), sequencesOf(db), source);
}

function writeRows(db: DatabaseSync, cache: Map<string, TableInfo>, rows: { table: string; key: string; data: string | null }[]) {
  for (const row of rows) {
    const info = tableInfo(db, cache, row.table);
    const remove = db.prepare(`DELETE FROM ${quote(row.table)} WHERE ${info.pk.map((c) => `${quote(c)} IS ?`).join(" AND ")}`);
    remove.setReadBigInts(true);
    remove.run(...(JSON.parse(row.key) as Tagged[]).map(untag));
    if (row.data === null) continue;
    const data = JSON.parse(row.data) as Record<string, Tagged>;
    const columns = Object.keys(data).filter((c) => info.columns.includes(c));
    // Big-integer results keep run() from failing on rowids beyond Number.MAX_SAFE_INTEGER.
    const insert = db.prepare(`INSERT INTO ${quote(row.table)} (${columns.map(quote).join(", ")}) VALUES (${columns.map(() => "?").join(", ")})`);
    insert.setReadBigInts(true);
    insert.run(...columns.map((c) => untag(data[c])));
  }
}

function writeSequences(db: DatabaseSync, sequences: string) {
  if (!db.prepare("SELECT 1 FROM sqlite_master WHERE name = 'sqlite_sequence'").get()) return;
  db.exec("DELETE FROM sqlite_sequence");
  const insert = db.prepare("INSERT INTO sqlite_sequence (name, seq) VALUES (?, ?)");
  insert.setReadBigInts(true);
  for (const [name, seq] of JSON.parse(sequences) as [string, string][]) insert.run(name, BigInt(seq));
}

// Replicated rows already include whatever the originating triggers wrote, so triggers must not fire again while they
// are applied, and foreign keys are not re-enforced against rows that arrive in key order rather than causal order.
function withoutTriggers(db: DatabaseSync, apply: () => void) {
  db.exec("PRAGMA foreign_keys = OFF");
  try {
    db.exec("BEGIN IMMEDIATE");
    try {
      const triggers = db.prepare("SELECT name, sql FROM sqlite_master WHERE type = 'trigger' ORDER BY name").all() as { name: string; sql: string }[];
      for (const trigger of triggers) db.exec(`DROP TRIGGER ${quote(trigger.name)}`);
      apply();
      for (const trigger of triggers) db.exec(trigger.sql);
      db.exec("COMMIT");
    } catch (error) {
      db.exec("ROLLBACK");
      throw error;
    }
  } finally {
    db.exec("PRAGMA foreign_keys = ON");
  }
}

/** Builds a workspace database at `path` from a full read. */
export function restoreDatabase(path: string, read: LedgerRead): DatabaseSync {
  if (!read.head || !read.full || read.schema === null) throw new Error("A full ledger read is required to restore the workspace");
  const db = new DatabaseSync(path);
  try {
    db.exec("PRAGMA journal_mode = DELETE");
    // The file is a disposable cache of the ledger, rebuilt from SQL whenever it is in doubt, so it never needs fsync.
    db.exec("PRAGMA synchronous = OFF");
    const schema = JSON.parse(read.schema) as [string, string, string][];
    for (const [type, , sql] of schema) if (type !== "trigger") db.exec(sql);
    const cache = new Map<string, TableInfo>();
    withoutTriggers(db, () => {
      writeRows(db, cache, read.rows);
      writeSequences(db, read.head!.sequences);
    });
    for (const [type, , sql] of schema) if (type === "trigger") db.exec(sql);
    db.exec("PRAGMA foreign_keys = ON");
    return db;
  } catch (error) {
    db.close();
    throw error;
  }
}

export async function openLedgerWorkspace(
  repository: LedgerRepository,
  initialize: (db: DatabaseSync) => void = () => {},
  options: {
    memoryOnly?: boolean; refreshEveryOperation?: boolean; discardAfterOperation?: boolean; preserveOnDiscard?: DiscardPreservation;
  } = {},
): Promise<WorkspaceStore> {
  const directory = await mkdtemp(join(tmpdir(), "procurement-ledger-"));
  let generation = 0;
  let discards = 0;
  let db: DatabaseSync | undefined;
  let head: LedgerHead | null = null;
  let cache = new Map<string, TableInfo>();
  // Local state an uncommitted or rejected operation may have changed, restored from SQL before the next operation.
  let repair: Map<string, { table: string; key: string }> | "full" = "full";
  let pending: Promise<unknown> = Promise.resolve();
  let closed = false;

  async function sync() {
    const full = options.refreshEveryOperation || repair === "full" || !db || !head;
    const touched = repair === "full" ? [] : [...repair.entries()];
    const read = await repository.read(full ? 0 : head!.sequence, touched.map(([rowId]) => rowId));
    if (!read.head) throw new Error("The ledger store is empty; import the checkpoint before opening it");
    if (read.full) {
      db?.close();
      cache = new Map();
      db = restoreDatabase(options.memoryOnly ? ":memory:" : join(directory, `workspace-${++generation}.sqlite`), read);
    } else {
      const returned = new Set(read.rows.map((row) => row.rowId));
      const missing = touched.filter(([rowId]) => !returned.has(rowId)).map(([, row]) => ({ ...row, data: null }));
      if (read.rows.length || missing.length || read.head.sequences !== sequencesOf(db!)) {
        withoutTriggers(db!, () => {
          writeRows(db!, cache, [...read.rows, ...missing]);
          writeSequences(db!, read.head!.sequences);
        });
      }
    }
    head = read.head;
    repair = new Map();
  }

  function remember(changeset: Uint8Array | undefined, schemaChanged: boolean) {
    if (schemaChanged || repair === "full" || !changeset) { repair = "full"; return; }
    for (const row of changedRows(changeset)) {
      const key = keyOf(row.key);
      repair.set(rowIdOf(row.table, key), { table: row.table, key });
    }
  }

  // Before the next sync reverts a discarded operation, keeps a copy of the local cache if the operation may have
  // changed a preserved table. A copy cannot be taken while the operation left a transaction open.
  async function snapshot(changeset: Uint8Array | undefined): Promise<string | null> {
    const tables = options.preserveOnDiscard?.tables;
    if (!options.preserveOnDiscard || !db) return null;
    if (changeset && tables && !changedRows(changeset).some((row) => tables.includes(row.table))) return null;
    const copy = join(directory, `discarded-${++discards}.sqlite`);
    try {
      db.prepare("VACUUM INTO ?").run(copy);
      return copy;
    } catch (error) {
      console.error(error);
      options.preserveOnDiscard.lost(error);
      await rm(copy, { force: true });
      return null;
    }
  }

  async function preserve(copy: string | null, reason: DiscardReason): Promise<void> {
    const preservation = options.preserveOnDiscard;
    if (!copy || !preservation) return;
    try {
      const discarded = new DatabaseSync(copy, { readOnly: true });
      try {
        for (let attempt = 1; ; attempt++) {
          try {
            await apply((local) => { preservation.preserve(discarded, local, reason); }, false);
            return;
          } catch (error) {
            if (attempt >= PRESERVE_ATTEMPTS || !/Checkpoint conflict/.test(String((error as Error)?.message))) throw error;
          }
        }
      } finally { discarded.close(); }
    } catch (error) {
      console.error(error);
      preservation.lost(error);
    } finally {
      await rm(copy, { force: true });
    }
  }

  async function apply<T>(operation: (db: DatabaseSync) => T | Promise<T>, preserveDiscarded: boolean) {
    await sync();
    const local = db!;
    const schemaBefore = schemaOf(local);
    const sequencesBefore = sequencesOf(local);
    const session = local.createSession();
    let output: T;
    let changeset: Uint8Array | undefined;
    let schemaAfter: string | undefined;
    let failure: { error: unknown } | undefined;
    try {
      output = await operation(local);
      schemaAfter = schemaOf(local);
      // Rebuilt tables can change their primary keys, which SQLite sessions cannot encode as a changeset.
      // A schema-bearing ledger change already carries a complete snapshot of the live rows instead.
      if (schemaAfter === schemaBefore) changeset = session.changeset();
      await repository.validateRead?.();
    } catch (error) {
      try { changeset = session.changeset(); } catch { changeset = undefined; }
      failure = { error };
    } finally {
      session.close();
    }
    if (failure) {
      const copy = preserveDiscarded ? await snapshot(changeset) : null;
      remember(changeset, schemaOf(local) !== schemaBefore);
      await preserve(copy, "operation-failed");
      throw failure.error;
    }
    if (schemaAfter === undefined) throw new Error("Workspace schema was not captured");
    const schemaChanged = schemaAfter !== schemaBefore;
    const sequencesAfter = sequencesOf(local);
    const touched = new Map<string, { table: string; key: string }>();
    if (!schemaChanged) {
      for (const row of changedRows(changeset!)) {
        const key = keyOf(row.key);
        touched.set(rowIdOf(row.table, key), { table: row.table, key });
      }
    }
    if (touched.size === 0 && !schemaChanged && sequencesAfter === sequencesBefore) {
      return { output: output!, commit: { version: head!.sequence, sha256: head!.sha256, committedAt: head!.committedAt } };
    }
    if (schemaChanged) cache = new Map();
    let committed: { committedAt: string; sha256?: string } | void;
    let change: LedgerChange;
    try {
      const rows = schemaChanged ? allRows(local, cache) : [...touched.values()].map((row) => rowFor(local, cache, row.table, row.key));
      change = buildChange(head, rows, schemaChanged ? schemaAfter : null, sequencesAfter);
      committed = await repository.append(change);
    } catch (error) {
      // Whether rejected or of unknown outcome, the local cache is reconciled with SQL before it is used again.
      const copy = preserveDiscarded ? await snapshot(changeset) : null;
      remember(changeset, schemaChanged);
      await preserve(copy, "commit-failed");
      throw error;
    }
    const committedAt = committed?.committedAt ?? new Date().toISOString();
    const committedSha256 = committed?.sha256 ?? change.sha256;
    head = { sequence: change.sequence, sha256: committedSha256, sequences: change.sequences, committedAt };
    return { output: output!, commit: { version: change.sequence, sha256: committedSha256, committedAt } };
  }

  function commit<T>(operation: (db: DatabaseSync) => T | Promise<T>) {
    if (closed) return Promise.reject(new Error("Workspace is closed"));
    const result = pending.then(() => apply(operation, true)).finally(() => {
      if (options.discardAfterOperation) {
        db?.close();
        db = undefined;
        cache = new Map();
        repair = "full";
      }
    });
    pending = result.then(() => undefined, () => undefined);
    return result;
  }

  try {
    await commit((local) => initialize(local));
  } catch (error) {
    db?.close();
    await repository.close();
    await rm(directory, { recursive: true, force: true });
    throw error;
  }
  return {
    run: (operation) => commit(operation).then((result) => result.output),
    commit,
    ...(repository.confirmOnSecondary
      ? { confirmOnSecondary: (target: CheckpointCommit, timeoutMs: number) => repository.confirmOnSecondary!(target, timeoutMs) }
      : {}),
    async close() {
      closed = true;
      await pending;
      db?.close();
      await repository.close();
      await rm(directory, { recursive: true, force: true });
    },
  };
}

/**
 * An in-process ledger repository with the same append and read contract as the SQL tables. It backs the tests and
 * the local load test; `latencyMs` models the network round trip so concurrent replicas genuinely interleave.
 */
export function createMemoryLedgerRepository(options: { latencyMs?: number } = {}) {
  const changes: (Omit<LedgerChange, "rows"> & { committedAt: string; rowCount: number })[] = [];
  const rows = new Map<string, LedgerRow & { sequence: number }>();
  let delays = 0;
  let delayed = 0;
  // Timers are coarse on some platforms (about 15.6 ms on Windows), so the round trip actually simulated is measured.
  const delay = async () => {
    if (!options.latencyMs) return;
    const start = performance.now();
    await new Promise((resolve) => setTimeout(resolve, options.latencyMs));
    delays++;
    delayed += performance.now() - start;
  };
  let appends = 0;
  let conflicts = 0;
  const repository: LedgerRepository & {
    changes: typeof changes; rows: typeof rows;
    stats(): { appends: number; conflicts: number; measured_round_trip_ms: number | null };
  } = {
    changes, rows,
    stats: () => ({ appends, conflicts, measured_round_trip_ms: delays ? Math.round(10 * delayed / delays) / 10 : null }),
    async read(after, touched = []) {
      await delay();
      const last = changes.at(-1);
      const head = last ? { sequence: last.sequence, sha256: last.sha256, sequences: last.sequences, committedAt: last.committedAt } : null;
      const full = after === 0 || changes.some((change) => change.sequence > after && change.schema !== null);
      const wanted = new Set(touched);
      const selected = [...rows.values()].filter((row) => full ? row.data !== null : row.sequence > after || wanted.has(row.rowId));
      return {
        head, full,
        schema: full ? [...changes].reverse().find((change) => change.schema !== null)?.schema ?? null : null,
        rows: selected.map(({ rowId, table, key, data }) => ({ rowId, table, key, data })),
      };
    },
    async append(change) {
      await delay();
      appends++;
      const last = changes.at(-1);
      if (change.sequence !== (last?.sequence ?? 0) + 1 || change.previousSha256 !== (last?.sha256 ?? LEDGER_GENESIS_SHA256)) {
        conflicts++;
        throw ledgerConflict(change.sequence);
      }
      if (rowsDigest(change.rows) !== change.rowsSha256 || changeDigest(change) !== change.sha256) throw new Error("Ledger change digest mismatch");
      const committedAt = new Date().toISOString();
      const { rows: changed, ...record } = change;
      changes.push({ ...record, committedAt, rowCount: changed.length });
      for (const row of changed) rows.set(row.rowId, { ...row, sequence: change.sequence });
      if (change.schema !== null) {
        const kept = new Set(changed.map((row) => row.rowId));
        for (const row of rows.values()) if (!kept.has(row.rowId) && row.data !== null) rows.set(row.rowId, { ...row, data: null, sequence: change.sequence });
      }
      return { committedAt };
    },
    async close() {},
  };
  return repository;
}
