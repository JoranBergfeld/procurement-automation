// Register reporting across case partitions. Shared keeps only the case-free register header, the membership index and
// programme-level records; each member case's records live in its own partition. The dispatch authorizes the complete
// membership in shared first, leaves shared, then reads each partition separately and aggregates in memory only. Before the aggregate is released it re-enters shared
// and fences: membership, routing and authorization must be unchanged, otherwise no case data is returned.
import type { DatabaseSync } from "node:sqlite";
import { casePartitionOf } from "../storage/case-partition-map.ts";
import type { CasePartitionProvider } from "../storage/case-partitions.ts";
import type { WorkspaceStore } from "../storage/workspace.ts";
import {
  calculateSourceRegisterReport, loadRegisterHeader, loadRegisterRecords, type OrderedRecord, type RegisterHeader,
} from "./source-registers.ts";

export type PartitionRefusal =
  | "case-content-in-shared" | "case-partition-not-routable" | "membership-incomplete" | "partition-row-mismatch"
  | "membership-changed";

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

type Snapshot =
  | { status: "not-found" } | { status: "denied" }
  | { status: "authorized"; header: RegisterHeader; members: string[]; routes: string };

// Reads and checks, inside shared, everything the report depends on there. Run once to plan and once as the fence.
function snapshot(root: DatabaseSync, datasetId: string, authorize: MembershipAuthorizer): Snapshot {
  const header = loadRegisterHeader(root, datasetId);
  if (!header) return { status: "not-found" };
  const members = root.prepare("SELECT case_reference FROM reporting_dataset_cases WHERE dataset_id = ? ORDER BY case_reference")
    .all(datasetId).map((row) => String(row.case_reference));
  // Authorize before any refusal can name a case, so an unauthorized caller learns no member or stray reference.
  if (!authorize(root, members)) return { status: "denied" };
  // Any case-keyed record left in shared is either unsplit case content or a member missing from the index. A stray
  // that is not a member was never authorized, so its refusal does not name it.
  const stray = root.prepare(`SELECT case_id FROM reporting_source_records WHERE dataset_id = ? AND case_id IS NOT NULL
    ORDER BY case_id LIMIT 1`).get(datasetId);
  if (stray) {
    const reference = String(stray.case_id);
    throw members.includes(reference)
      ? new PartitionedReportRefused("case-content-in-shared", reference) : new PartitionedReportRefused("membership-incomplete");
  }
  const routes: string[] = [];
  for (const reference of members) {
    const entry = casePartitionOf(root, reference);
    if (!entry?.routable) throw new PartitionedReportRefused("case-partition-not-routable", reference);
    routes.push(`${reference}=${entry.partition_id}`);
  }
  return { status: "authorized", header, members, routes: routes.join("\n") };
}

export async function partitionedSourceRegisterReport(
  shared: WorkspaceStore, partitions: Pick<CasePartitionProvider, "store">, datasetId: string, asOf: string, audit: boolean,
  authorize: MembershipAuthorizer,
): Promise<PartitionedReportResult> {
  const planned = await shared.run((root) => {
    const plan = snapshot(root, datasetId, authorize);
    return plan.status === "authorized" ? { ...plan, programme: loadRegisterRecords(root, datasetId, asOf) } : plan;
  });
  if (planned.status !== "authorized") return planned;
  const records: OrderedRecord[] = [...planned.programme];
  // Each partition is opened only after shared has been left; store() re-reads the map and fails closed itself.
  for (const reference of planned.members) {
    const loaded = await partitions.store(shared, reference).run((db) => loadRegisterRecords(db, datasetId, asOf));
    const foreign = loaded.find((record) => record.caseId !== reference);
    if (foreign) throw new PartitionedReportRefused("partition-row-mismatch", reference);
    records.push(...loaded);
  }
  // Fence: a grant revoked, or membership or routing changed, while partitions were read releases no case data.
  const fence = await shared.run((root) => snapshot(root, datasetId, authorize));
  if (fence.status !== "authorized") return fence;
  if (fence.routes !== planned.routes || JSON.stringify(fence.header) !== JSON.stringify(planned.header)
    || JSON.stringify(fence.members) !== JSON.stringify(planned.members)) throw new PartitionedReportRefused("membership-changed");
  // Migrated rows keep their register ordinal, so the original order survives the split.
  records.sort((a, b) => a.ordinal - b.ordinal || String(a.caseId).localeCompare(String(b.caseId)));
  return { status: "ok", header: planned.header, cases: planned.members,
    evidence: calculateSourceRegisterReport(planned.header, records, asOf, audit) };
}