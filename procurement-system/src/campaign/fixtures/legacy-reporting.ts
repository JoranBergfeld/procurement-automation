import type { IncomingMessage, ServerResponse } from "node:http";
import type { DatabaseSync } from "node:sqlite";
import { reportingPermission, type ReportingPermission } from "../../officer-workspace/effort.ts";
import { calculateBusinessCase, businessCaseSnapshotAsOf, syntheticBusinessCase } from "./legacy-business-case.ts";
import { contractViewIds, contractViews, type ContractViewId } from "./legacy-contract-views.ts";
import { calculateOutcomes, outcomeSnapshotAsOf, syntheticOutcomes } from "./legacy-outcomes.ts";
import { syntheticKpiEvidence } from "./reporting.ts";

function isContractId(value: string): value is ContractViewId {
  return contractViewIds.some((id) => id === value);
}

function snapshotCases(id: ContractViewId): string[] {
  if (id === "KPI-001" || id === "KPI-002") return syntheticKpiEvidence(id).map((unit) => unit.id);
  if (id === "OUTCOME-001" || id === "OUTCOME-002") {
    const data = syntheticOutcomes();
    return [...new Set([...data.cases, ...data.guardCases].map((item) => item.caseId))];
  }
  const data = syntheticBusinessCase(id);
  return [...data.cases.map((item) => item.id), ...(data.comparator ? [data.comparator.caseId] : [])];
}

function seededKpiDataset(db: DatabaseSync, id: "KPI-001" | "KPI-002"): boolean {
  const seededCase = db.prepare(`SELECT 1 FROM reporting_dataset_cases dc
    JOIN reporting_datasets d ON d.id = dc.dataset_id
    JOIN cases c ON c.reference = dc.case_reference
    WHERE dc.dataset_id = ? AND dc.case_reference = ? AND d.source_kind = 'synthetic'
      AND c.creator = 'synthetic-reporting-seed'`);
  const unavailable = db.prepare(`SELECT 1 FROM reporting_dataset_unavailable_items
    WHERE dataset_id = ? AND item_reference = ?`);
  return syntheticKpiEvidence(id).every((unit) => unit.initiation.length
    ? !!seededCase.get(id, unit.id) : !!unavailable.get(id, unit.id));
}

function send(res: ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" });
  res.end(JSON.stringify(body));
}

/** Historical synthetic snapshots are exposed only to the mock campaign, never as product reporting. */
export function handleLegacyReporting(
  db: DatabaseSync, req: IncomingMessage, res: ServerResponse, url: URL, user: string | undefined,
): boolean {
  const view = /^\/campaign\/reporting\/contract-views\/([A-Z]+-\d+)\/(kpi-view|audit-export)$/.exec(url.pathname);
  const business = /^\/campaign\/reporting\/business-case\/([A-Za-z0-9._-]+)$/.exec(url.pathname);
  const outcome = url.pathname === "/campaign/reporting/outcomes";
  if (!view && !business && !outcome) return false;
  if (db.prepare("SELECT profile FROM workspace_data_profile WHERE id = 1").get()?.profile !== "synthetic") {
    send(res, 404, { status: "not-found" });
    return true;
  }
  if (req.method !== "GET") { send(res, 405, { status: "read-only" }); return true; }
  if (!user) { send(res, 401, { status: "identity-required" }); return true; }
  const id = view?.[1] ?? business?.[1] ?? "OUTCOME-001";
  if (!isContractId(id) || (business && id !== "VALUE-001" && id !== "VALUE-002")) {
    send(res, 404, { status: "not-found" });
    return true;
  }
  const permission: ReportingPermission = id.startsWith("KPI-") ? "reporting-kpis"
    : id.startsWith("OUTCOME-") ? "reporting-outcomes" : "reporting-business-case";
  const audit = view?.[2] === "audit-export";
  const references = snapshotCases(id);
  const allowed = (grant: ReportingPermission) => reportingPermission(db, user, grant, "*") &&
    references.every((reference) => reportingPermission(db, user, grant, reference));
  if (!allowed(permission) || (audit && !allowed("reporting-audit"))) {
    send(res, 403, { status: "no-reporting-assignment" });
    return true;
  }
  if ([...url.searchParams].length) {
    send(res, 400, { status: "invalid-snapshot-request" });
    return true;
  }
  const observedAt = new Date().toISOString();
  if ((id === "KPI-001" || id === "KPI-002") && !seededKpiDataset(db, id)) {
    send(res, 409, { status: "synthetic-dataset-unavailable" });
    return true;
  }
  if (view) {
    const views = contractViews(db, id, observedAt);
    const evidence = view[2] === "kpi-view" ? views["kpi-view"] : views["audit-export"];
    send(res, 200, { scope: "synthetic-local-only", compatibility: "historical-campaign-snapshot", observedAt,
      ...(id.startsWith("OUTCOME-") ? { snapshotAsOf: outcomeSnapshotAsOf } : {}),
      ...(id.startsWith("VALUE-") ? { snapshotAsOf: businessCaseSnapshotAsOf } : {}), evidence });
  } else if (business && (id === "VALUE-001" || id === "VALUE-002")) {
    const { provenance: _provenance, ...report } = calculateBusinessCase(syntheticBusinessCase(id));
    send(res, 200, report);
  } else {
    const { provenance: _provenance, ...report } = calculateOutcomes(syntheticOutcomes());
    send(res, 200, report);
  }
  return true;
}
