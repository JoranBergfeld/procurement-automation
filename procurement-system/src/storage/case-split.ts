import type { DatabaseSync } from "node:sqlite";
import { CASE_PARTITION_STUB, casePartitionId, registerCasePartition } from "./case-partition-map.ts";

// Authorisation, membership and agent-governance tables stay in the shared workspace by design: sign-in, assignment,
// grant and agent eligibility read them across cases (a workflow linked to a case follows that case's agent
// assignment). Their rows for a split case are reported, not moved, and case authorisation shredding erases them.
export const SHARED_AUTHORIZATION_TABLES = new Set([
  "auth_case_owners", "auth_case_assignments", "access_assignments", "access_case_resources", "access_events",
  "negotiation_case_access", "offer_supplier_memberships", "case_agent_assignments", "case_workflow_links", "workspace_case_permissions",
  "reporting_dataset_cases",
]);

/** Shared-authoritative tables that case partitions refuse to write (`case-authorization-shared-only`). */
export const SHARED_ONLY_IN_PARTITIONS = ["case_agent_assignments", "case_workflow_links", "workspace_case_permissions"];

/** Marks a workspace as a case partition (idempotent), arming the shared-only write guards. */
export function markCasePartition(db: DatabaseSync): void {
  db.prepare("INSERT OR IGNORE INTO case_partition_role VALUES (1, 'case')").run();
}
const NEVER_MOVED = new Set(["case_partition_map", "case_authorization_shred", "synthetic_seed_migrations", "tender_workspaces"]);
/**
 * Case-independent reference data that case rows name by text rather than foreign key. It holds no case content, so
 * every partition gets a snapshot copy; it is never moved out of shared.
 */
export const CASE_REFERENCE_DATA_TABLES = ["system_limit_policies"];
const KEY_COLUMNS = ["case_reference", "case_id", "tender_id"];
/**
 * Tables whose rows belong to a case only under a condition, naming the case in a column that is not a case key.
 * Matching rows move with the case and shared refuses them for a mapped case; other rows stay shared.
 */
export const CASE_SCOPED_ROWS: Record<string, { column: string; when: (row: string) => string }> = {
  agent_pauses: { column: "target", when: (row) => `${row}.scope = 'case'` },
};

export type CaseSplit = {
  case_reference: string;
  /** Row ids per table that belong to the case: keyed rows plus their foreign-key descendants. */
  rows: Record<string, number[]>;
  moved: Record<string, number>;
  /**
   * Row ids per table of case-free foreign-key ancestors of moved rows (for example a reporting dataset and its
   * register definition). The partition gets a snapshot copy; they stay in shared and are never treated as moved.
   */
  copied: Record<string, number[]>;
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

/**
 * Relationships the schema does not declare as foreign keys but that still bind a row to its parent's case. A split
 * follows them like declared keys; any other undeclared reference to a moved row keeps the case unroutable.
 */
export const UNDECLARED_FOREIGN_KEYS: Record<string, ForeignKey[]> = {
  clarification_recipients: [{ parent: "common_clarifications", from: ["clarification_id"], to: ["id"] }],
  evidence_delivery_events: [{ parent: "evidence_delivery_requests", from: ["request_id"], to: ["request_id"] }],
  award_signatures: [{ parent: "award_decisions", from: ["award_id"], to: ["award_id"] }],
};

function relationships(db: DatabaseSync, table: string, present: Set<string>): ForeignKey[] {
  return [...foreignKeys(db, table), ...(UNDECLARED_FOREIGN_KEYS[table] ?? []).filter((fk) => present.has(fk.parent))];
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
  const movable = tableNames(db).filter((table) => table !== "cases" && !SHARED_AUTHORIZATION_TABLES.has(table) &&
    !NEVER_MOVED.has(table) && !CASE_REFERENCE_DATA_TABLES.includes(table));
  for (const table of movable) {
    const keys = columns(db, table).map((column) => column.name).filter((name) => KEY_COLUMNS.includes(name));
    if (!keys.length) continue;
    const found = ids(db.prepare(`SELECT rowid AS id FROM ${quote(table)} WHERE ${keys.map((key) => `${quote(key)} = ?`).join(" OR ")}`)
      .all(...keys.map(() => reference)));
    if (found.length) selected.set(table, new Set(found));
  }
  for (const [table, scoped] of Object.entries(CASE_SCOPED_ROWS)) {
    if (!movable.includes(table)) continue;
    const found = ids(db.prepare(`SELECT rowid AS id FROM ${quote(table)} WHERE ${scoped.when(quote(table))}
      AND ${quote(scoped.column)} = ?`).all(reference));
    if (found.length) selected.set(table, new Set([...(selected.get(table) ?? []), ...found]));
  }
  const present = new Set(tableNames(db));
  for (let changed = true; changed;) {
    changed = false;
    for (const table of movable) {
      for (const fk of relationships(db, table, present)) {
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
  const sorted = (map: Map<string, Set<number>>) => Object.fromEntries([...map].sort(([a], [b]) => a.localeCompare(b))
    .map(([table, set]) => [table, [...set].sort((a, b) => a - b)]));
  const rows = sorted(selected);
  return { case_reference: reference, rows, copied: sorted(copiedAncestors(db, reference, selected, present)),
    moved: Object.fromEntries(Object.entries(rows).map(([table, list]) => [table, list.length])) };
}

/**
 * Parents of moved (or already copied) rows that are not moved themselves. They must hold no case content: an
 * ancestor that is another case, an authorisation row, or keyed to any case stops the split instead of being copied.
 */
function copiedAncestors(db: DatabaseSync, reference: string, selected: Map<string, Set<number>>, present: Set<string>) {
  const copied = new Map<string, Set<number>>();
  const pending: [string, number[]][] = [...selected].map(([table, set]) => [table, [...set]]);
  while (pending.length) {
    const [table, rowIds] = pending.pop()!;
    for (const fk of relationships(db, table, present)) {
      if (CASE_REFERENCE_DATA_TABLES.includes(fk.parent)) continue;
      const parents = ids(db.prepare(`SELECT rowid AS id FROM ${quote(fk.parent)} WHERE (${fk.to.map(quote).join(", ")}) IN
        (SELECT ${fk.from.map(quote).join(", ")} FROM ${quote(table)} WHERE rowid IN (SELECT value FROM json_each(?)))`)
        .all(JSON.stringify(rowIds)));
      const added = parents.filter((id) => !selected.get(fk.parent)?.has(id) && !copied.get(fk.parent)?.has(id));
      if (!added.length) continue;
      if (fk.parent === "cases" || SHARED_AUTHORIZATION_TABLES.has(fk.parent) || NEVER_MOVED.has(fk.parent)) {
        throw new Error(`Case ${reference} references ${fk.parent} rows outside the case; migration stopped`);
      }
      const keys = columns(db, fk.parent).map((column) => column.name).filter((name) => KEY_COLUMNS.includes(name));
      if (keys.length && db.prepare(`SELECT 1 FROM ${quote(fk.parent)} WHERE rowid IN (SELECT value FROM json_each(?))
        AND (${keys.map((key) => `${quote(key)} IS NOT NULL`).join(" OR ")}) LIMIT 1`).get(JSON.stringify(added))) {
        throw new Error(`Case ${reference} references case-keyed ${fk.parent} rows of another case; migration stopped`);
      }
      const set = copied.get(fk.parent) ?? new Set<number>();
      for (const id of added) set.add(id);
      copied.set(fk.parent, set);
      pending.push([fk.parent, added]);
    }
  }
  return copied;
}

function assertForeignKeys(db: DatabaseSync, where: string): void {
  const violations = db.prepare("PRAGMA foreign_key_check").all() as { table: string; parent: string }[];
  if (violations.length) {
    const pairs = [...new Set(violations.map((violation) => `${violation.table}->${violation.parent}`))].join(", ");
    throw new Error(`Case split would break foreign keys in the ${where} workspace (${pairs}); migration stopped`);
  }
}

/**
 * The history triggers a split must bypass: they derive `offer_events` rows from an insert or update, and the split
 * copies that history verbatim, so they must not record the copy again. Every other trigger stays active.
 */
const COPY_HISTORY_TRIGGERS: Record<string, string[]> = {
  offer_action_conflicts: ["offer_events_conflict"],
  offer_submissions: ["offer_events_action_outcome", "offer_events_action_recorded"],
  offer_versions: ["offer_events_current_changed", "offer_events_current_inserted"],
};

/**
 * The append-only delete guards a split must bypass in shared: the split moves these rows rather than erasing them.
 * Every other delete trigger stays active, and one that aborts stops the migration.
 */
const MOVE_DELETE_GUARDS: Record<string, string[]> = {
  case_events: ["case_events_append_only_delete"],
  escalations: ["escalations_never_deleted"],
  evidence_delivery_events: ["evidence_delivery_events_no_delete"],
  review_application_coverage_events: ["review_application_coverage_no_delete"],
  review_application_events: ["review_application_events_no_delete"],
};

function knownTriggers(db: DatabaseSync, table: string, known: Record<string, string[]>): { name: string; sql: string }[] {
  const names = known[table] ?? [];
  return (db.prepare("SELECT name, sql FROM sqlite_master WHERE type = 'trigger' AND tbl_name = ? ORDER BY name")
    .all(table) as { name: string; sql: string }[]).filter((trigger) => names.includes(trigger.name));
}

function historyTriggers(db: DatabaseSync, tables: string[]): { name: string; sql: string }[] {
  return tables.flatMap((table) => knownTriggers(db, table, COPY_HISTORY_TRIGGERS));
}

/** Copies a planned case into `partition` (already minimally initialised) from the attached schema `source`. */
export function copyCaseSplit(partition: DatabaseSync, split: CaseSplit, source = "source"): void {
  partition.exec("PRAGMA foreign_keys = OFF");
  // Copied ancestors first: they are parents of moved rows, including undeclared ones.
  for (const [table, rows] of Object.entries(split.copied ?? {})) {
    const target = new Set(columns(partition, table).map((column) => column.name));
    if (!target.size) throw new Error(`Case partition schema lacks table ${table}; migration stopped`);
    const shared = columns(partition, table, source).map((column) => column.name).filter((name) => target.has(name)).map(quote).join(", ");
    partition.prepare(`INSERT OR IGNORE INTO main.${quote(table)} (${shared}) SELECT ${shared} FROM ${source}.${quote(table)}
      WHERE rowid IN (SELECT value FROM json_each(?))`).run(JSON.stringify(rows));
  }
  // Undeclared parents go first: their guard triggers stay active while foreign keys are off.
  const parents = new Set(Object.values(UNDECLARED_FOREIGN_KEYS).flat().map((fk) => fk.parent));
  const ordered = Object.entries(split.rows).sort(([a], [b]) => Number(parents.has(b)) - Number(parents.has(a)));
  const lifted = historyTriggers(partition, ordered.map(([table]) => table));
  for (const trigger of lifted) partition.exec(`DROP TRIGGER ${quote(trigger.name)}`);
  try {
    for (const [table, rows] of ordered) {
      const target = new Set(columns(partition, table).map((column) => column.name));
      if (!target.size) throw new Error(`Case partition schema lacks table ${table}; migration stopped`);
      const shared = columns(partition, table, source).map((column) => column.name).filter((name) => target.has(name)).map(quote).join(", ");
      partition.prepare(`INSERT INTO main.${quote(table)} (${shared}) SELECT ${shared} FROM ${source}.${quote(table)}
        WHERE rowid IN (SELECT value FROM json_each(?))`).run(JSON.stringify(rows));
    }
  } finally {
    for (const trigger of lifted) partition.exec(trigger.sql);
  }
  copyCaseReferenceData(partition, source);
  copyReferencedNoticeContexts(partition, source);
  assertForeignKeys(partition, "case partition");
  partition.exec("PRAGMA foreign_keys = ON");
}

/**
 * Case rows that name a notice validation context by id. Contexts are shared reference records that may hold buyer
 * contact data, so a partition holds only the contexts its own rows reference, never the whole table.
 */
const NOTICE_CONTEXT_REFERENCES = [
  { table: "notices", column: "context" },
  { table: "requirement_proposal_inputs", column: "validation_context" },
];

function copyReferencedNoticeContexts(partition: DatabaseSync, source: string): void {
  if (!tableNames(partition, source).includes("notice_validation_contexts")) return;
  const present = new Set(tableNames(partition));
  const referenced = NOTICE_CONTEXT_REFERENCES.filter(({ table }) => present.has(table))
    .flatMap(({ table, column }) => (partition.prepare(`SELECT DISTINCT ${quote(column)} AS id FROM main.${quote(table)}`).all() as
      { id: string }[]).map((row) => String(row.id)));
  if (!referenced.length) return;
  insertNoticeContexts(partition, (partition.prepare(`SELECT * FROM ${source}.notice_validation_contexts
    WHERE id IN (SELECT value FROM json_each(?)) ORDER BY id`).all(JSON.stringify([...new Set(referenced)])) as
    Record<string, unknown>[]).map((row) => ({ ...row })));
}

/** The named notice validation contexts, read from shared for copying into a case partition that selects them. */
export function noticeContextRows(db: DatabaseSync, ids: string[]): Record<string, unknown>[] {
  return (db.prepare("SELECT * FROM notice_validation_contexts WHERE id IN (SELECT value FROM json_each(?)) ORDER BY id")
    .all(JSON.stringify(ids)) as Record<string, unknown>[]).map((row) => ({ ...row }));
}

/** Copies context rows into a partition; an existing row with the same id must match (`notice-context-conflict`). */
export function insertNoticeContexts(db: DatabaseSync, rows: Record<string, unknown>[]): void {
  for (const row of rows) {
    const names = Object.keys(row);
    const existing = db.prepare("SELECT * FROM notice_validation_contexts WHERE id = ?").get(row.id as string) as Record<string, unknown> | undefined;
    if (existing) {
      if (names.some((name) => existing[name] !== row[name])) throw new Error(`notice-context-conflict: ${String(row.id)}`);
      continue;
    }
    db.prepare(`INSERT INTO notice_validation_contexts (${names.map(quote).join(", ")}) VALUES (${names.map(() => "?").join(", ")})`)
      .run(...names.map((name) => row[name] as string | number | null));
  }
}

/** The case-independent reference rows a new partition starts with, read from shared. */
export function caseReferenceDataOf(db: DatabaseSync): Record<string, Record<string, unknown>[]> {
  const present = new Set(tableNames(db));
  return Object.fromEntries(CASE_REFERENCE_DATA_TABLES.filter((table) => present.has(table))
    .map((table) => [table, db.prepare(`SELECT * FROM ${quote(table)}`).all().map((row) => ({ ...row }))]));
}

export function insertCaseReferenceData(db: DatabaseSync, data: Record<string, Record<string, unknown>[]>): void {
  for (const [table, rows] of Object.entries(data)) {
    const target = new Set(columns(db, table).map((column) => column.name));
    for (const row of rows) {
      const names = Object.keys(row).filter((name) => target.has(name));
      db.prepare(`INSERT OR IGNORE INTO ${quote(table)} (${names.map(quote).join(", ")}) VALUES (${names.map(() => "?").join(", ")})`)
        .run(...names.map((name) => row[name] as string | number | null));
    }
  }
}

/** Snapshots the case-independent reference tables from the attached schema `source` into `partition`. */
export function copyCaseReferenceData(partition: DatabaseSync, source = "source"): void {
  const present = new Set(tableNames(partition, source));
  for (const table of CASE_REFERENCE_DATA_TABLES) {
    if (!present.has(table)) continue;
    const target = new Set(columns(partition, table).map((column) => column.name));
    const shared = columns(partition, table, source).map((column) => column.name).filter((name) => target.has(name)).map(quote).join(", ");
    partition.exec(`INSERT OR IGNORE INTO main.${quote(table)} (${shared}) SELECT ${shared} FROM ${source}.${quote(table)}`);
  }
}

/** The columns that name a case in a shared authorisation table. */
export function authorizationCaseColumns(db: DatabaseSync, table: string): string[] {
  return columns(db, table).map((column) => column.name).filter((name) => KEY_COLUMNS.includes(name));
}

/**
 * Storage-level guard, inert until the map has rows: once a case is mapped (active or released), shared refuses to
 * insert or update its rows in any case-keyed table, or to give its `cases` stub content again, whoever writes them
 * (handlers, journal recovery, adapters). Shared authorisation tables stay writable. With `case_partition_policy` set,
 * shared also refuses any `cases` row that is not a partition stub. Replay drops and recreates triggers, so restoring
 * the ledger is unaffected. Call after every table is created.
 */
export function installCasePartitionGuards(db: DatabaseSync): void {
  const mapped = (column: string) => `${column} IN (SELECT case_reference FROM case_partition_map)`;
  const stub = `'${CASE_PARTITION_STUB}'`;
  // A case partition never holds agent-governance rows: they are authoritative in shared only (see
  // SHARED_AUTHORIZATION_TABLES), so a partition write would be silently ignored by eligibility checks.
  db.exec(`CREATE TABLE IF NOT EXISTS case_partition_role (
    id INTEGER PRIMARY KEY CHECK (id = 1), role TEXT NOT NULL CHECK (role = 'case')
  )`);
  for (const table of SHARED_ONLY_IN_PARTITIONS) {
    if (!tableNames(db).includes(table)) continue;
    for (const event of ["INSERT", "UPDATE"]) {
      db.exec(`CREATE TRIGGER IF NOT EXISTS ${quote(`case_partition_shared_only_${table}_${event.toLowerCase()}`)}
        BEFORE ${event} ON ${quote(table)} WHEN EXISTS (SELECT 1 FROM case_partition_role)
        BEGIN SELECT RAISE(ABORT, 'case-authorization-shared-only'); END`);
    }
  }
  db.exec(`CREATE TRIGGER IF NOT EXISTS case_partition_guard_cases_insert BEFORE INSERT ON cases
    WHEN NEW.need IS NOT ${stub} AND ${mapped("NEW.reference")}
    BEGIN SELECT RAISE(ABORT, 'case-partition-not-routed'); END;
    CREATE TRIGGER IF NOT EXISTS case_partition_guard_cases_update BEFORE UPDATE ON cases
    WHEN NEW.need IS NOT ${stub} AND (${mapped("OLD.reference")} OR ${mapped("NEW.reference")})
    BEGIN SELECT RAISE(ABORT, 'case-partition-not-routed'); END;
    CREATE TRIGGER IF NOT EXISTS case_partition_guard_cases_required BEFORE INSERT ON cases
    WHEN NEW.need IS NOT ${stub} AND EXISTS (SELECT 1 FROM case_partition_policy)
    BEGIN SELECT RAISE(ABORT, 'case-partition-required'); END;`);
  for (const table of tableNames(db)) {
    for (const fk of UNDECLARED_FOREIGN_KEYS[table] ?? []) {
      if (!tableNames(db).includes(fk.parent)) continue;
      // The parent must exist in this workspace, so shared refuses children of a row that moved to a partition.
      const parent = `NOT EXISTS (SELECT 1 FROM ${quote(fk.parent)} WHERE ${fk.to.map((to, i) => `${quote(to)} = NEW.${quote(fk.from[i])}`).join(" AND ")})`;
      for (const event of ["INSERT", "UPDATE"]) {
        db.exec(`CREATE TRIGGER IF NOT EXISTS ${quote(`undeclared_parent_guard_${table}_${fk.parent}_${event.toLowerCase()}`)}
          BEFORE ${event} ON ${quote(table)} WHEN ${parent}
          BEGIN SELECT RAISE(ABORT, 'undeclared-parent-missing'); END`);
      }
    }
    if (table === "cases" || SHARED_AUTHORIZATION_TABLES.has(table) || NEVER_MOVED.has(table) ||
      CASE_REFERENCE_DATA_TABLES.includes(table) || table === "case_partition_policy") continue;
    const scoped = CASE_SCOPED_ROWS[table];
    if (scoped) {
      const owned = (row: string) => `(${scoped.when(row)} AND ${mapped(`${row}.${quote(scoped.column)}`)})`;
      for (const event of ["INSERT", "UPDATE"]) {
        db.exec(`CREATE TRIGGER IF NOT EXISTS ${quote(`case_partition_guard_${table}_${scoped.column}_${event.toLowerCase()}`)}
          BEFORE ${event} ON ${quote(table)} WHEN ${owned("NEW")}${event === "UPDATE" ? ` OR ${owned("OLD")}` : ""}
          BEGIN SELECT RAISE(ABORT, 'case-partition-not-routed'); END`);
      }
    }
    for (const column of columns(db, table).map((item) => item.name).filter((name) => KEY_COLUMNS.includes(name))) {
      for (const event of ["INSERT", "UPDATE"]) {
        const name = quote(`case_partition_guard_${table}_${column}_${event.toLowerCase()}`);
        db.exec(`CREATE TRIGGER IF NOT EXISTS ${name} BEFORE ${event} ON ${quote(table)}
          WHEN ${mapped(`NEW.${quote(column)}`)}${event === "UPDATE" ? ` OR ${mapped(`OLD.${quote(column)}`)}` : ""}
          BEGIN SELECT RAISE(ABORT, 'case-partition-not-routed'); END`);
      }
    }
  }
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

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Tables whose text column still holds, exactly, the UUID primary key of a moved row (an undeclared reference). */
function tablesReferencing(db: DatabaseSync, keys: Set<string>, tables: string[]): string[] {
  if (!keys.size) return [];
  const values = JSON.stringify([...keys]);
  return tables.filter((table) => columns(db, table).some((column) => db.prepare(`SELECT 1 FROM ${quote(table)}
    WHERE typeof(${quote(column.name)}) = 'text' AND ${quote(column.name)} IN (SELECT value FROM json_each(?)) LIMIT 1`)
    .get(values)));
}

/**
 * Deletes rows already copied to the partition. Only the known append-only delete guards are lifted, for this
 * statement only, and recreated unchanged; any other delete trigger fires (and fails the migration if it aborts).
 */
function deleteMovedRows(shared: DatabaseSync, table: string, rows: number[]): void {
  const triggers = knownTriggers(shared, table, MOVE_DELETE_GUARDS);
  for (const trigger of triggers) shared.exec(`DROP TRIGGER ${quote(trigger.name)}`);
  try {
    shared.prepare(`DELETE FROM ${quote(table)} WHERE rowid IN (SELECT value FROM json_each(?))`).run(JSON.stringify(rows));
  } finally {
    for (const trigger of triggers) shared.exec(trigger.sql);
  }
}

/**
 * Removes a planned case's rows from the shared workspace, leaves a content-free `cases` stub, records the map entry
 * and reports what still mentions the case. Unassigned mentions keep the case unroutable rather than being dropped.
 */
export function removeCaseSplit(shared: DatabaseSync, split: CaseSplit, actor: string) {
  const reference = split.case_reference;
  shared.exec("PRAGMA foreign_keys = OFF");
  const movedKeys = new Set<string>();
  for (const [table, rows] of Object.entries(split.rows)) {
    if (table === "cases") continue;
    const keys = columns(shared, table).filter((column) => column.pk > 0);
    if (keys.length === 1) {
      for (const row of shared.prepare(`SELECT ${quote(keys[0].name)} AS value FROM ${quote(table)}
        WHERE typeof(${quote(keys[0].name)}) = 'text' AND rowid IN (SELECT value FROM json_each(?))`).all(JSON.stringify(rows)) as
        { value: string }[]) if (UUID.test(row.value)) movedKeys.add(row.value);
    }
    deleteMovedRows(shared, table, rows);
  }
  const all = tableNames(shared);
  const authorization_tables = tablesMentioning(shared, reference, all.filter((table) => SHARED_AUTHORIZATION_TABLES.has(table)));
  const remaining = all.filter((table) => !SHARED_AUTHORIZATION_TABLES.has(table) && !NEVER_MOVED.has(table) &&
    !CASE_REFERENCE_DATA_TABLES.includes(table));
  const mentions = new Set(tablesMentioning(shared, reference, remaining));
  for (const table of tablesReferencing(shared, movedKeys, remaining.filter((name) => name !== "cases"))) mentions.add(table);
  const unassigned_tables = remaining.filter((table) => mentions.has(table));
  registerCasePartition(shared, reference, actor, { authorization_tables, unassigned_tables });
  assertForeignKeys(shared, "shared");
  shared.exec("PRAGMA foreign_keys = ON");
  return { authorization_tables, unassigned_tables };
}
