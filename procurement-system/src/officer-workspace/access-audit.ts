import type { IncomingMessage, ServerResponse } from "node:http";
import type { DatabaseSync } from "node:sqlite";
import { authorization, supplierIdentity } from "./access.ts";

type Row = Record<string, any>;

function send(res: ServerResponse, status: number, body: unknown): true {
  res.writeHead(status, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" });
  res.end(JSON.stringify(body));
  return true;
}

export function handleAccessAudit(db: DatabaseSync, req: IncomingMessage, res: ServerResponse, url: URL, user: string): boolean {
  const audit = /^\/audit\/access\/([A-Za-z0-9-]+)$/.exec(url.pathname);
  const status = url.pathname === "/access/authorization-status";
  if (!audit && !status) return false;
  const inScope = (organisation: string) => !!db.prepare(`SELECT 1 FROM access_audit_assignments
    WHERE subject = ? AND organisation = ? AND status = 'active'`).get(user, organisation);
  if (req.method !== "GET") return send(res, 403, { status: "denied" });
  if (status) {
    const subject = url.searchParams.get("subject") ?? "";
    const caseId = url.searchParams.get("case") ?? "";
    const action = url.searchParams.get("action") ?? "";
    const person = supplierIdentity(db, subject);
    if (!person || !inScope(person.organisation)) return send(res, 403, { status: "denied" });
    // The answer the portal gives this person when they next try the action, from their current assignment.
    const current = authorization(db, subject, caseId, action);
    return send(res, 200, { synthetic_only: true, subject, case: caseId, action,
      authorization: current === "allowed" ? "allowed" : current === "revoked" ? "denied-revoked" : "denied" });
  }
  const organisation = audit![1];
  if (!inScope(organisation)) return send(res, 403, { status: "denied" });
  const events = db.prepare(`SELECT e.id, e.actor, e.organisation, e.subject, e.case_id, e.action, e.event, e.result, e.reason, e.created_at,
      p.kind AS actor_kind, p.organisation AS actor_organisation,
      EXISTS (SELECT 1 FROM access_mock_members m WHERE m.organisation = p.organisation) AS supplier_member
    FROM access_events e LEFT JOIN access_people p ON p.identity = e.actor WHERE e.organisation = ? ORDER BY e.id`).all(organisation) as Row[];
  return send(res, 200, {
    synthetic_only: true, organisation,
    events: events.map(({ actor_kind, actor_organisation, supplier_member, ...event }) => ({ ...event, actor_organisation,
      actor_role: actor_kind ? `${supplier_member ? "supplier" : "entity"}-${actor_kind}` : null })),
    assignments: db.prepare(`SELECT subject, case_id, action, status, granted_by FROM access_assignments
      WHERE organisation = ? ORDER BY subject, case_id, action`).all(organisation),
    queue: db.prepare(`SELECT q.id, q.subject, q.case_id, q.version_id, q.result, q.commit_state FROM queued_case_edits q
      JOIN access_people p ON p.identity = q.subject WHERE p.organisation = ? ORDER BY q.id`).all(organisation),
  });
}
