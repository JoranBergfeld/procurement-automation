import type { DatabaseSync } from "node:sqlite";
import { activeAssignment, supplierIdentity } from "./access.ts";
import { assignedEntraCaseRole } from "../identity/accounts.ts";
import type { PartitionedEscalationAccess } from "./escalation.ts";

export type ReviewTender = {
  id: string;
  officer: string;
  criteriaVersion: string;
  criteriaText: string;
  rubricVersion: string;
  rubricText: string;
};

type ReviewPermission = "manage-reviews" | "view-reviews" | "audit-reviews" | "manage-award" | "audit-award";

export function initReviewTenders(db: DatabaseSync): void {
  db.exec(`CREATE TABLE IF NOT EXISTS review_tender_configuration (
    tender_id TEXT PRIMARY KEY, officer TEXT NOT NULL, group_id TEXT, group_position INTEGER NOT NULL,
    criteria_version TEXT NOT NULL, criteria_text TEXT NOT NULL, rubric_version TEXT NOT NULL, rubric_text TEXT NOT NULL
  )`);
}

const selection = `SELECT c.tender_id AS id, c.officer, c.criteria_version AS criteriaVersion,
  c.criteria_text AS criteriaText, c.rubric_version AS rubricVersion, c.rubric_text AS rubricText
  FROM review_tender_configuration c`;

export function hasReviewProcedure(db: DatabaseSync, id: string): boolean {
  return !!db.prepare("SELECT 1 FROM review_procedures WHERE tender_id = ?").get(id);
}

export function reviewTenderGroup(db: DatabaseSync, group: string): ReviewTender[] {
  return db.prepare(`${selection} WHERE c.group_id = ? ORDER BY c.group_position, c.tender_id`).all(group) as ReviewTender[];
}

export function reviewPermission(
  db: DatabaseSync, user: string, tender: ReviewTender, action: ReviewPermission, access?: PartitionedEscalationAccess,
): boolean {
  if (access) {
    if (access.principal !== user || access.caseReference !== tender.id) return false;
    if (action === "audit-reviews" || action === "audit-award") return access.role === "Procurement.Auditor";
    if (action === "view-reviews") return ["Procurement.Officer", "Procurement.Staff", "Procurement.Reviewer"].includes(access.role);
    return access.role === "Procurement.Officer";
  }
  const officer = assignedEntraCaseRole(db, user, tender.id, "Procurement.Officer");
  if (officer !== undefined) {
    if (action === "audit-reviews" || action === "audit-award") {
      return assignedEntraCaseRole(db, user, tender.id, "Procurement.Auditor") === true;
    }
    if (action === "view-reviews") {
      return officer || assignedEntraCaseRole(db, user, tender.id, "Procurement.Staff") === true ||
        assignedEntraCaseRole(db, user, tender.id, "Procurement.Reviewer") === true;
    }
    return officer;
  }
  const kind = supplierIdentity(db, user)?.kind;
  const isAuditor = action === "audit-reviews" || action === "audit-award";
  const isManager = action === "manage-reviews" || action === "manage-award";
  const eligible = isAuditor ? kind === "auditor" || kind === "contracting-authority-staff"
    : kind === "officer" || kind === "contracting-authority-staff";
  return eligible && (!isManager || user === tender.officer) && activeAssignment(db, user, tender.id, action);
}

export function tenderRoute(
  db: DatabaseSync, pathname: string, slice: "reviews" | "award", auditName: string,
): { tender: ReviewTender; prefix: string; audit: boolean } | undefined {
  const officer = new RegExp(`^/officer/cases/([A-Za-z0-9-]+)/${slice}(?:/.*)?$`).exec(pathname);
  const audit = new RegExp(`^/audit/${auditName}/([A-Za-z0-9-]+)$`).exec(pathname);
  const id = (officer ?? audit)?.[1];
  if (!id) return undefined;
  const tender = db.prepare(`${selection} WHERE c.tender_id = ?`).get(id) as ReviewTender | undefined;
  return tender ? { tender, prefix: `/officer/cases/${tender.id}/${slice}`, audit: !!audit } : undefined;
}
