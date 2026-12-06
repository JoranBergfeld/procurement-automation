import type { DatabaseSync } from "node:sqlite";

export function seedClarificationAccess(db: DatabaseSync): void {
  const insertPerson = db.prepare("INSERT OR IGNORE INTO access_people (identity, organisation, kind) VALUES (?, ?, ?)");
  for (const [subject, kind] of [
    ["officer-case-001", "officer"],
    ["auditor-limit-001", "auditor"],
    ["auditor-limit-002", "auditor"],
  ]) insertPerson.run(subject, "synthetic-authority", kind);
  const insert = db.prepare(`INSERT OR IGNORE INTO access_assignments
    (subject, organisation, case_id, action, status, granted_by) VALUES (?, ?, ?, ?, 'active', ?)`);
  for (const [subject, caseId, action] of [
    ["officer-case-001", "SYN-LIMIT-001", "clarify-case"],
    ["officer-case-001", "SYN-LIMIT-002", "clarify-case"],
    ["auditor-limit-001", "SYN-LIMIT-001", "audit-clarifications"],
    ["auditor-limit-002", "SYN-LIMIT-002", "audit-clarifications"],
  ]) insert.run(subject, "synthetic-authority", caseId, action, "synthetic-seed");
}
