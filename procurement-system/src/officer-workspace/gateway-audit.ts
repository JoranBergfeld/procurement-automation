import type { DatabaseSync } from "node:sqlite";

type GatewayAuditView = "message-log" | "client-routes";

export function initGatewayAuditAssignments(db: DatabaseSync): void {
  db.exec(`CREATE TABLE IF NOT EXISTS gateway_audit_assignments (
    subject TEXT NOT NULL, caller TEXT NOT NULL, view TEXT NOT NULL,
    status TEXT NOT NULL CHECK (status IN ('active', 'revoked')),
    PRIMARY KEY (subject, caller, view)
  )`);
}

export function hasGatewayAuditAssignment(
  db: DatabaseSync, subject: string | undefined, caller: string, view: GatewayAuditView,
): boolean {
  return !!subject && !!db.prepare(`SELECT 1 FROM gateway_audit_assignments
    WHERE subject = ? AND caller IN (?, '*') AND view = ? AND status = 'active'`).get(subject, caller, view);
}
