import type { DatabaseSync } from "node:sqlite";
import { openCaseLedgerWorkspace } from "./case-ledger.ts";
import {
  IncompleteCasePartition, UnknownCasePartition, casePartitionId, casePartitionOf, isCaseReference, registerCasePartition,
  releaseCasePartition, type CasePartitionEntry,
} from "./case-partition-map.ts";
import { SHARED_CASE_PARTITION, inspectPartition, seedCasePartition, type CasePartitions } from "./case-workspaces.ts";
import {
  SHARED_AUTHORIZATION_TABLES, SHARED_ONLY_IN_PARTITIONS, authorizationCaseColumns, caseReferenceDataOf, insertCaseReferenceData, markCasePartition,
} from "./case-split.ts";
import { ledgerRowIdsWhere } from "./ledger-store.ts";
import { initializeWorkspace } from "./initialize.ts";
import type { WorkspaceStore } from "./workspace.ts";

export {
  CASE_PARTITION_STUB, CASE_REFERENCE_PATTERN, IncompleteCasePartition, UnknownCasePartition, casePartitionId,
  casePartitionOf, casePartitionsRequired, isCaseReference, listCasePartitions, requireCasePartitions, type CasePartitionEntry,
} from "./case-partition-map.ts";

/** Case partitions always start from the schema alone, never the synthetic fixture cases, and are marked as such. */
export const minimalCasePartition = (db: DatabaseSync) => {
  initializeWorkspace(db, { fixtures: false });
  markCasePartition(db);
};

export type CasePartitionCreation = "created" | "exists" | "unsplit-case" | "invalid";

/**
 * Case content written into a new partition before its map entry is published. `content` must be idempotent: it runs
 * in the partition's first commit and again on a retry whose earlier attempt left `verify` false.
 */
export type CasePartitionContent = { content: (db: DatabaseSync) => void; verify: (db: DatabaseSync) => boolean };

export interface CasePartitionProvider {
  /** The authoritative mapping for a case, read from the shared workspace on every call. */
  partitionOf(shared: WorkspaceStore, reference: string): Promise<CasePartitionEntry | undefined>;
  /**
   * Gives a new case its own minimal partition and a content-free shared stub, so shared authorisation rows can
   * reference it. An existing unsplit case is refused: it must be migrated, never handed an empty partition.
   */
  create(root: DatabaseSync, reference: string, actor: string, content?: CasePartitionContent): Promise<CasePartitionCreation>;
  /**
   * The case's partition store. Every operation re-reads the map first and throws UnknownCasePartition when the case
   * is unmapped or released, or IncompleteCasePartition when shared tables still hold rows the migration did not
   * assign. Authorisation still lives in shared and must be checked by the caller before each operation.
   */
  store(shared: WorkspaceStore, reference: string): WorkspaceStore;
  release(root: DatabaseSync, reference: string): boolean;
}

export function casePartitionedCases(
  partitions: CasePartitions, initialize: (db: DatabaseSync) => void = minimalCasePartition,
): CasePartitionProvider {
  return {
    partitionOf: (shared, reference) => shared.run((root) => casePartitionOf(root, reference)),
    async create(root, reference, actor, content) {
      if (!isCaseReference(reference)) return "invalid";
      if (casePartitionOf(root, reference)) return "exists";
      if (root.prepare("SELECT 1 FROM cases WHERE reference = ?").get(reference)) return "unsplit-case";
      const id = casePartitionId(reference);
      const reference_data = caseReferenceDataOf(root);
      // A partition that exists without a map entry was seeded by an attempt whose shared map commit was lost; the
      // map row (or the absence of a shared case row, checked above) is the only authority, so registration resumes.
      await seedCasePartition(partitions.repository(id), (db) => {
        initialize(db);
        insertCaseReferenceData(db, reference_data);
        content?.content(db);
      }, `case-partition:${reference}`);
      if (content) {
        const { content: write, verify } = content;
        // The partition is unmapped, so nothing else writes to it; publishing waits until its content verifies.
        const store = await openCaseLedgerWorkspace(partitions.repository(id), initialize);
        try {
          await store.commit!((db) => {
            if (!verify(db)) write(db);
            if (!verify(db)) throw new Error("case-partition-content-unverified");
          });
        } finally { await store.close(); }
      }
      registerCasePartition(root, reference, actor);
      return "created";
    },
    store(shared, reference) {
      const routed = async <T>(work: (store: WorkspaceStore) => Promise<T>) => {
        const entry = await shared.run((root) => casePartitionOf(root, reference));
        if (!entry || entry.status !== "active") throw new UnknownCasePartition();
        if (entry.unassigned_tables.length) throw new IncompleteCasePartition(entry.unassigned_tables);
        const store = await openCaseLedgerWorkspace(partitions.repository(entry.partition_id), initialize);
        try { return await work(store); } finally { await store.close(); }
      };
      return {
        run: (operation) => routed((store) => store.run(operation)),
        commit: (operation) => routed((store) => store.commit!(operation)),
        async close() {},
      } satisfies WorkspaceStore;
    },
    release: releaseCasePartition,
  };
}

export type CaseAuthorizationAdoption = { case_reference: string; adopted: Record<string, number> };

/**
 * Copies a mapped case's agent assignment, workflow links and per-case permission grants from its partition into shared, where they are
 * authoritative. A case split before these tables were shared-only kept them only in its partition, so agent runs for
 * it stay refused until this runs. Safe to repeat. A shared row that differs from the partition row fails with
 * `case-authorization-conflict` and adopts nothing. The partition copies remain and are never read.
 */
export async function adoptCaseAuthorization(
  shared: WorkspaceStore, partitions: CasePartitions, reference: string,
): Promise<CaseAuthorizationAdoption> {
  const entry = await shared.run((root) => casePartitionOf(root, reference));
  if (!entry || entry.status !== "active") throw new UnknownCasePartition();
  const keys: Record<string, string[]> = {
    case_agent_assignments: ["case_reference"], case_workflow_links: ["workflow_reference"],
    workspace_case_permissions: ["identity", "case_reference", "permission"],
  };
  const found = await inspectPartition(partitions, entry.partition_id, (db) => Object.fromEntries(
    SHARED_ONLY_IN_PARTITIONS.map((table) => [table,
      db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(table)
        ? (db.prepare(`SELECT * FROM "${table}" WHERE "case_reference" = ?`).all(reference) as
          Record<string, unknown>[]).map((row) => ({ ...row }))
        : []])) as Record<string, Record<string, unknown>[]>);
  const adopted = await shared.commit!((root) => {
    const counts: Record<string, number> = {};
    for (const [table, rows] of Object.entries(found)) {
      counts[table] = 0;
      const key = keys[table];
      for (const row of rows) {
        const names = Object.keys(row);
        const existing = root.prepare(`SELECT * FROM "${table}" WHERE ${key.map((name) => `"${name}" = ?`).join(" AND ")}`)
          .get(...key.map((name) => row[name] as string)) as Record<string, unknown> | undefined;
        if (existing) {
          if (names.some((name) => existing[name] !== row[name])) {
            throw new Error(`case-authorization-conflict: ${table} ${key.map((name) => String(row[name])).join("/")} differs between shared and ${entry.partition_id}`);
          }
          continue;
        }
        root.prepare(`INSERT INTO "${table}" (${names.map((name) => `"${name}"`).join(", ")}) VALUES (${names.map(() => "?").join(", ")})`)
          .run(...(names.map((name) => row[name]) as (string | number | null)[]));
        counts[table]++;
      }
    }
    return counts;
  });
  return { case_reference: reference, adopted: adopted.output };
}

export type CaseAuthorizationShred = {
  case_reference: string; tables: string[]; rows_deleted: number; keys_requested: number; journal_keys_erased: number | null;
};
/** The part of the inference call journal a shred needs (see call-journal.ts); null only where no journal exists. */
export type CaseJournalErasure = { eraseCase(caseReference: string): Promise<number> };

/**
 * Crypto-shreds a released case's rows in the shared authorisation tables: one shared commit deletes them and records
 * their ledger row ids, then the case's inference call journal keys are erased, and then every key that encrypted any
 * version of those rows (including history and the deletion itself) is requested for deletion by the retention job.
 * Safe to retry; the recorded row ids find keys a lost request left behind, and a failed journal erasure fails the shred.
 * The content-free `cases` stub and the map entry remain, so the reference itself stays in shared.
 */
export async function shredCaseAuthorization(
  shared: WorkspaceStore, partitions: CasePartitions, reference: string, journal: CaseJournalErasure | null,
): Promise<CaseAuthorizationShred> {
  if (!partitions.shred) throw new Error("This case ledger backend cannot shred keys");
  const deleted = await shared.run((root) => {
    const entry = casePartitionOf(root, reference);
    if (!entry || entry.status !== "released") throw new Error("Only a released case partition's authorisation can be shredded");
    const tables: string[] = [];
    let rows = 0;
    const record = root.prepare("INSERT OR IGNORE INTO case_authorization_shred VALUES (?, ?)");
    for (const table of SHARED_AUTHORIZATION_TABLES) {
      if (!root.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(table)) continue;
      for (const column of authorizationCaseColumns(root, table)) {
        const where = `"${column}" = ?`;
        const ids = ledgerRowIdsWhere(root, table, where, reference);
        if (!ids.length) continue;
        for (const id of ids) record.run(reference, id);
        rows += Number(root.prepare(`DELETE FROM "${table}" WHERE ${where}`).run(reference).changes);
        if (!tables.includes(table)) tables.push(table);
      }
    }
    root.prepare("UPDATE case_partition_map SET authorization_tables = '[]' WHERE case_reference = ?").run(reference);
    const rowIds = (root.prepare("SELECT row_id FROM case_authorization_shred WHERE case_reference = ? ORDER BY row_id")
      .all(reference) as { row_id: string }[]).map((row) => row.row_id);
    return { tables, rows, rowIds };
  });
  const journalKeys = journal ? await journal.eraseCase(reference) : null;
  const keys = await partitions.shred(SHARED_CASE_PARTITION, deleted.rowIds);
  return {
    case_reference: reference, tables: deleted.tables, rows_deleted: deleted.rows, keys_requested: keys,
    journal_keys_erased: journalKeys,
  };
}
