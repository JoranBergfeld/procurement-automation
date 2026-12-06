import type { DatabaseSync } from "node:sqlite";

export function seedOperations(db: DatabaseSync): void {
  const insert = db.prepare(`INSERT OR IGNORE INTO incident_work
    (id, incident_id, supplier_identity, state, original_deadline, current_deadline) VALUES (?, ?, ?, ?, ?, ?)`);
  const deadline = "2031-04-15T12:00:00Z";
  insert.run("ops001-work-resume", "OPS-001", "ops-supplier-ops001-work-resume", "in_progress", deadline, deadline);
  insert.run("ops001-work-cancel", "OPS-001", "ops-supplier-ops001-work-cancel", "in_progress", deadline, deadline);
  insert.run("ops001-work-unrelated", "OPS-001", "ops-supplier-ops001-work-resume", "in_progress", deadline, deadline);
  insert.run("ops002-paused-work", "OPS-002", "ops-supplier-ops002-paused-work", "paused", deadline, deadline);
  if (!db.prepare("SELECT 1 FROM incident_audit WHERE incident_id = 'OPS-002'").get()) {
    db.prepare(`INSERT INTO incident_audit
      (incident_id, work_id, actor, actor_role, action, result, reason, outcome, authority, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
      .run("OPS-002", "ops002-paused-work", "ops-admin-002", "platform-administrator", "pause", "authorised",
        "Synthetic work paused before the unauthorised-resolution exercise.", null, "authorised", new Date().toISOString());
  }
}

export function seedOperationsAssignments(db: DatabaseSync): void {
  const role = db.prepare("INSERT OR IGNORE INTO incident_role_assignments VALUES (?, ?, ?, 'active')");
  for (const incident of ["OPS-001", "OPS-002"]) {
    for (const identity of ["ops-admin-001", "ops001-pause-administrator"]) role.run(incident, identity, "platform-administrator");
    for (const identity of ["ops-reviewer-001", "ops001-procurement-reviewer"]) role.run(incident, identity, "procurement-reviewer");
    role.run(incident, "ops-gateway-001", "project-gateway");
  }
  for (const number of ["001", "002"]) {
    role.run(`OPS-${number}`, `ops-auditor-${number}`, "audit");
    role.run(`OPS-${number}`, `ops-trace-reader-${number}`, "trace");
    role.run(`OPS-${number}`, `ops-kpi-reader-${number}`, "kpi");
  }
  const supplier = db.prepare("INSERT OR IGNORE INTO incident_supplier_assignments VALUES (?, ?, 'active')");
  for (const work of ["ops001-work-resume", "ops001-work-cancel", "ops002-paused-work"]) {
    supplier.run(work, `ops-supplier-${work}`);
  }
  const target = db.prepare("INSERT OR IGNORE INTO incident_pause_targets VALUES (?, ?, ?)");
  target.run("OPS-001", "ops001-work-resume", 1);
  target.run("OPS-001", "ops001-work-cancel", 2);
}
