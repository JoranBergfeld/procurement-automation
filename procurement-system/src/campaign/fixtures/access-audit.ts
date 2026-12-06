import type { DatabaseSync } from "node:sqlite";

export function seedAccessAudit(db: DatabaseSync): void {
  const assign = db.prepare("INSERT OR IGNORE INTO access_audit_assignments VALUES (?, ?, 'active')");
  for (const [auditor, organisation] of [
    ["access-auditor-001", "org-amber-pine"],
    ["access-auditor-001", "org-silver-birch"],
    ["access-auditor-002", "org-cedar"],
    ["access-auditor-002", "org-river"],
  ]) assign.run(auditor, organisation);
}
