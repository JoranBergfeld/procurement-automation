// Register reporting across case partitions. Shared keeps only the case-free register header, the membership index and
// programme-level records; each member case's records live in its own partition. The dispatch authorizes the complete
// membership in shared first, leaves shared, then reads each partition separately and aggregates in memory only.
import type { DatabaseSync } from "node:sqlite";
import { casePartitionOf } from "../storage/case-partition-map.ts";
import type { CasePartitionProvider } from "../storage/case-partitions.ts";
import type { WorkspaceStore } from "../storage/workspace.ts";
import {
  calculateSourceRegisterReport, loadRegisterHeader, loadRegisterRecords, type OrderedRecord, type RegisterHeader,
} from "./source-registers.ts";

export type PartitionRefusal =
  | "case-content-in-shared" | "case-partition-not-routable" | "membership-incomplete" | "partition-row-mismatch";

/** The dispatch refuses rather than report on partial or misplaced case data. */
export class PartitionedReportRefused extends Error {
  readonly reason: PartitionRefusal;
  readonly caseReference: string | null;
  constructor(reason: PartitionRefusal, caseReference: string | null = null) {
    super(`Partitioned report refused: ${reason}${caseReference ? ` (${caseReference})` : ""}`);
    this.reason = reason;
    this.caseReference = caseReference;
  }
}

export type PartitionedReportResult =
  | { status: "not-found" }
  | { status: "denied" }
  | { status: "ok"; header: RegisterHeader; cases: string[]; evidence: ReturnType<typeof calculateSourceRegisterReport> };

/** Checks, in shared, that the caller may see every member case together. */
export type MembershipAuthorizer = (shared: DatabaseSync, references: string[]) => boolean;

export async function partitionedSourceRegisterReport(
  shared: WorkspaceStore, partitions: Pick<CasePartitionProvider, "store">, datasetId: string, asOf: string, audit: boolean,
  authorize: MembershipAuthorizer,
): Promise<PartitionedReportResult> {
  const planned = await shared.run((root) => {
    const header = loadRegisterHeader(root, datasetId);
    if (!header) return { status: "not-found" as const };
    const members = root.prepare("SELECT case_reference FROM reporting_dataset_cases WHERE dataset_id = ? ORDER BY case_reference")
      .all(datasetId).map((row) => String(row.case_reference));
    // Any case-keyed record left in shared is either unsplit case content or a member missing from the index.
    const stray = root.prepare(`SELECT case_id FROM reporting_source_records WHERE dataset_id = ? AND case_id IS NOT NULL
      ORDER BY case_id LIMIT 1`).get(datasetId);
    if (stray) {
      const reference = String(stray.case_id);
      throw new PartitionedReportRefused(members.includes(reference) ? "case-content-in-shared" : "membership-incomplete", reference);
    }
    for (const reference of members) {
      const entry = casePartitionOf(root, reference);
      if (!entry?.routable) throw new PartitionedReportRefused("case-partition-not-routable", reference);
    }
    if (!authorize(root, members)) return { status: "denied" as const };
    return { status: "planned" as const, header, members, programme: loadRegisterRecords(root, datasetId, asOf) };
  });
  if (planned.status !== "planned") return planned;
  const records: OrderedRecord[] = [...planned.programme];
  // Each partition is opened only after shared has been left; store() re-reads the map and fails closed itself.
  for (const reference of planned.members) {
    const loaded = await partitions.store(shared, reference).run((db) => loadRegisterRecords(db, datasetId, asOf));
    const foreign = loaded.find((record) => record.caseId !== reference);
    if (foreign) throw new PartitionedReportRefused("partition-row-mismatch", reference);
    records.push(...loaded);
  }
  // Migrated rows keep their register ordinal, so the original order survives the split.
  records.sort((a, b) => a.ordinal - b.ordinal || String(a.caseId).localeCompare(String(b.caseId)));
  return { status: "ok", header: planned.header, cases: planned.members,
    evidence: calculateSourceRegisterReport(planned.header, records, asOf, audit) };
}
