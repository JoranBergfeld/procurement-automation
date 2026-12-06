import type { IncomingMessage, ServerResponse } from "node:http";
import type { DatabaseSync } from "node:sqlite";
import { randomBytes } from "node:crypto";
import { recordGatewayRead } from "./supplier-observations.ts";
import { agentRestriction } from "./agent-assignment.ts";
import { requirementVersionId } from "./requirement-versioning.ts";

const mockMembers = new Map<string, string>();

function lookup(db: DatabaseSync, identity: string): { organisation: string; kind: string } | undefined {
  const row = db.prepare("SELECT organisation, kind FROM access_people WHERE identity = ?").get(identity);
  return row ? { organisation: String(row.organisation), kind: String(row.kind) } : undefined;
}

export function gatewayMember(token: string): string | undefined {
  return mockMembers.get(token);
}

export function xroadAuthorization(
  db: DatabaseSync, subject: string, caseId: string, member: string, action = "view-case",
): boolean {
  const person = lookup(db, subject);
  return person?.kind === "agent" && person.organisation === member &&
    authorization(db, subject, caseId, action) === "allowed";
}

export function supplierIdentity(db: DatabaseSync, subject: string): { organisation: string; kind: string } | undefined {
  const person = lookup(db, subject);
  if (person) return person;
  const account = db.prepare(`SELECT p.organisation FROM auth_principals p JOIN auth_accounts a ON a.principal = p.principal
    WHERE p.principal = ? AND p.role = 'Supplier.Representative' AND a.role = p.role AND a.status = 'active'`).get(subject);
  return account ? { organisation: String(account.organisation), kind: "representative" } : undefined;
}

export type PartitionedSupplierAccess = {
  caseReference: string;
  principal: string;
  role: string;
  supplierOrganisation?: string;
  recordView?: (result: "allowed" | "denied", detail: string) => void;
};

export function partitionedSupplierIdentity(
  access: PartitionedSupplierAccess, subject: string, caseId: string,
): { organisation: string; kind: "representative" } | undefined {
  return access.principal === subject && access.caseReference === caseId &&
    access.role === "Supplier.Representative" && access.supplierOrganisation
    ? { organisation: access.supplierOrganisation, kind: "representative" } : undefined;
}

export function recordScopedOfferView(
  db: DatabaseSync, access: PartitionedSupplierAccess | undefined, actor: string, organisation: string,
  caseId: string, result: "allowed" | "denied", detail: string,
): void {
  if (!access) return recordOfferView(db, actor, organisation, caseId, result, detail);
  if (partitionedSupplierIdentity(access, actor, caseId)?.organisation !== organisation || !access.recordView) {
    throw new Error("Missing shared supplier offer-view audit boundary");
  }
  access.recordView(result, detail);
}

export function knownAccessIdentity(db: DatabaseSync, identity: string): boolean {
  return !!lookup(db, identity);
}

export function activeAssignment(db: DatabaseSync, subject: string, caseId: string, action: string): boolean {
  return !!db.prepare(`SELECT 1 FROM access_assignments a JOIN access_people p
    ON p.identity = a.subject AND p.organisation = a.organisation
    WHERE a.subject = ? AND a.case_id = ? AND a.action = ? AND a.status = 'active'`).get(subject, caseId, action);
}

export function initAccess(db: DatabaseSync): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS access_people (
      identity TEXT PRIMARY KEY, organisation TEXT NOT NULL, kind TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS access_case_resources (
      case_id TEXT PRIMARY KEY, organisation TEXT NOT NULL, private_content TEXT NOT NULL,
      workspace INTEGER NOT NULL CHECK (workspace IN (0, 1))
    );
    CREATE TABLE IF NOT EXISTS access_mock_members (
      organisation TEXT PRIMARY KEY
    );
    CREATE TABLE IF NOT EXISTS access_audit_assignments (
      subject TEXT NOT NULL, organisation TEXT NOT NULL,
      status TEXT NOT NULL CHECK (status IN ('active', 'revoked')),
      PRIMARY KEY (subject, organisation)
    );
    CREATE TABLE IF NOT EXISTS access_assignments (
      subject TEXT NOT NULL, organisation TEXT NOT NULL, case_id TEXT NOT NULL,
      action TEXT NOT NULL, status TEXT NOT NULL, granted_by TEXT NOT NULL,
      PRIMARY KEY (subject, organisation, case_id, action)
    );
    CREATE TABLE IF NOT EXISTS access_events (
      id INTEGER PRIMARY KEY, actor TEXT NOT NULL, organisation TEXT NOT NULL,
      subject TEXT NOT NULL, case_id TEXT NOT NULL, action TEXT NOT NULL,
      event TEXT NOT NULL, result TEXT NOT NULL, reason TEXT NOT NULL, created_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS queued_case_edits (
      id INTEGER PRIMARY KEY, subject TEXT NOT NULL, case_id TEXT NOT NULL,
      version_id TEXT NOT NULL, quantity INTEGER NOT NULL, result TEXT NOT NULL, commit_state TEXT NOT NULL
    );
  `);
}

function log(db: DatabaseSync, actor: string, organisation: string, subject: string, caseId: string, action: string, event: string, result: string, reason = ""): void {
  db.prepare("INSERT INTO access_events (actor, organisation, subject, case_id, action, event, result, reason, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)")
    .run(actor, organisation, subject, caseId, action, event, result, reason, new Date().toISOString());
}

/**
 * Records that a supplier identity looked at offers of a tender: who, for which organisation, the outcome and, in
 * `detail`, whose offers were returned or why the view was refused. Offer content and amounts are never recorded.
 */
export function recordOfferView(db: DatabaseSync, actor: string, organisation: string, caseId: string, result: "allowed" | "denied", detail: string): void {
  log(db, actor, organisation, actor, caseId, "view-offers", "offer-view", result, detail);
}

export function authorization(db: DatabaseSync, subject: string, caseId: string, action: string): string {
  const human = db.prepare("SELECT role FROM auth_principals WHERE principal = ?").get(subject);
  if (human) {
    const person = supplierIdentity(db, subject);
    if (human.role !== "Supplier.Representative" || !person ||
      !["view-case", "view-timeline", "submit-offer"].includes(action) ||
      !db.prepare("SELECT 1 FROM offer_supplier_memberships WHERE tender_id = ? AND supplier_org = ?")
        .get(caseId, person.organisation)) return "no-current-assignment";
    const assignment = db.prepare(`SELECT status FROM auth_case_assignments
      WHERE principal = ? AND case_reference = ? AND role = 'Supplier.Representative'`).get(subject, caseId);
    return assignment?.status === "active" ? "allowed" : assignment?.status === "revoked" ? "revoked" : "no-current-assignment";
  }
  const person = lookup(db, subject);
  const restriction = person?.kind === "agent" ? agentRestriction(db, caseId) : null;
  if (restriction) return restriction;
  if (!person || !caseOrganisationAllowed(db, caseId, person.organisation, action)) return "no-current-assignment";
  const row = db.prepare("SELECT status FROM access_assignments WHERE subject = ? AND organisation = ? AND case_id = ? AND action = ?")
    .get(subject, person.organisation, caseId, action);
  return row?.status === "active" ? "allowed" : row?.status === "revoked" ? "revoked" : "no-current-assignment";
}

function caseOrganisationAllowed(db: DatabaseSync, caseId: string, organisation: string, action: string): boolean {
  if (db.prepare("SELECT 1 FROM access_case_resources WHERE case_id = ? AND organisation = ?").get(caseId, organisation)) return true;
  if (!["view-case", "view-timeline", "submit-offer"].includes(action)) return false;
  return !!db.prepare("SELECT 1 FROM offer_supplier_memberships WHERE tender_id = ? AND supplier_org = ?")
    .get(caseId, organisation);
}

function response(res: ServerResponse, status: number, body: string): void {
  res.writeHead(status, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" });
  res.end(body);
}

function escape(value: unknown): string {
  return String(value).replace(/[&<>"']/g, (char) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[char]!);
}

function redirect(res: ServerResponse): void {
  res.writeHead(303, { location: "/access" });
  res.end();
}

async function values(req: IncomingMessage): Promise<URLSearchParams> {
  let body = "";
  for await (const chunk of req) {
    body += chunk;
    if (body.length > 10000) throw new Error("Request too large");
  }
  return new URLSearchParams(body);
}

export async function handleAccess(db: DatabaseSync, req: IncomingMessage, res: ServerResponse, url: URL, user: string): Promise<boolean> {
  const person = lookup(db, user);
  if (req.method === "GET" && url.pathname === "/mock/xroad-token") {
    const member = url.searchParams.get("member") ?? "";
    if (!person || !db.prepare("SELECT 1 FROM access_mock_members WHERE organisation = ?").get(member)) {
      response(res, 403, "Denied");
    } else {
      const token = randomBytes(32).toString("base64url");
      mockMembers.set(token, member);
      res.writeHead(200, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" });
      res.end(JSON.stringify({ token }));
    }
    return true;
  }
  if (req.method === "GET" && url.pathname === "/access") {
    if (!person) {
      response(res, 403, "Denied");
      return true;
    }
    const organisation = escape(person.organisation);
    if (person.kind !== "administrator") {
      const queue = db.prepare("SELECT id, case_id, result FROM queued_case_edits WHERE subject = ? ORDER BY id").all(user);
      const workspaceCases = db.prepare("SELECT case_id FROM access_case_resources WHERE organisation = ? AND workspace = 1 ORDER BY case_id")
        .all(person.organisation);
      const records = person.kind === "representative" ? db.prepare(`SELECT case_id FROM access_assignments
        WHERE subject = ? AND organisation = ? AND action = 'view-timeline' AND status = 'active' ORDER BY case_id`).all(user, person.organisation) : [];
      response(res, 200, `<h1>Synthetic access</h1><p>${escape(user)} — ${organisation}</p>
        ${workspaceCases.map((item) => `<a href="/cases/${encodeURIComponent(String(item.case_id))}">${escape(item.case_id)}</a>`).join("")}
        ${person.kind === "representative" ? '<p><a href="/workspace/supplier">Minu pakkumused / My offers</a></p>' : ""}
        <h2>Supplier records</h2>${records.map((item) => `<p><a href="/supplier/cases/${encodeURIComponent(String(item.case_id))}/timeline">${escape(item.case_id)} timeline</a></p>`).join("")}
        <h2>Queued edits</h2>${queue.map((item) => `<p>${escape(item.case_id)}: ${escape(item.result)}</p>
        ${item.result === "queued" ? `<form method="post" action="/access/release"><input type="hidden" name="id" value="${escape(item.id)}"><button>Release edit</button></form>` : ""}`).join("")}`);
      return true;
    }
    const members = db.prepare("SELECT identity, kind FROM access_people WHERE organisation = ? ORDER BY identity").all(person.organisation);
    const assignments = db.prepare("SELECT * FROM access_assignments WHERE organisation = ? ORDER BY subject, case_id, action").all(person.organisation);
    const fields = `<label>Subject <input name="subject" required></label><input type="hidden" name="organisation" value="${organisation}">
      <label>Case or tender <input name="case" required></label><label>Action <select name="action">
      ${["view-case", "view-timeline", "edit-case", "approve-case", "sign-case", "submit-offer", "reviewer", "award-approver"].map((item) => `<option>${item}</option>`).join("")}</select></label>`;
    response(res, 200, `<!doctype html><html lang="en"><title>Organisation access</title><h1>Organisation access — ${organisation}</h1>
      <p>Fictional identities only; not a legal representation check.</p>
      <h2>Organisation SME status</h2><p>Self-declared, not a business-register determination.</p>
      <form method="post" action="/supplier/organisation/sme"><input type="hidden" name="return_to" value="access">
      <label>SME status <select name="status" required><option value="">Choose a status</option><option value="yes">Yes</option>
      <option value="no">No</option><option value="unknown">Unknown</option></select></label><button>Save SME declaration</button></form>
      <h2>People</h2><ul>${members.map((entry) => `<li>${escape(entry.identity)} (${escape(entry.kind)})</li>`).join("")}</ul>
      <form method="post" action="/access/people"><input type="hidden" name="organisation" value="${organisation}">
      <label>Fictional identity <input name="subject" required></label><label>Type <select name="kind">
      <option>agent</option><option>representative</option><option>officer</option><option>administrator</option></select></label><button>Add person or agent</button></form>
      <h2>Assignments</h2><ul>${assignments.map((entry) => `<li>${escape(entry.subject)} — ${escape(entry.case_id)} — ${escape(entry.action)} — ${escape(entry.status)}</li>`).join("")}</ul>
      <form method="post" action="/access/grants">${fields}<button>Grant assignment</button></form>
      <form method="post" action="/access/revoke">${fields}<button>Revoke assignment</button></form>
      <form method="post" action="/access/approve-grant">${fields}<button>Independently approve self-grant</button></form>
      <p><a href="/access/audit">Organisation audit</a></p></html>`);
    return true;
  }
  if (req.method === "POST" && url.pathname === "/access/people") {
    const form = await values(req);
    const subject = form.get("subject") ?? "";
    const organisation = form.get("organisation") ?? "";
    const kind = form.get("kind") ?? "";
    const valid = person?.kind === "administrator" && organisation === person.organisation &&
      /^(agent|person)-[a-z0-9-]{2,56}$/.test(subject) && ["agent", "representative", "officer", "administrator"].includes(kind) &&
      !lookup(db, subject);
    log(db, user, organisation, subject, "", kind, "onboard", valid ? "accepted" : "denied");
    if (!valid) response(res, 403, "Denied");
    else {
      db.prepare("INSERT INTO access_people VALUES (?, ?, ?)").run(subject, organisation, kind);
      redirect(res);
    }
    return true;
  }
  const gateway = /^\/gateway\/(?:v1\/)?cases\/([A-Za-z0-9-]+)$/.exec(url.pathname);
  if (req.method === "GET" && gateway) {
    const caseId = gateway[1];
    const memberToken = req.headers["x-mock-xroad-token"];
    const member = typeof memberToken === "string" ? mockMembers.get(memberToken) : undefined;
    const reason = person?.kind === "agent" && member === person.organisation
      ? authorization(db, user, caseId, "view-case") : "member-mismatch";
    log(db, user, person?.organisation ?? "", user, caseId, "view-case", "authorization", reason === "allowed" ? "allowed" : "denied", reason);
    const resource = db.prepare("SELECT private_content FROM access_case_resources WHERE case_id = ?").get(caseId);
    const disclosed = reason === "allowed" ? escape(resource?.private_content ?? "Synthetic tender") : "Denied";
    recordGatewayRead(db, { agent: user, supplier: person?.organisation ?? "", member: member ?? null, viaXroadStub: !!member, tender: caseId,
      outcome: reason === "allowed" ? "allowed" : "denied", reason, content: disclosed });
    response(res, reason === "allowed" ? 200 : 403, disclosed);
    return true;
  }
  if (req.method === "POST" && ["/access/grants", "/access/revoke", "/access/approve-grant"].includes(url.pathname)) {
    const form = await values(req);
    const subject = form.get("subject") ?? "";
    const organisation = form.get("organisation") ?? "";
    const caseId = form.get("case") ?? "";
    const action = form.get("action") ?? "";
    const revoke = url.pathname.endsWith("/revoke");
    const approve = url.pathname.endsWith("/approve-grant");
    const existing = db.prepare("SELECT * FROM access_assignments WHERE subject = ? AND organisation = ? AND case_id = ? AND action = ?").get(subject, organisation, caseId, action);
    const opposite = action === "reviewer" ? "award-approver" : action === "award-approver" ? "reviewer" : "";
    const conflict = !!opposite && !!db.prepare("SELECT 1 FROM access_assignments WHERE subject = ? AND organisation = ? AND case_id = ? AND action = ? AND status IN ('active', 'pending')").get(subject, organisation, caseId, opposite);
    const target = lookup(db, subject);
    const validKind = target && (target.kind === "agent"
      ? ["view-case", "view-timeline", "submit-offer"].includes(action)
      : target.kind === "representative" ? ["view-case", "view-timeline", "submit-offer"].includes(action) : true);
    const valid = person?.kind === "administrator" && person.organisation === organisation &&
      target?.organisation === organisation && !!validKind && caseOrganisationAllowed(db, caseId, organisation, action) &&
      ["view-case", "view-timeline", "edit-case", "approve-case", "sign-case", "submit-offer", "reviewer", "award-approver"].includes(action) &&
      !conflict && (!revoke || !!existing) && (!approve || (existing?.status === "pending" && user !== subject && user !== existing.granted_by)) &&
      (revoke || approve || existing?.status !== "pending");
    const pending = !revoke && !approve && subject === user && ["approve-case", "sign-case", "award-approver"].includes(action);
    const event = revoke ? "revoke" : approve ? "approve-grant" : "grant";
    log(db, user, organisation, subject, caseId, action, event, valid ? (revoke ? "revoked" : approve ? "approved" : pending ? "awaiting-independent-approval" : "accepted") : approve ? "rejected" : "denied", valid ? "" : conflict ? "case-separation-rule" : "invalid-scope-or-administrator");
    if (!valid) {
      response(res, 403, "Denied");
    } else {
      if (revoke || approve) {
        db.prepare("UPDATE access_assignments SET status = ? WHERE subject = ? AND organisation = ? AND case_id = ? AND action = ?").run(revoke ? "revoked" : "active", subject, organisation, caseId, action);
        if (revoke && action === "edit-case") db.prepare("UPDATE queued_case_edits SET result = 'denied-revoked' WHERE subject = ? AND case_id = ? AND result = 'queued'").run(subject, caseId);
      }
      else db.prepare(`INSERT INTO access_assignments VALUES (?, ?, ?, ?, ?, ?)
        ON CONFLICT(subject, organisation, case_id, action) DO UPDATE SET status = excluded.status, granted_by = excluded.granted_by`)
        .run(subject, organisation, caseId, action, pending ? "pending" : "active", user);
      redirect(res);
    }
    return true;
  }
  const portal = /^\/supplier\/cases\/([a-z0-9-]+)$/.exec(url.pathname);
  if (req.method === "GET" && portal) {
    const result = person?.kind === "representative" ? authorization(db, user, portal[1], "view-case") : "no-current-assignment";
    log(db, user, person?.organisation ?? "", user, portal[1], "view-case", "authorization", result === "allowed" ? "allowed" : "denied", result);
    const resource = db.prepare("SELECT private_content FROM access_case_resources WHERE case_id = ?").get(portal[1]);
    response(res, result === "allowed" ? 200 : 403, result === "allowed" ? escape(resource?.private_content ?? "Synthetic tender") : "Denied");
    return true;
  }
  const casePath = /^\/cases\/([A-Za-z0-9-]+)(\/approve|\/edit)?$/.exec(url.pathname);
  const workspaceCase = casePath && db.prepare(`SELECT c.need FROM cases c JOIN access_case_resources r ON r.case_id = c.reference
    WHERE c.reference = ? AND r.workspace = 1`).get(casePath[1]);
  if (req.method === "GET" && casePath && !casePath[2] && workspaceCase) {
    const caseId = casePath[1];
    const result = authorization(db, user, caseId, "view-case");
    if (result !== "allowed") {
      response(res, 403, "Denied");
      return true;
    }
    const version = db.prepare("SELECT * FROM versions WHERE case_reference = ? ORDER BY number DESC LIMIT 1").get(caseId);
    const path = `/cases/${encodeURIComponent(caseId)}`;
    response(res, 200, `<!doctype html><html lang="en"><title>Case</title><h1>${escape(workspaceCase.need)}</h1>
      <p>Version: ${escape(version?.id)} — quantity: ${escape(version?.quantity)}</p>
      ${authorization(db, user, caseId, "edit-case") === "allowed" ? `
      <form method="post" action="${path}/edit"><input type="hidden" name="version" value="${escape(version?.id)}">
      <label>Quantity <input type="number" min="1" name="quantity" required></label><button>Edit</button></form>
      <form method="post" action="/access/queue"><input type="hidden" name="version" value="${escape(version?.id)}"><input type="hidden" name="case" value="${escape(caseId)}">
      <label>Queued quantity <input type="number" min="1" name="quantity" required></label><button>Queue edit</button></form>` : ""}
      ${authorization(db, user, caseId, "approve-case") === "allowed" ? `<form method="post" action="${path}/approve"><input type="hidden" name="version" value="${escape(version?.id)}"><button>Approve</button></form>` : ""}</html>`);
    return true;
  }
  if (req.method === "POST" && casePath?.[2] === "/approve" && workspaceCase) {
      const form = await values(req);
      const caseId = casePath[1];
      const result = authorization(db, user, caseId, "approve-case");
      if (result !== "allowed") {
        log(db, user, person?.organisation ?? "", user, caseId, "approve-case", "authorization", "denied", result);
        response(res, 403, "Denied");
        return true;
      }
      const version = db.prepare("SELECT * FROM versions WHERE case_reference = ? ORDER BY number DESC LIMIT 1").get(caseId);
      if (!version || form.get("version") !== version.id || db.prepare("SELECT 1 FROM approvals WHERE version_id = ?").get(String(version.id))) {
        response(res, 409, "Invalid or stale approval");
        return true;
      }
      db.prepare("INSERT INTO approvals VALUES (?, ?, 'human', 1, ?)").run(String(version.id), user, new Date().toISOString());
      log(db, user, person!.organisation, user, caseId, "approve-case", "completed-case-approval", "retained");
      redirect(res);
      return true;
  }
  if (req.method === "GET" && url.pathname === "/access/audit") {
    if (person?.kind !== "administrator") response(res, 403, "Denied");
    else {
      const events = db.prepare(`SELECT e.*, p.kind AS actor_kind FROM access_events e
        LEFT JOIN access_people p ON p.identity = e.actor WHERE e.organisation = ? ORDER BY e.id`).all(person.organisation);
      const queue = db.prepare("SELECT q.* FROM queued_case_edits q JOIN access_assignments a ON a.subject = q.subject AND a.case_id = q.case_id AND a.action = 'edit-case' WHERE a.organisation = ? ORDER BY q.id").all(person.organisation);
      res.writeHead(200, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" });
      res.end(JSON.stringify({ events, queue }));
    }
    return true;
  }
  const caseEdit = casePath?.[2] === "/edit" && workspaceCase ? casePath : null;
  if (req.method === "POST" && (caseEdit || url.pathname === "/access/queue" || url.pathname === "/access/release")) {
    const form = await values(req);
    const release = url.pathname === "/access/release";
    const queued = release ? db.prepare("SELECT * FROM queued_case_edits WHERE id = ? AND subject = ?").get(form.get("id") ?? "", user) : undefined;
    const caseId = caseEdit?.[1] ?? (release ? String(queued?.case_id ?? "") : form.get("case") ?? "");
    const result = authorization(db, user, caseId, "edit-case");
    if (result !== "allowed" || (release && (!queued || queued.result !== "queued"))) {
      if (queued && queued.result === "queued") db.prepare("UPDATE queued_case_edits SET result = ? WHERE id = ?").run(result === "revoked" ? "denied-revoked" : "denied", Number(queued.id));
      log(db, user, person?.organisation ?? "", user, caseId, "edit-case", "authorization", "denied", result);
      response(res, 403, result === "revoked" ? "denied-revoked" : "Denied");
      return true;
    }
    const versionId = release ? String(queued!.version_id) : form.get("version") ?? "";
    const quantity = Number(release ? queued!.quantity : form.get("quantity"));
    const version = db.prepare("SELECT * FROM versions WHERE case_reference = ? ORDER BY number DESC LIMIT 1").get(caseId);
    if (!version || version.id !== versionId || !Number.isSafeInteger(quantity) || quantity < 1) {
      response(res, 409, "Invalid or stale case edit");
      return true;
    }
    if (url.pathname === "/access/queue") {
      db.prepare("INSERT INTO queued_case_edits (subject, case_id, version_id, quantity, result, commit_state) VALUES (?, ?, ?, ?, 'queued', 'not-applied')").run(user, caseId, versionId, quantity);
    } else {
      const number = Number(version.number) + 1;
      db.prepare("INSERT INTO versions VALUES (?, ?, ?, ?, ?, ?, ?)").run(requirementVersionId(db, caseId, number), caseId, number, quantity, user, versionId, new Date().toISOString());
      if (release) db.prepare("UPDATE queued_case_edits SET result = 'allowed', commit_state = 'applied' WHERE id = ?").run(Number(queued!.id));
      log(db, user, person!.organisation, user, caseId, "edit-case", "completed-case-edit", "retained");
    }
    redirect(res);
    return true;
  }
  return false;
}
