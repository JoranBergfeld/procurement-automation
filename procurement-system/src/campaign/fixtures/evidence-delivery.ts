import type { DatabaseSync } from "node:sqlite";

export function seedEvidenceDelivery(db: DatabaseSync): void {
  const assign = db.prepare("INSERT OR IGNORE INTO evidence_delivery_assignments VALUES (?, ?, ?, 'active')");
  assign.run("review-evidence-officer", "SYN-REVIEW-001", "assembler");
  assign.run("review-release-approver", "SYN-REVIEW-001", "approver");
  assign.run("review-evidence-auditor", "SYN-REVIEW-001", "auditor");
}
