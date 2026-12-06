import type { DatabaseSync } from "node:sqlite";

const procedures: Record<string, string> = {
  "SYN-ESC-001": "Synthetic eligibility-review procedure esc001-private-escalation-6c2f91",
  "SYN-ESC-002": "Synthetic mandatory-eligibility procedure esc002-private-guardrail-3b8a47",
};

export function seedEscalations(db: DatabaseSync): void {
  const now = new Date().toISOString();
  for (const [reference, need] of Object.entries(procedures)) {
    db.prepare("INSERT OR IGNORE INTO cases VALUES (?, ?, 'system-escalation-fixture', 1, ?)").run(reference, need, now);
    db.prepare("INSERT OR IGNORE INTO versions VALUES (?, ?, 1, 1, 'synthetic-agent', NULL, ?)").run(`${reference}-REQ-V1`, reference, now);
    db.prepare("INSERT OR IGNORE INTO escalation_case_configuration VALUES (?, ?)").run(reference, `${reference}-ESCALATION`);
  }
  const assign = db.prepare("INSERT OR IGNORE INTO escalation_role_assignments VALUES (?, ?, ?, 'active')");
  for (const [identity, role] of [
    ["officer-case-001", "procurement-officer"], ["reviewer-esc-001", "procurement-reviewer"],
    ["reviewer-esc-002", "procurement-reviewer"], ["senior-reviewer-esc-001", "senior-procurement-reviewer"],
    ["auditor-esc-001", "independent-auditor"], ["auditor-esc-002", "independent-auditor"],
    ["supplier-case-001", "supplier-observer"], ["supplier-case-002", "supplier-observer"],
  ]) assign.run(identity, "*", role);
  assign.run("staff-case-002", "CASE-002-SYNTHETIC", "case-observer");
}
