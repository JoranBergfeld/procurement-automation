import type { DatabaseSync } from "node:sqlite";
import { casePartitionId, registerCasePartition } from "./case-partition-map.ts";

// Authorisation and membership tables stay in the shared workspace by design: sign-in, assignment and grant
// eligibility read them across cases. Their rows for a split case are reported, not moved.
export const SHARED_AUTHORIZATION_TABLES = new Set([
  "auth_case_owners", "auth_case_assignments", "access_assignments", "access_case_resources", "access_events",
  "negotiation_case_access", "offer_supplier_memberships",
]);
const NEVER_MOVED = new Set(["case_partition_map", "synthetic_seed_migrations", "tender_workspaces"]);
const KEY_COLUMNS = ["case_reference", "case_id", "tender_id"];

export type CaseSplit = {
  case_reference: string;
  /** Row ids per table that belong to the case: keyed rows plus their foreign-key descendants. */
  rows: Record<string, number[]>;
  moved: Record<string, number>;
};

const quote = (name: string) => `"${name.replaceAll('"', '""')}"`;

function tableNames(db: DatabaseSync, schema = "main"): string[] {
  return (db.prepare(`SELECT name FROM ${schema}.sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name`)
    .all() as { name: string }[]).map((row) => row.name);
}

function columns(db: DatabaseSync, table: string, schema = "main"): { name: string; pk: number }[] {
  return (db.prepare(`PRAGMA ${schema}.table_info(${quote(table)})`).all() as { name: string; pk: number }[])
    .map((column) => ({ name: column.name, pk: column.pk }));
}

type ForeignKey = { parent: string; from: string[]; to: string[] };

function foreignKeys(db: DatabaseSync, table: string): ForeignKey[] {
  const grouped = new Map<number, ForeignKey>();
  for (const key of db.prepare(`PRAGMA foreign_key_list(${quote(table)})`).all() as
    { id: number; table: string; from: string; to: string | null }[]) {
    const fk = grouped.get(key.id) ?? { parent: key.table, from: [], to: [] };
    fk.from.push(key.from);
    if (key.to) fk.to.push(key.to);
    grouped.set(key.id, fk);
  }
  for (const fk of grouped.values()) {
    if (fk.to.length === 0) fk.to = columns(db, fk.parent).filter((column) => column.pk > 0).map((column) => column.name);
  }
  return [...grouped.values()];
}

const ids = (rows: unknown[]) => (rows as { id: number }[]).map((row) => Number(row.id));

/**
 * Finds every row belonging to one case: its `cases` row, rows keyed by the reference in a case, tender or case-id
 * column, and, transitively, rows whose foreign key points at a selected row. Authorisation tables are excluded.
 */
export function planCaseSplit(db: DatabaseSync, reference: string): CaseSplit {
  casePartitionId(reference);
  const selected = new Map<string, Set<number>>();
  const root = ids(db.prepare("SELECT rowid AS id FROM cases WHERE reference = ?").all(reference));
  if (root.length !== 1) throw new Error(`Case ${reference} is not in the source workspace`);
  selected.set("cases", new Set(root));
  const movable = tableNames(db).filter((table) => table !== "cases" && !SHARED_AUTHORIZATION_TABLES.has(table) && !NEVER_MOVED.has(table));
  for (const table of movable) {
    const keys = columns(db, table).map((column) => column.name).filter((name) => KEY_COLUMNS.includes(name));
    if (!keys.length) continue;
    const found = ids(db.prepare(`SELECT rowid AS id FROM ${quote(table)} WHERE ${keys.map((key) => `${quote(key)} = ?`).join(" OR ")}`)
      .all(...keys.map(() => reference)));
    if (found.length) selected.set(table, new Set(found));
  }
  for (let changed = true; changed;) {
    changed = false;
    for (const table of movable) {
      for (const fk of foreignKeys(db, table)) {
        const parentRows = selected.get(fk.parent);
        if (!parentRows?.size) continue;
        const found = ids(db.prepare(`SELECT rowid AS id FROM ${quote(table)} WHERE (${fk.from.map(quote).join(", ")}) IN
          (SELECT ${fk.to.map(quote).join(", ")} FROM ${quote(fk.parent)} WHERE rowid IN (SELECT value FROM json_each(?)))`)
          .all(JSON.stringify([...parentRows])));
        const current = selected.get(table) ?? new Set<number>();
        for (const id of found) if (!current.has(id)) { current.add(id); changed = true; }
        if (current.size) selected.set(table, current);
      }
    }
  }
  const rows = Object.fromEntries([...selected].sort(([a], [b]) => a.localeCompare(b)).map(([table, set]) => [table, [...set].sort((a, b) => a - b)]));
  return { case_reference: reference, rows, moved: Object.fromEntries(Object.entries(rows).map(([table, list]) => [table, list.length])) };
}

function assertForeignKeys(db: DatabaseSync, where: string): void {
  const violations = db.prepare("PRAGMA foreign_key_check").all() as { table: string; parent: string }[];
  if (violations.length) {
    const pairs = [...new Set(violations.map((violation) => `${violation.table}->${violation.parent}`))].join(", ");
    throw new Error(`Case split would break foreign keys in the ${where} workspace (${pairs}); migration stopped`);
  }
}

/** Copies a planned case into `partition` (already minimally initialised) from the attached schema `source`. */
export function copyCaseSplit(partition: DatabaseSync, split: CaseSplit, source = "source"): void {
  partition.exec("PRAGMA foreign_keys = OFF");
  for (const [table, rows] of Object.entries(split.rows)) {
    const target = new Set(columns(partition, table).map((column) => column.name));
    if (!target.size) throw new Error(`Case partition schema lacks table ${table}; migration stopped`);
    const shared = columns(partition, table, source).map((column) => column.name).filter((name) => target.has(name)).map(quote).join(", ");
    partition.prepare(`INSERT INTO main.${quote(table)} (${shared}) SELECT ${shared} FROM ${source}.${quote(table)}
      WHERE rowid IN (SELECT value FROM json_each(?))`).run(JSON.stringify(rows));
  }
  assertForeignKeys(partition, "case partition");
  partition.exec("PRAGMA foreign_keys = ON");
}

/** Tables (outside the moved rows) whose text still mentions the reference. */
function tablesMentioning(db: DatabaseSync, reference: string, tables: string[]): string[] {
  return tables.filter((table) => {
    const text = columns(db, table).map((column) => column.name);
    const stub = table === "cases" ? " AND reference <> ?" : "";
    return text.some((column) => db.prepare(`SELECT 1 FROM ${quote(table)}
      WHERE typeof(${quote(column)}) = 'text' AND instr(${quote(column)}, ?) > 0${stub} LIMIT 1`)
      .get(...(stub ? [reference, reference] : [reference])));
  });
}

/**
 * Removes a planned case's rows from the shared workspace, leaves a content-free `cases` stub, records the map entry
 * and reports what still mentions the case. Unassigned mentions keep the case unroutable rather than being dropped.
 */
export function removeCaseSplit(shared: DatabaseSync, split: CaseSplit, actor: string) {
  const reference = split.case_reference;
  shared.exec("PRAGMA foreign_keys = OFF");
  for (const [table, rows] of Object.entries(split.rows)) {
    if (table === "cases") continue;
    shared.prepare(`DELETE FROM ${quote(table)} WHERE rowid IN (SELECT value FROM json_each(?))`).run(JSON.stringify(rows));
  }
  const all = tableNames(shared);
  const authorization_tables = tablesMentioning(shared, reference, all.filter((table) => SHARED_AUTHORIZATION_TABLES.has(table)));
  const unassigned_tables = tablesMentioning(shared, reference,
    all.filter((table) => !SHARED_AUTHORIZATION_TABLES.has(table) && !NEVER_MOVED.has(table)));
  registerCasePartition(shared, reference, actor, { authorization_tables, unassigned_tables });
  assertForeignKeys(shared, "shared");
  shared.exec("PRAGMA foreign_keys = ON");
  return { authorization_tables, unassigned_tables };
}
