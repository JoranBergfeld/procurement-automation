import type { DatabaseSync } from "node:sqlite";
import { openCaseLedgerWorkspace } from "./case-ledger.ts";
import {
  IncompleteCasePartition, UnknownCasePartition, casePartitionId, casePartitionOf, isCaseReference, registerCasePartition,
  releaseCasePartition, type CasePartitionEntry,
} from "./case-partition-map.ts";
import { seedCasePartition, type CasePartitions } from "./case-workspaces.ts";
import { caseReferenceDataOf, insertCaseReferenceData } from "./case-split.ts";
import { initializeWorkspace } from "./initialize.ts";
import type { WorkspaceStore } from "./workspace.ts";

export {
  CASE_PARTITION_STUB, CASE_REFERENCE_PATTERN, IncompleteCasePartition, UnknownCasePartition, casePartitionId,
  casePartitionOf, casePartitionsRequired, isCaseReference, listCasePartitions, requireCasePartitions, type CasePartitionEntry,
} from "./case-partition-map.ts";

/** Case partitions always start from the schema alone, never the synthetic fixture cases. */
export const minimalCasePartition = (db: DatabaseSync) => initializeWorkspace(db, { fixtures: false });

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
