import { BASE_STYLE } from "./style.ts";
import type { IncomingMessage, ServerResponse } from "node:http";
import { randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { assignedEntraCaseRole, type Session } from "../identity/accounts.ts";
import { workspacePrincipal } from "./principals.ts";

type Row = Record<string, any>;
export type PartitionedEscalationAccess = {
  caseReference: string; principal: string; role: Session["role"];
};
export type EscalationQueueEntry = {
  id: string; caseReference: string; status: string; reason: string; responsibleRole: string;
  blockingScope: string[]; raisedAt: string; caseLink: boolean;
};

const blockingScope = ["eligibility-review", "dependent-evaluation"];
const steps = [
  ["eligibility-review", "Ready"],
  ["dependent-evaluation", "Ready"],
  ["administrative-check", "Ready"],
];
const ESCALATION_ID = "[A-Z0-9-]+-(?:ESC-[0-9]+|ESCALATION)";

export function initEscalations(db: DatabaseSync): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS workflow_steps (
      case_reference TEXT NOT NULL REFERENCES cases(reference),
      step_id TEXT NOT NULL, status TEXT NOT NULL,
      PRIMARY KEY (case_reference, step_id)
    );
    CREATE TABLE IF NOT EXISTS escalation_case_configuration (
      case_reference TEXT PRIMARY KEY REFERENCES cases(reference),
      first_escalation_reference TEXT NOT NULL UNIQUE
    );
    CREATE TABLE IF NOT EXISTS escalation_role_assignments (
      identity TEXT NOT NULL, case_reference TEXT NOT NULL, role TEXT NOT NULL,
      status TEXT NOT NULL CHECK (status IN ('active', 'revoked')),
      PRIMARY KEY (identity, case_reference)
    );
    CREATE TABLE IF NOT EXISTS escalations (
      id TEXT PRIMARY KEY, case_reference TEXT NOT NULL REFERENCES cases(reference),
      related_escalation_id TEXT,
      reason TEXT NOT NULL, kind TEXT NOT NULL, mandatory_guardrail INTEGER NOT NULL,
      policy_version TEXT NOT NULL, responsible_role TEXT NOT NULL, status TEXT NOT NULL,
      blocking_scope TEXT NOT NULL, raised_by TEXT NOT NULL, raised_role TEXT NOT NULL,
      raised_at TEXT NOT NULL, decision_record TEXT
    );
    CREATE TABLE IF NOT EXISTS case_events (
      id INTEGER PRIMARY KEY AUTOINCREMENT, event_id TEXT NOT NULL UNIQUE,
      case_reference TEXT NOT NULL REFERENCES cases(reference),
      escalation_id TEXT REFERENCES escalations(id),
      event_type TEXT NOT NULL, event_type_version TEXT NOT NULL,
      actor_id TEXT NOT NULL, actor_role TEXT NOT NULL, source TEXT NOT NULL,
      occurrence_time TEXT NOT NULL, recording_time TEXT NOT NULL,
      payload TEXT NOT NULL
    );
  `);
  // An escalation is an append-only record: its history is never changed or deleted, its raising record is fixed, it
  // is never deleted, and nothing about it changes once a decision is recorded. Only the workflow's own transitions
  // (status and responsible role before a decision, then the decision itself) are possible.
  db.exec(`
    CREATE TRIGGER IF NOT EXISTS case_events_append_only_update BEFORE UPDATE ON case_events
      BEGIN SELECT RAISE(ABORT, 'case events are append-only'); END;
    CREATE TRIGGER IF NOT EXISTS case_events_append_only_delete BEFORE DELETE ON case_events
      BEGIN SELECT RAISE(ABORT, 'case events are append-only'); END;
    CREATE TRIGGER IF NOT EXISTS escalations_never_deleted BEFORE DELETE ON escalations
      BEGIN SELECT RAISE(ABORT, 'escalations are never deleted'); END;
    CREATE TRIGGER IF NOT EXISTS escalations_raising_record_fixed
      BEFORE UPDATE OF id, case_reference, related_escalation_id, reason, kind, mandatory_guardrail, policy_version,
        blocking_scope, raised_by, raised_role, raised_at ON escalations
      BEGIN SELECT RAISE(ABORT, 'the raising record of an escalation is fixed'); END;
    CREATE TRIGGER IF NOT EXISTS escalations_recorded_decision_final BEFORE UPDATE ON escalations
      WHEN OLD.decision_record IS NOT NULL
      BEGIN SELECT RAISE(ABORT, 'a recorded escalation decision is final'); END;
  `);
  const escalationColumns = db.prepare("PRAGMA table_info(escalations)").all() as Row[];
  if (!escalationColumns.some((column) => column.name === "related_escalation_id")) {
    db.exec("ALTER TABLE escalations ADD COLUMN related_escalation_id TEXT");
  }
}

function principalRole(role: unknown): string {
  if (role === "Procurement.Officer") return "procurement-officer";
  if (role === "Procurement.Reviewer") return "procurement-reviewer";
  if (role === "Procurement.Auditor") return "independent-auditor";
  if (role === "Supplier.Representative") return "supplier-observer";
  if (role === "Procurement.Staff") return "case-observer";
  return "unassigned";
}

function roleOf(db: DatabaseSync, user: string, reference: string, scope?: PartitionedEscalationAccess): string {
  const person = scope
    ? scope.principal === user && scope.caseReference === reference ? { role: scope.role } : undefined
    : db.prepare(`SELECT p.role FROM auth_principals p JOIN auth_accounts a
        ON a.principal = p.principal AND a.role = p.role AND a.status = 'active' WHERE p.principal = ?`).get(user);
  if (person || scope) return principalRole(person?.role);
  const assignment = db.prepare(`SELECT role, status FROM escalation_role_assignments
    WHERE identity = ? AND case_reference IN (?, '*')
    ORDER BY CASE WHEN case_reference = ? THEN 0 ELSE 1 END LIMIT 1`).get(user, reference, reference);
  return assignment?.status === "active" ? String(assignment.role) : user.startsWith("agent:") ? "agent" : "unassigned";
}

function canViewCase(db: DatabaseSync, user: string, reference: string, scope?: PartitionedEscalationAccess): boolean {
  if (scope) return scope.principal === user && scope.caseReference === reference &&
    ["Procurement.Officer", "Procurement.Reviewer", "Procurement.Staff"].includes(scope.role);
  const officer = assignedEntraCaseRole(db, user, reference, "Procurement.Officer");
  if (officer !== undefined) {
    return officer || assignedEntraCaseRole(db, user, reference, "Procurement.Reviewer") === true ||
      assignedEntraCaseRole(db, user, reference, "Procurement.Staff") === true;
  }
  return ["procurement-officer", "procurement-reviewer", "senior-procurement-reviewer", "case-observer"]
    .includes(roleOf(db, user, reference));
}

function canRaise(db: DatabaseSync, user: string, reference: string, scope?: PartitionedEscalationAccess): boolean {
  if (scope) return scope.principal === user && scope.caseReference === reference && scope.role === "Procurement.Officer";
  const assigned = assignedEntraCaseRole(db, user, reference, "Procurement.Officer");
  return assigned ?? roleOf(db, user, reference) === "procurement-officer";
}

function canReview(db: DatabaseSync, user: string, escalation: Row, scope?: PartitionedEscalationAccess): boolean {
  if (scope) return scope.principal === user && scope.caseReference === escalation.case_reference &&
    scope.role === "Procurement.Reviewer" && escalation.responsible_role === "procurement-reviewer";
  const assigned = assignedEntraCaseRole(db, user, String(escalation.case_reference), "Procurement.Reviewer");
  return assigned === undefined ? roleOf(db, user, String(escalation.case_reference)) === escalation.responsible_role
    : assigned && escalation.responsible_role === "procurement-reviewer";
}

function escape(value: unknown): string {
  return String(value).replace(/[&<>"']/g, (c) => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
  })[c]!);
}

function page(res: ServerResponse, status: number, title: string, content: string): void {
  res.writeHead(status, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" });
  res.end(`<!doctype html><html lang="en"><head><meta charset="utf-8">${BASE_STYLE}<title>${escape(title)}</title></head>
    <body><header><strong>Synthetic procurement workspace</strong> — local demonstration only; not a real procurement<a href="/" style="float:right;font-weight:600">Home</a></header>
    <main><h1>${escape(title)}</h1>${content}</main></body></html>`);
}

function redirect(res: ServerResponse, path: string): void {
  res.writeHead(303, { location: path });
  res.end();
}

async function form(req: IncomingMessage): Promise<URLSearchParams> {
  let body = "";
  for await (const chunk of req) {
    body += chunk;
    if (body.length > 10000) throw new Error("Request too large");
  }
  return new URLSearchParams(body);
}

function row(db: DatabaseSync, sql: string, ...args: string[]): Row | undefined {
  return db.prepare(sql).get(...args) as Row | undefined;
}

function ensureWorkflow(db: DatabaseSync, reference: string): void {
  const insert = db.prepare("INSERT OR IGNORE INTO workflow_steps VALUES (?, ?, ?)");
  for (const [step, status] of steps) insert.run(reference, step, status);
}

export function raisePolicyEscalation(
  db: DatabaseSync, reference: string, user: string, reason: string, policyVersion: string,
  action: string, details: Record<string, unknown>, explicitScope?: string[],
  access?: PartitionedEscalationAccess,
): string {
  if (access && (access.caseReference !== reference || access.principal !== user)) {
    throw new Error("Policy escalation does not match the authorized case and actor");
  }
  ensureWorkflow(db, reference);
  const count = Number(row(db,
    "SELECT COUNT(*) AS count FROM escalations WHERE case_reference = ?", reference)?.count ?? 0);
  const id = `${reference}-ESC-${count + 1}`;
  const at = new Date().toISOString();
  const scope = explicitScope ?? (action === "amend-case-limits" || action === "publish-case-limits"
    ? ["case-limit-amendment"] : ["consequential-action"]);
  db.prepare(`INSERT INTO escalations
    (id, case_reference, related_escalation_id, reason, kind, mandatory_guardrail, policy_version,
     responsible_role, status, blocking_scope, raised_by, raised_role, raised_at, decision_record)
    VALUES (?, ?, NULL, ?, 'policy-guardrail', 1, ?, 'procurement-reviewer', 'Open', ?, ?, ?, ?, NULL)`)
    .run(id, reference, reason, policyVersion, JSON.stringify(scope), user, roleOf(db, user, reference, access), at);
  event(db, reference, id, "policy-action-blocked", user, {
    reason,
    policy_version: policyVersion,
    blocking_scope: scope,
    responsible_role: "procurement-reviewer",
    mandatory_guardrail: true,
    applied: false,
    ...details,
  }, at, access);
  return id;
}

function event(
  db: DatabaseSync, reference: string, escalationId: string | null, eventType: string,
  user: string, payload: Record<string, unknown>, at = new Date().toISOString(),
  scope?: PartitionedEscalationAccess,
): Row {
  const eventId = randomUUID();
  const assignedRole = roleOf(db, user, reference, scope);
  const actorRole = assignedRole === "unassigned" && !scope
    ? principalRole(workspacePrincipal(db, user)?.role) : assignedRole;
  db.prepare(`INSERT INTO case_events
    (event_id, case_reference, escalation_id, event_type, event_type_version, actor_id, actor_role,
     source, occurrence_time, recording_time, payload)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
    .run(eventId, reference, escalationId, eventType, `escalation.${eventType}.v1`, user,
      actorRole, "officer-portal", at, new Date().toISOString(), JSON.stringify(payload));
  return {
    ...payload,
    event_id: eventId,
    event_type: eventType,
    event_type_version: `escalation.${eventType}.v1`,
    procedure_id: reference,
    escalation_id: escalationId,
    actor_id: user,
    actor_role: actorRole,
    source_attribution: { source: "officer-portal", actor_id: user, actor_role: actorRole },
    occurrence_time: at,
    recording_time: row(db, "SELECT recording_time FROM case_events WHERE event_id = ?", eventId)?.recording_time,
    evidence_refs: payload.evidence_refs ?? [],
    linked_ids: payload.linked_ids ?? [reference, ...(escalationId ? [escalationId] : [])],
  };
}

function eventRows(db: DatabaseSync, reference: string): Row[] {
  return (db.prepare("SELECT * FROM case_events WHERE case_reference = ? ORDER BY id").all(reference) as Row[])
    .map((item) => {
      const payload = JSON.parse(item.payload) as Row;
      return {
      ...payload,
      event_id: item.event_id,
      event_type: item.event_type,
      event_type_version: item.event_type_version,
      procedure_id: reference,
      escalation_id: item.escalation_id,
      actor_id: item.actor_id,
      actor_role: item.actor_role,
      source_attribution: { source: item.source, actor_id: item.actor_id, actor_role: item.actor_role },
      occurrence_time: item.occurrence_time,
      recording_time: item.recording_time,
      evidence_refs: payload.evidence_refs ?? [],
      linked_ids: payload.linked_ids ?? [reference, ...(item.escalation_id ? [item.escalation_id] : [])],
    };
  });
}

function activeForReviewer(db: DatabaseSync, user: string): Row[] {
  return db.prepare(`SELECT e.* FROM escalations e WHERE e.status != 'Resolved' AND EXISTS (
    SELECT 1 FROM escalation_role_assignments a WHERE a.identity = ? AND a.status = 'active'
      AND a.role = e.responsible_role AND a.case_reference = (SELECT scoped.case_reference FROM escalation_role_assignments scoped
        WHERE scoped.identity = a.identity AND scoped.case_reference IN (e.case_reference, '*')
        ORDER BY CASE WHEN scoped.case_reference = e.case_reference THEN 0 ELSE 1 END LIMIT 1)
  ) ORDER BY e.raised_at, e.id`).all(user) as Row[];
}

function requiredAction(status: string): string {
  if (status === "Under review") return "record-authorised-decision";
  if (status === "Awaiting information") return "await-requested-information";
  return "human review";
}

const APPEND_ONLY_TRIGGERS = ["case_events_append_only_update", "case_events_append_only_delete", "escalations_never_deleted",
  "escalations_raising_record_fixed", "escalations_recorded_decision_final"];
/** Whether this store enforces the append-only escalation record. The audit export claims it only when it does. */
function appendOnlyEnforced(db: DatabaseSync): boolean {
  const present = new Set((db.prepare("SELECT name FROM sqlite_master WHERE type = 'trigger'").all() as Row[]).map((item) => String(item.name)));
  return APPEND_ONLY_TRIGGERS.every((name) => present.has(name));
}

function scopeFor(escalation: Row): string[] {
  return JSON.parse(escalation.blocking_scope);
}

function isOverdue(raisedAt: string): boolean {
  return Date.now() - new Date(raisedAt).getTime() >= 24 * 60 * 60 * 1000;
}

function queueEntry(item: Row, caseLink: boolean): EscalationQueueEntry {
  return {
    id: String(item.id), caseReference: String(item.case_reference), status: String(item.status), reason: String(item.reason),
    responsibleRole: String(item.responsible_role), blockingScope: scopeFor(item), raisedAt: String(item.raised_at), caseLink,
  };
}

function queuePage(items: EscalationQueueEntry[], role: string): string {
  const entries = items.map((item) => {
    const overdue = isOverdue(item.raisedAt);
    const link = item.caseLink ? `/cases/${encodeURIComponent(item.caseReference)}` : `/escalations/${encodeURIComponent(item.id)}`;
    return `<article><h2><a href="${link}">${escape(item.id)}</a></h2>
      <p>Status: ${escape(item.status)}${overdue ? " — Overdue" : ""}</p>
      <p>Reason: ${escape(item.reason)}</p><p>Responsible role: ${escape(item.responsibleRole)}</p>
      <p>Blocking scope: ${item.blockingScope.map(escape).join(", ")}</p><p>Required action: ${escape(requiredAction(item.status))}</p>
      <p>Raised: <time>${escape(item.raisedAt)}</time></p>
      ${item.status !== "Under review" ? `<form method="post" action="/escalations/${encodeURIComponent(item.id)}/review"><button>Review</button></form>` : ""}</article>`;
  });
  return `<!doctype html><html lang="en"><head><meta charset="utf-8">${BASE_STYLE}<title>Reviewer queue</title></head>
    <body><header>Synthetic procurement workspace — local demonstration only</header>
    <main><h1>Shared reviewer queue</h1><p>Only escalations assigned to your current case roles are shown; responsible role: ${escape(role)}; no individual owner.</p>
    ${entries.length ? entries.join("") : "<p>No active escalations.</p>"}</main></body></html>`;
}

export function partitionedEscalationQueue(db: DatabaseSync, reference: string): EscalationQueueEntry[] {
  return (db.prepare(`SELECT * FROM escalations WHERE case_reference = ? AND responsible_role = 'procurement-reviewer'
    AND status != 'Resolved' ORDER BY raised_at, id`).all(reference) as Row[]).map((item) => queueEntry(item, true));
}

export function renderPartitionedEscalationQueue(res: ServerResponse, entries: EscalationQueueEntry[]): void {
  entries.sort((a, b) => a.raisedAt.localeCompare(b.raisedAt) || a.id.localeCompare(b.id));
  res.writeHead(200, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" });
  res.end(queuePage(entries, "procurement-reviewer"));
}

export function renderEscalationPanel(
  db: DatabaseSync, user: string, reference: string, access?: PartitionedEscalationAccess,
): string {
  ensureWorkflow(db, reference);
  const workflow = db.prepare("SELECT * FROM workflow_steps WHERE case_reference = ? ORDER BY step_id").all(reference) as Row[];
  const escalations = db.prepare("SELECT * FROM escalations WHERE case_reference = ? ORDER BY raised_at, id").all(reference) as Row[];
  const statusList = workflow.map((step) => `<li>${escape(step.step_id)}: ${escape(step.status)}</li>`).join("");
  const entries = escalations.map((item) => {
    const reviewer = canReview(db, user, item, access);
    const entra = !!access || assignedEntraCaseRole(db, user, reference, "Procurement.Reviewer") !== undefined;
    const scope = scopeFor(item).map(escape).join(", ");
    const history = eventRows(db, reference).filter((entry) => entry.escalation_id === item.id)
      .map((entry) => `<li>${escape(entry.event_type)} — ${escape(entry.actor_role)} — ${escape(entry.recording_time)}
        ${entry.typed_outcome ? `— ${escape(entry.typed_outcome)}` : ""}
        ${entry.rationale ? `— ${escape(entry.rationale)}` : ""}
        ${entry.rejection_reason ? `— ${escape(entry.rejection_reason)}` : ""}
        ${entry.from ? `— ${escape(entry.from)} to ${escape(entry.to)}` : ""}</li>`).join("");
    const formHtml = reviewer && item.status === "Under review"
      ? `<form method="post" action="/escalations/${encodeURIComponent(item.id)}/decision">
        <label>Decision <select name="outcome" required>
          <option value="proceed">Proceed</option><option value="return">Return for changes</option>
          <option value="stop">Stop workflow</option>${entra ? "" : '<option value="transfer">Transfer</option>'}
        </select></label>
        <label>Reason <textarea name="rationale" required></textarea></label>
        <label>Named recipient <input name="named_recipient"></label>
        <label>Specified action <input name="specified_action"></label>
        ${entra ? "" : '<label>Transfer role <select name="target_role"><option value="senior-procurement-reviewer">Senior procurement reviewer</option></select></label>'}
        <button>Record decision</button></form>` : "";
    return `<article><h3>${escape(item.id)} — ${escape(item.status)}</h3>
      <p>Reason: ${escape(item.reason)}</p><p>Responsible role: ${escape(item.responsible_role)}</p>
      <p>Blocking scope: ${scope}</p><p>Raised: ${escape(item.raised_at)}</p>
      ${item.related_escalation_id ? `<p>Linked escalation: ${escape(item.related_escalation_id)}</p>` : ""}
      <p>Mandatory guardrail: ${item.mandatory_guardrail ? "Yes" : "No"}</p>
      ${item.status !== "Resolved" && reviewer && item.status !== "Under review"
        ? `<form method="post" action="/escalations/${encodeURIComponent(item.id)}/review"><button>Review</button></form>` : ""}
      ${item.status === "Under review" && reviewer
        ? `<form method="post" action="/escalations/${encodeURIComponent(item.id)}/awaiting-information"><button>Await information</button></form>` : ""}
      ${formHtml}<h4>History</h4><ol>${history}</ol></article>`;
  }).join("");
  const raiseForm = canRaise(db, user, reference, access) ? `<form method="post" action="/cases/${encodeURIComponent(reference)}/escalations">
    <h3>Raise a synthetic escalation</h3>
    <label>Reason <input name="reason" required maxlength="500"></label>
    <label>Trigger <select name="kind"><option value="manual">Manual review</option>
      <option value="mandatory-eligibility">Mandatory eligibility guardrail</option></select></label>
    <button>Raise escalation</button></form>` : "";
  const safeWork = canRaise(db, user, reference, access) && workflow.some((step) => step.step_id === "administrative-check" && step.status === "Ready")
    ? `<form method="post" action="/cases/${encodeURIComponent(reference)}/steps/administrative-check/complete">
      <button>Complete unrelated safe administrative check</button></form>` : "";
  return `<section aria-label="Workflow and escalations"><h2>Workflow</h2><ul>${statusList}</ul>
    <h2>Escalations</h2>${entries || "<p>No escalations.</p>"}${raiseForm}${safeWork}
    ${roleOf(db, user, reference, access).includes("reviewer") ? '<p><a href="/escalations">Open shared reviewer queue</a></p>' : ""}</section>`;
}

function escalationAudit(db: DatabaseSync, reference: string): Record<string, unknown> {
  ensureWorkflow(db, reference);
  const escalations = db.prepare("SELECT * FROM escalations WHERE case_reference = ? ORDER BY raised_at, id").all(reference) as Row[];
  const events = eventRows(db, reference);
  const appendOnly = appendOnlyEnforced(db);
  return {
    workflow: {
      steps: Object.fromEntries((db.prepare("SELECT * FROM workflow_steps WHERE case_reference = ?").all(reference) as Row[])
        .map((step) => [step.step_id, { status: step.status }])),
    },
    escalations: escalations.map((item) => ({
      id: item.id,
      related_escalation_id: item.related_escalation_id,
      procedure_id: reference,
      escalation_id: item.id,
      reason: item.reason,
      kind: item.kind,
      mandatory_guardrail: !!item.mandatory_guardrail,
      policy_version: item.policy_version,
      responsible_role: item.responsible_role,
      individual_owner: null,
      status: item.status,
      blocking_scope: scopeFor(item),
      required_action: item.status === "Resolved" ? null : requiredAction(item.status),
      raised_by: item.raised_by,
      raised_role: item.raised_role,
      raised_at: item.raised_at,
      decision_record: item.decision_record ? JSON.parse(item.decision_record) : null,
      append_only: appendOnly,
      history: events.filter((entry) => entry.escalation_id === item.id),
    })),
    events,
  };
}

export function escalationAuditEvidence(db: DatabaseSync, reference: string): Record<string, unknown> {
  return escalationAudit(db, reference);
}

export async function handleEscalations(
  db: DatabaseSync, req: IncomingMessage, res: ServerResponse, url: URL, user: string,
  access?: PartitionedEscalationAccess,
): Promise<boolean> {
  if (req.method === "GET" && url.pathname === "/escalations") {
    const entraReviewer = !!db.prepare(`SELECT 1 FROM auth_principals p JOIN auth_accounts a
      ON a.principal = p.principal AND a.role = p.role AND a.status = 'active'
      WHERE p.principal = ? AND p.role = 'Procurement.Reviewer'`).get(user);
    const syntheticReviewer = !!db.prepare(`SELECT 1 FROM escalation_role_assignments
      WHERE identity = ? AND status = 'active' AND role IN ('procurement-reviewer', 'senior-procurement-reviewer')`).get(user);
    if (!entraReviewer && !syntheticReviewer) {
      page(res, 403, "Denied", "No access to the reviewer queue.");
    } else {
      const candidates = entraReviewer
        ? db.prepare("SELECT * FROM escalations WHERE status != 'Resolved' ORDER BY raised_at, id").all() as Row[]
        : activeForReviewer(db, user);
      const entries = candidates.filter((item) => canReview(db, user, item))
        .map((item) => queueEntry(item, entraReviewer));
      res.writeHead(200, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" });
      res.end(queuePage(entries, "assigned case roles"));
    }
    return true;
  }
  if (req.method === "POST" && url.pathname === "/cases") return false;

  const raise = /^\/cases\/([A-Z0-9-]+)\/escalations$/.exec(url.pathname);
  if (req.method === "POST" && raise) {
    const reference = raise[1];
    if (!canRaise(db, user, reference, access) || !canViewCase(db, user, reference, access)) {
      page(res, 403, "Denied", "No permission to raise an escalation for this case.");
      return true;
    }
    const item = row(db, "SELECT reference FROM cases WHERE reference = ?", reference);
    if (!item) {
      page(res, 404, "Not found", "Case not found.");
      return true;
    }
    if (row(db, "SELECT id FROM escalations WHERE case_reference = ? AND status != 'Resolved'", reference)) {
      page(res, 409, "Conflict", "Resolve or transfer the current escalation first.");
      return true;
    }
    const values = await form(req);
    const reason = values.get("reason")?.trim() ?? "";
    const kind = values.get("kind") ?? "";
    if (!reason || reason.length > 500 || !["manual", "mandatory-eligibility"].includes(kind)) {
      page(res, 400, "Invalid input", "Provide a reason and a supported escalation trigger.");
      return true;
    }
    ensureWorkflow(db, reference);
    const previous = row(db,
      "SELECT id FROM escalations WHERE case_reference = ? AND status = 'Resolved' ORDER BY raised_at DESC, id DESC LIMIT 1",
      reference)?.id as string | undefined;
    const count = Number(row(db, "SELECT COUNT(*) AS count FROM escalations WHERE case_reference = ?", reference)?.count ?? 0);
    const configured = count === 0
      ? row(db, "SELECT first_escalation_reference FROM escalation_case_configuration WHERE case_reference = ?", reference)
      : undefined;
    const id = configured ? String(configured.first_escalation_reference) : `${reference}-ESC-${count + 1}`;
    const at = new Date().toISOString();
    const mandatory = kind === "mandatory-eligibility";
    db.exec("BEGIN IMMEDIATE");
    try {
      db.prepare(`INSERT INTO escalations
        (id, case_reference, related_escalation_id, reason, kind, mandatory_guardrail, policy_version, responsible_role, status,
         blocking_scope, raised_by, raised_role, raised_at, decision_record)
        VALUES (?, ?, ?, ?, ?, ?, ?, 'procurement-reviewer', 'Open', ?, ?, ?, ?, NULL)`)
        .run(id, reference, previous ?? null, reason, kind, Number(mandatory), "synthetic-eligibility-policy-v1",
          JSON.stringify(blockingScope), user, roleOf(db, user, reference, access), at);
      event(db, reference, id, "escalation-raised", user, {
        reason, kind, mandatory_guardrail: mandatory, policy_version: "synthetic-eligibility-policy-v1",
        blocking_scope: blockingScope, responsible_role: "procurement-reviewer",
        evidence_refs: [`${reference}-eligibility-evidence`],
        linked_ids: [reference, id, ...(previous ? [previous] : [])],
      }, at, access);
      const update = db.prepare("UPDATE workflow_steps SET status = 'Blocked awaiting human decision' WHERE case_reference = ? AND step_id = ?");
      for (const step of blockingScope) update.run(reference, step);
      db.exec("COMMIT");
    } catch (error) {
      db.exec("ROLLBACK");
      throw error;
    }
    redirect(res, `/cases/${encodeURIComponent(reference)}`);
    return true;
  }

  const step = /^\/cases\/([A-Z0-9-]+)\/steps\/([a-z-]+)\/complete$/.exec(url.pathname);
  if (req.method === "POST" && step) {
    const [, reference, stepId] = step;
    if (!canRaise(db, user, reference, access) || !canViewCase(db, user, reference, access)) {
      page(res, 403, "Denied", "No permission to continue this case.");
      return true;
    }
    // Workflow steps are created lazily, so unrelated work is available even when nothing has been escalated yet.
    if (row(db, "SELECT reference FROM cases WHERE reference = ?", reference)) ensureWorkflow(db, reference);
    const current = row(db, "SELECT status FROM workflow_steps WHERE case_reference = ? AND step_id = ?", reference, stepId);
    if (!current) {
      page(res, 404, "Not found", "Workflow step not found.");
      return true;
    }
    if (current.status !== "Ready") {
      page(res, 409, "Conflict", "This step is blocked or cannot be completed.");
      return true;
    }
    db.prepare("UPDATE workflow_steps SET status = 'Completed' WHERE case_reference = ? AND step_id = ?").run(reference, stepId);
    event(db, reference, null, "safe-step-completed", user, { step_id: stepId, status: "Completed" }, undefined, access);
    redirect(res, `/cases/${encodeURIComponent(reference)}`);
    return true;
  }

  const action = new RegExp(`^/escalations/(${ESCALATION_ID})/(review|awaiting-information|decision)$`).exec(url.pathname);
  if (action) {
    const [, id, operation] = action;
    const escalation = row(db, "SELECT * FROM escalations WHERE id = ?", id);
    if (!escalation) {
      page(res, 404, "Not found", "Escalation not found.");
      return true;
    }

    if (!canViewCase(db, user, escalation.case_reference, access)) {
      // Only the shared workflow records a decision attempt by someone without case access.
      if (!access && req.method === "POST" && operation === "decision") {
        event(db, escalation.case_reference, id, "decision-rejected", user, {
          accepted: false, authority_current_and_sufficient: false, rejection_reason: "Reviewer lacks current authority",
        }, undefined, access);
      }
      page(res, 403, "Denied", "No access to this escalation.");
      return true;
    }
    if (req.method === "GET" && operation === "decision") {
      page(res, 405, "Method not allowed", "Use the case form to record a decision.");
      return true;
    }
    if (req.method !== "POST") return false;
    if (operation === "review" || operation === "awaiting-information") {
      if (!canReview(db, user, escalation, access)) {
        page(res, 403, "Denied", "Reviewer lacks current authority.");
        return true;
      }
      if (escalation.status === "Resolved") {
        page(res, 409, "Conflict", "Resolved decisions are immutable.");
        return true;
      }
      if (operation === "review") {
        db.prepare("UPDATE escalations SET status = 'Under review' WHERE id = ?").run(id);
        event(db, escalation.case_reference, id, "state-changed", user, { from: escalation.status, to: "Under review" }, undefined, access);
      } else {
        db.prepare("UPDATE escalations SET status = 'Awaiting information' WHERE id = ?").run(id);
        event(db, escalation.case_reference, id, "state-changed", user, { from: escalation.status, to: "Awaiting information" }, undefined, access);
      }
      redirect(res, "/escalations");
      return true;
    }

    const values = await form(req);
    const outcome = values.get("outcome") ?? "";
    const rationale = values.get("rationale")?.trim() ?? "";
    const recipient = values.get("named_recipient")?.trim() ?? "";
    const specifiedAction = values.get("specified_action")?.trim() ?? "";
    const targetRole = values.get("target_role") ?? "";
    const authority = canReview(db, user, escalation, access);
    const reject = (reason: string, status: number) => {
      event(db, escalation.case_reference, id, "decision-rejected", user, {
        accepted: false, authority_current_and_sufficient: authority,
        ...(outcome ? { typed_outcome: outcome } : {}), rejection_reason: reason,
      }, undefined, access);
      page(res, status, status === 403 ? "Denied" : "Decision rejected", reason);
    };
    if (!authority) {
      reject("Reviewer lacks current authority", 403);
      return true;
    }
    if (outcome === "transfer" &&
        (access || assignedEntraCaseRole(db, user, String(escalation.case_reference), "Procurement.Reviewer") !== undefined)) {
      reject("No Entra senior reviewer role is configured", 403);
      return true;
    }
    if (escalation.status !== "Under review") {
      reject("Escalation must be under review", 409);
      return true;
    }
    if (!["proceed", "return", "stop", "transfer"].includes(outcome) || !rationale ||
        (outcome === "return" && (!recipient || !specifiedAction)) ||
        (outcome === "transfer" && targetRole !== "senior-procurement-reviewer")) {
      page(res, 400, "Invalid decision", "Choose a typed outcome and provide its required details and rationale.");
      return true;
    }
    if (outcome === "proceed" && escalation.mandatory_guardrail) {
      reject("Mandatory guardrail cannot be waived", 409);
      return true;
    }
    const at = new Date().toISOString();
    const decisionEvent = {
      procedure_id: escalation.case_reference,
      escalation_id: id,
      actor_role: roleOf(db, user, escalation.case_reference, access),
      authority_current_and_sufficient: true,
      typed_outcome: outcome,
      rationale,
      ...(outcome === "return" ? { named_recipient: recipient, specified_action: specifiedAction } : {}),
      ...(outcome === "transfer" ? { target_role: targetRole } : {}),
      policy_version: escalation.policy_version,
      source_attribution: { source: "officer-portal", actor_id: user, actor_role: roleOf(db, user, escalation.case_reference, access) },
      occurrence_time: at,
      recording_time: at,
      evidence_refs: [`${escalation.case_reference}-eligibility-evidence`],
      linked_ids: [escalation.case_reference, id],
    };
    db.exec("BEGIN IMMEDIATE");
    try {
      if (outcome === "transfer") {
        event(db, escalation.case_reference, id, "transfer-recorded", user, decisionEvent, at, access);
        db.prepare("UPDATE escalations SET status = 'Open', responsible_role = ? WHERE id = ?")
          .run(targetRole, id);
      } else {
        const decision = event(db, escalation.case_reference, id, "decision-recorded", user, decisionEvent, at, access);
        db.prepare("UPDATE escalations SET status = 'Resolved', decision_record = ? WHERE id = ?")
          .run(JSON.stringify({ ...decisionEvent, event_id: decision.event_id, event_type: decision.event_type,
            event_type_version: decision.event_type_version, recording_time: decision.recording_time }), id);
        if (outcome === "proceed") {
          const scope = scopeFor(escalation);
          db.prepare("UPDATE workflow_steps SET status = ? WHERE case_reference = ? AND step_id = ?")
            .run("In progress", escalation.case_reference, scope[0]);
          db.prepare("UPDATE workflow_steps SET status = 'Ready' WHERE case_reference = ? AND step_id IN (?, ?)")
            .run(escalation.case_reference, ...scope.slice(1, 3));
          event(db, escalation.case_reference, id, "blocked-work-resumed", user, { blocking_scope: scope }, at, access);
        } else if (outcome === "return") {
          const update = db.prepare("UPDATE workflow_steps SET status = 'Blocked awaiting specified changes' WHERE case_reference = ? AND step_id = ?");
          for (const blocked of scopeFor(escalation)) update.run(escalation.case_reference, blocked);
        } else {
          const update = db.prepare("UPDATE workflow_steps SET status = 'Stopped' WHERE case_reference = ? AND step_id = ?");
          for (const blocked of scopeFor(escalation)) update.run(escalation.case_reference, blocked);
        }
      }
      db.exec("COMMIT");
    } catch (error) {
      db.exec("ROLLBACK");
      throw error;
    }
    redirect(res, outcome === "transfer" ? "/escalations" : `/cases/${encodeURIComponent(escalation.case_reference)}`);
    return true;
  }
  return false;
}
