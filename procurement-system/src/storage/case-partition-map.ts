import type { DatabaseSync } from "node:sqlite";

/** The `need` of a shared `cases` row whose content lives in its own case partition. */
export const CASE_PARTITION_STUB = "case-ledger-partition";
export const CASE_REFERENCE_PATTERN = /^[A-Z0-9-]{1,80}$/;

export class UnknownCasePartition extends Error {
  constructor() { super("Unknown case partition"); }
}

/** A mapped case whose migration left rows for it in shared tables it could not assign; routing must fail closed. */
export class IncompleteCasePartition extends Error {
  readonly tables: string[];
  constructor(tables: string[]) {
    super(`Case partition incomplete; unassigned shared tables: ${tables.join(", ")}`);
    this.tables = tables;
  }
}

export type CasePartitionEntry = {
  case_reference: string;
  partition_id: string;
  status: "active" | "released";
  /** Authorisation tables that keep this case's rows in shared by design (owners, assignments, memberships). */
  authorization_tables: string[];
  /** Shared tables that still mention this case and were not moved; non-empty means the case is not routable. */
  unassigned_tables: string[];
  /** True only when active and nothing is unassigned. */
  routable: boolean;
  created_by: string;
  created_at: string;
  released_at: string | null;
};

export function isCaseReference(reference: string): boolean {
  return CASE_REFERENCE_PATTERN.test(reference);
}

/** The partition id is derived from the validated case reference, never taken from a request. */
export function casePartitionId(reference: string): string {
  if (!isCaseReference(reference)) throw new Error("Invalid case reference for a case partition");
  return `case_${reference}`;
}

export function initCasePartitionMap(db: DatabaseSync): void {
  db.exec(`CREATE TABLE IF NOT EXISTS case_partition_map (
    case_reference TEXT PRIMARY KEY REFERENCES cases(reference),
    partition_id TEXT NOT NULL UNIQUE,
    status TEXT NOT NULL CHECK (status IN ('active', 'released')),
    authorization_tables TEXT NOT NULL DEFAULT '[]',
    unassigned_tables TEXT NOT NULL DEFAULT '[]',
    created_by TEXT NOT NULL, created_at TEXT NOT NULL, released_at TEXT
  )`);
  // One row means every new case must be created in its own partition; shared then accepts only content-free stubs.
  db.exec(`CREATE TABLE IF NOT EXISTS case_partition_policy (
    id INTEGER PRIMARY KEY CHECK (id = 1), required_by TEXT NOT NULL, required_at TEXT NOT NULL
  )`);
  // Ledger row ids of a released case's deleted shared authorisation rows, kept so a shred retried after a lost key
  // request can find every key again. They are hashes of the row keys and hold no case content.
  db.exec(`CREATE TABLE IF NOT EXISTS case_authorization_shred (
    case_reference TEXT NOT NULL, row_id TEXT NOT NULL, PRIMARY KEY (case_reference, row_id)
  )`);
}

/** Makes case partitions mandatory for this workspace; irreversible by design. True when newly required. */
export function requireCasePartitions(db: DatabaseSync, actor: string): boolean {
  return Number(db.prepare("INSERT OR IGNORE INTO case_partition_policy VALUES (1, ?, ?)").run(actor, new Date().toISOString()).changes) === 1;
}

export function casePartitionsRequired(db: DatabaseSync): boolean {
  return Boolean(db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'case_partition_policy'").get()) &&
    Boolean(db.prepare("SELECT 1 FROM case_partition_policy").get());
}

type MapRow = Omit<CasePartitionEntry, "authorization_tables" | "unassigned_tables" | "routable"> & {
  authorization_tables: string; unassigned_tables: string;
};

function entry(row: MapRow): CasePartitionEntry {
  const unassigned = JSON.parse(row.unassigned_tables) as string[];
  return {
    case_reference: row.case_reference, partition_id: row.partition_id, status: row.status,
    authorization_tables: JSON.parse(row.authorization_tables), unassigned_tables: unassigned,
    routable: row.status === "active" && unassigned.length === 0,
    created_by: row.created_by, created_at: row.created_at, released_at: row.released_at,
  };
}

const hasMap = (db: DatabaseSync) =>
  Boolean(db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'case_partition_map'").get());

/** The authoritative case-to-partition mapping, read from the shared workspace. */
export function casePartitionOf(db: DatabaseSync, reference: string): CasePartitionEntry | undefined {
  if (!hasMap(db)) return undefined;
  const row = db.prepare("SELECT * FROM case_partition_map WHERE case_reference = ?").get(reference) as MapRow | undefined;
  return row && entry({ ...row });
}

export function listCasePartitions(db: DatabaseSync): CasePartitionEntry[] {
  if (!hasMap(db)) return [];
  return (db.prepare("SELECT * FROM case_partition_map ORDER BY case_reference").all() as MapRow[]).map((row) => entry({ ...row }));
}

export function registerCasePartition(
  db: DatabaseSync, reference: string, actor: string,
  tables: { authorization_tables?: string[]; unassigned_tables?: string[] } = {},
): void {
  const now = new Date().toISOString();
  db.prepare(`INSERT INTO cases (reference, need, creator, authorized_at_action, created_at) VALUES (?, ?, ?, 0, ?)
    ON CONFLICT(reference) DO UPDATE SET need = excluded.need`).run(reference, CASE_PARTITION_STUB, actor, now);
  db.prepare(`INSERT INTO case_partition_map
    (case_reference, partition_id, status, authorization_tables, unassigned_tables, created_by, created_at)
    VALUES (?, ?, 'active', ?, ?, ?, ?)`).run(reference, casePartitionId(reference),
    JSON.stringify(tables.authorization_tables ?? []), JSON.stringify(tables.unassigned_tables ?? []), actor, now);
}

/** Unroutes the case at once. The stub stays so shared authorisation rows keep their reference. */
export function releaseCasePartition(db: DatabaseSync, reference: string): boolean {
  return hasMap(db) && Number(db.prepare(`UPDATE case_partition_map SET status = 'released', released_at = ?
    WHERE case_reference = ? AND status = 'active'`).run(new Date().toISOString(), reference).changes) === 1;
}

/** True once any case has been moved out of this workspace, so request bodies need scanning. */
export function mapsAnyCase(db: DatabaseSync): boolean {
  return hasMap(db) && !!db.prepare("SELECT 1 FROM case_partition_map LIMIT 1").get();
}

/** Any case reference in the path or common query keys that the map has moved out of this workspace. */
export function partitionedCaseIn(db: DatabaseSync, url: URL): string | undefined {
  if (!hasMap(db)) return undefined;
  const candidates = [...url.pathname.split("/").map((part) => { try { return decodeURIComponent(part); } catch { return part; } }),
    ...["reference", "case_reference", "case_id", "tender_id", "case"].flatMap((key) => url.searchParams.getAll(key))];
  const mapped = db.prepare("SELECT 1 FROM case_partition_map WHERE case_reference = ?");
  return candidates.find((candidate) => candidate && mapped.get(candidate));
}

/** Returned for a supported body that cannot be decoded, so the guard refuses it rather than scanning raw bytes only. */
export const UNPARSEABLE_BODY = Symbol("unparseable-body");

/**
 * Any mapped case reference appearing as a whole token in a request body: in the raw bytes, and in the decoded keys and
 * values of a JSON or URL-encoded body, so escapes cannot hide one. Handlers name their case under many field names, so
 * every token is checked; a coincidental match only fails closed. A JSON or URL-encoded body that does not decode is
 * reported as unparseable.
 */
export function partitionedCaseInBody(
  db: DatabaseSync, body: Uint8Array, contentType = "",
): string | typeof UNPARSEABLE_BODY | undefined {
  if (!mapsAnyCase(db) || body.length === 0) return undefined;
  const mapped = new Set(db.prepare("SELECT case_reference FROM case_partition_map").all().map((row) => String(row.case_reference)));
  if (mapped.size === 0) return undefined;
  const text = Buffer.from(body).toString("utf8");
  const sources = [text];
  const type = contentType.split(";")[0].trim().toLowerCase();
  if (type === "application/json" || type.endsWith("+json")) {
    let value: unknown;
    try { value = JSON.parse(text); } catch { return UNPARSEABLE_BODY; }
    const strings = (item: unknown): string[] => typeof item === "string" ? [item]
      : Array.isArray(item) ? item.flatMap(strings)
      : item && typeof item === "object" ? Object.entries(item).flatMap(([key, inner]) => [key, ...strings(inner)]) : [];
    sources.push(...strings(value));
  } else if (type === "application/x-www-form-urlencoded") {
    for (const pair of text.split("&")) {
      for (const part of pair.split("=")) {
        try { sources.push(decodeURIComponent(part.replace(/\+/g, " "))); } catch { return UNPARSEABLE_BODY; }
      }
    }
  }
  for (const source of sources) {
    for (const token of source.match(/[A-Za-z0-9-]+/g) ?? []) if (mapped.has(token)) return token;
  }
  return undefined;
}
