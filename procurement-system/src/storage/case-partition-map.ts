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

/** Any case reference in the path or common query keys that the map has moved out of this workspace. */
export function partitionedCaseIn(db: DatabaseSync, url: URL): string | undefined {
  if (!hasMap(db)) return undefined;
  const candidates = [...url.pathname.split("/").map((part) => { try { return decodeURIComponent(part); } catch { return part; } }),
    ...["reference", "case_reference", "case_id", "tender_id", "case"].flatMap((key) => url.searchParams.getAll(key))];
  const mapped = db.prepare("SELECT 1 FROM case_partition_map WHERE case_reference = ?");
  return candidates.find((candidate) => candidate && mapped.get(candidate));
}
