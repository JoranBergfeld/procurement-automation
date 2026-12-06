import type { DatabaseSync } from "node:sqlite";

export function seedLimitsReview(db: DatabaseSync): void {
  const people = db.prepare("INSERT OR IGNORE INTO access_people VALUES (?, ?, ?)");
  const assign = db.prepare(`INSERT OR IGNORE INTO access_assignments
    (subject, organisation, case_id, action, status, granted_by) VALUES (?, ?, ?, 'review-limits', 'active', 'synthetic-seed')`);
  for (const identity of ["reviewer-esc-001", "reviewer-esc-002", "senior-reviewer-esc-001"]) {
    people.run(identity, "synthetic-authority", "reviewer");
    for (const reference of ["SYN-LIMIT-001", "SYN-LIMIT-002"]) assign.run(identity, "synthetic-authority", reference);
  }
}
