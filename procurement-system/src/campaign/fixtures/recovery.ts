import type { DatabaseSync } from "node:sqlite";

export function seedRecoveryProbe(db: DatabaseSync): void {
  const tender = "SYN-RECOVERY-001";
  const organisation = "org-recovery-probe";
  const now = new Date().toISOString();
  db.prepare("INSERT OR IGNORE INTO recovery_probe_configuration VALUES ('default', ?, ?, ?)")
    .run(tender, organisation, "SYNTHETIC-RECOVERY-MARKER-");
  const assignment = db.prepare("INSERT OR IGNORE INTO recovery_probe_assignments VALUES (?, ?, 'active')");
  assignment.run("recovery-operator-002", "operator");
  assignment.run("recovery-observer-002", "observer");
  assignment.run("recovery-exercise-controller", "controller");
  db.prepare("INSERT OR IGNORE INTO cases VALUES (?, 'Synthetic recovery exercise marker tender', 'recovery-probe-fixture', 1, ?)").run(tender, now);
  db.prepare("INSERT OR IGNORE INTO offer_tenders VALUES (?, '2099-12-31T23:59:59.000Z', 1)").run(tender);
  db.prepare("INSERT OR IGNORE INTO offer_procedure VALUES (?, 0, 1)").run(tender);
  db.prepare("INSERT OR IGNORE INTO offer_supplier_memberships VALUES (?, ?)").run(tender, organisation);
  db.prepare(`INSERT OR IGNORE INTO case_limit_versions VALUES (?, 1, 'recovery-probe-limits-v1', 'published', 'recovery-probe-policy',
    'synthetic-recovery-fixture', '2026-01-01', '{"maximum_total_value_eur":1}', '{}', NULL, 'recovery-probe-fixture', ?)`).run(tender, now);
}
