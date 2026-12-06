import type { DatabaseSync } from "node:sqlite";

export function initAgentAssignments(db: DatabaseSync): void {
  db.exec(`CREATE TABLE IF NOT EXISTS case_agent_assignments (
    case_reference TEXT PRIMARY KEY REFERENCES cases(reference),
    mode TEXT NOT NULL CHECK (mode IN ('off', 'assisted')),
    method TEXT NOT NULL, reason TEXT NOT NULL,
    assigned_by TEXT NOT NULL, assigned_at TEXT NOT NULL
  )`);
}

export function agentAssignment(db: DatabaseSync, reference: string) {
  return db.prepare(`SELECT mode, method, reason, assigned_by, assigned_at
    FROM case_agent_assignments WHERE case_reference = ?`).get(reference) as {
      mode: "off" | "assisted"; method: string; reason: string; assigned_by: string; assigned_at: string;
    } | undefined;
}

export function agentsOff(db: DatabaseSync, reference: string): boolean {
  return agentAssignment(db, reference)?.mode === "off";
}
