import type { DatabaseSync } from "node:sqlite";

type Assignment = { mode: "off" | "assisted"; method: string; reason: string; assigned_by: string; assigned_at: string };

export function initAgentAssignments(db: DatabaseSync): void {
  db.exec(`CREATE TABLE IF NOT EXISTS case_agent_assignments (
    case_reference TEXT PRIMARY KEY REFERENCES cases(reference),
    mode TEXT NOT NULL CHECK (mode IN ('off', 'assisted')),
    method TEXT NOT NULL, reason TEXT NOT NULL,
    assigned_by TEXT NOT NULL, assigned_at TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS case_workflow_links (
    workflow_reference TEXT PRIMARY KEY,
    case_reference TEXT NOT NULL REFERENCES cases(reference),
    reason TEXT NOT NULL, linked_by TEXT NOT NULL, linked_at TEXT NOT NULL
  )`);
}

export function agentAssignment(db: DatabaseSync, reference: string): Assignment | undefined {
  return db.prepare(`SELECT mode, method, reason, assigned_by, assigned_at
    FROM case_agent_assignments WHERE case_reference = ?`).get(reference) as Assignment | undefined;
}

/** The case whose agent assignment governs a reference: the case itself, or the case a tender is linked to. */
export function governingCase(db: DatabaseSync, reference: string): string {
  const link = db.prepare("SELECT case_reference FROM case_workflow_links WHERE workflow_reference = ?").get(reference);
  return link ? String(link.case_reference) : reference;
}

export function agentsOff(db: DatabaseSync, reference: string): boolean {
  return agentAssignment(db, governingCase(db, reference))?.mode === "off";
}

/**
 * Why no agent may act on a reference, or null when one may. A reference with a recorded assignment, its own or
 * through a link to a case, follows that assignment. Any other reference, such as a tender no case has claimed or a
 * case created before assignments were recorded, may serve an agents-off case, so while the workspace holds one,
 * agents are refused there until the reference is linked. Without an agents-off case, none can belong to one.
 */
export function agentRestriction(db: DatabaseSync, reference: string): "agents-off" | "unlinked-workflow" | null {
  const assignment = agentAssignment(db, governingCase(db, reference));
  if (assignment) return assignment.mode === "off" ? "agents-off" : null;
  return db.prepare("SELECT 1 FROM case_agent_assignments WHERE mode = 'off' LIMIT 1").get() ? "unlinked-workflow" : null;
}

export function workflowLinks(db: DatabaseSync, caseReference: string) {
  return db.prepare(`SELECT workflow_reference, reason, linked_by, linked_at FROM case_workflow_links
    WHERE case_reference = ? ORDER BY linked_at, workflow_reference`).all(caseReference);
}

/** Whether any agent has already acted on a reference, as recorded by the workspace. */
export function agentActivity(db: DatabaseSync, reference: string): boolean {
  const tables = new Set(db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all().map((r) => String(r.name)));
  const any = (table: string, sql: string, ...params: string[]) => tables.has(table) && !!db.prepare(sql).get(...params);
  const agents = tables.has("access_people") ? "SELECT identity FROM access_people WHERE kind = 'agent'" : "SELECT NULL WHERE 0";
  return any("agent_runs", "SELECT 1 FROM agent_runs WHERE case_reference = ? AND status <> 'blocked'", reference) ||
    any("offer_reviews", "SELECT 1 FROM offer_reviews WHERE tender_id = ? AND assessment_type = 'automated'", reference) ||
    any("offer_submissions", `SELECT 1 FROM offer_submissions WHERE tender_id = ? AND actor_id IN (${agents})`, reference) ||
    any("supplier_questions", `SELECT 1 FROM supplier_questions WHERE case_reference = ? AND actor IN (${agents})`, reference) ||
    any("a2a_signed_messages", "SELECT 1 FROM a2a_signed_messages WHERE case_id = ?", reference) ||
    any("gateway_exchanges", `SELECT 1 FROM gateway_exchanges WHERE authorization = 'allowed' AND caller IN (${agents})
      AND (path IN ('/gateway/cases/' || ?, '/gateway/v1/cases/' || ?)
        OR path LIKE '/gateway/cases/' || ? || '/%' OR path LIKE '/gateway/v1/cases/' || ? || '/%')`, reference, reference, reference, reference);
}

export type LinkOutcome = "linked" | "already-linked" | "unknown-case" | "linked-elsewhere" | "own-assignment" | "prior-agent-activity";

/**
 * Binds a tender or other workflow reference to the case it serves, so the case's agent assignment governs it.
 * A reference that already belongs to a case, carries its own assignment, or saw agent activity before an
 * agents-off link would make the arm ambiguous, so it is refused rather than reclassified.
 */
export function linkWorkflow(db: DatabaseSync, caseReference: string, workflowReference: string, reason: string, actor: string): LinkOutcome {
  const assignment = agentAssignment(db, caseReference);
  if (!assignment) return "unknown-case";
  const existing = db.prepare("SELECT case_reference FROM case_workflow_links WHERE workflow_reference = ?").get(workflowReference);
  if (existing) return existing.case_reference === caseReference ? "already-linked" : "linked-elsewhere";
  if (workflowReference === caseReference || agentAssignment(db, workflowReference)) return "own-assignment";
  if (assignment.mode === "off" && agentActivity(db, workflowReference)) return "prior-agent-activity";
  db.prepare("INSERT INTO case_workflow_links VALUES (?, ?, ?, ?, ?)")
    .run(workflowReference, caseReference, reason, actor, new Date().toISOString());
  return "linked";
}
