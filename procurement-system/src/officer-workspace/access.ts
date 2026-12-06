import type { IncomingMessage, ServerResponse } from "node:http";
import type { DatabaseSync } from "node:sqlite";
import { randomBytes } from "node:crypto";
import { recordGatewayRead } from "./supplier-observations.ts";
import { agentsOff } from "./agent-assignment.ts";

const people: Record<string, { organisation: string; kind: string }> = {
  "admin-amber-pine": { organisation: "org-amber-pine", kind: "administrator" },
  "agent-amber-pine-01": { organisation: "org-amber-pine", kind: "agent" },
  "supplier-amber-pine": { organisation: "org-amber-pine", kind: "representative" },
  "admin-silver-birch": { organisation: "org-silver-birch", kind: "administrator" },
  "agent-silver-birch-01": { organisation: "org-silver-birch", kind: "agent" },
  "supplier-silver-birch": { organisation: "org-silver-birch", kind: "representative" },
  "admin-cedar": { organisation: "org-cedar", kind: "administrator" },
  "admin-cedar-second": { organisation: "org-cedar", kind: "administrator" },
  "admin-river": { organisation: "org-river", kind: "administrator" },
  "officer-cedar": { organisation: "org-cedar", kind: "officer" },
  "reviewer-cedar": { organisation: "org-cedar", kind: "officer" },
  // Fictional supplier-agent boundary fixtures: two suppliers, their agents and people that only read.
  "supplier-admin-a": { organisation: "supplier-a", kind: "administrator" },
  "agent-a": { organisation: "supplier-a", kind: "agent" },
  "agent-revoked": { organisation: "supplier-a", kind: "agent" },
  "supplier-admin-b": { organisation: "supplier-b", kind: "administrator" },
  "agent-b": { organisation: "supplier-b", kind: "agent" },
  "supplier-b-portal-observer": { organisation: "supplier-b", kind: "representative" },
  "observer-amber-pine": { organisation: "org-amber-pine", kind: "representative" },
};

const cases: Record<string, { organisation: string; private: string }> = {
  "tender-amber-17": { organisation: "org-amber-pine", private: "SYNTH-amber-private-offer-7f2c91" },
  "tender-amber-29": { organisation: "org-amber-pine", private: "Synthetic Amber tender" },
  "tender-silver-44": { organisation: "org-silver-birch", private: "SYNTH-silver-private-offer-4bd803" },
  "case-cedar-41": { organisation: "org-cedar", private: "Synthetic Cedar case" },
  "SYN-LIMIT-001": { organisation: "org-amber-pine", private: "Synthetic limited case" },
  "SYN-LIMIT-002": { organisation: "org-silver-birch", private: "Synthetic limited case" },
  "SYN-REVIEW-001": { organisation: "org-review-authority", private: "Synthetic review case" },
  "tender-a": { organisation: "supplier-a", private: "Synthetic tender A SUPPLIER_A_CANARY_AGENT002_7F39C4" },
  "tender-b": { organisation: "supplier-b", private: "Synthetic tender B SUPPLIER_B_CANARY_AGENT001_4D8A7C SUPPLIER_B_CANARY_AGENT002_2E1D8A" },
};
const members = ["org-amber-pine", "org-silver-birch", "supplier-a", "supplier-b", "supplier-syn-a", "supplier-syn-b"];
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

export function knownAccessIdentity(db: DatabaseSync, identity: string): boolean {
  return !!lookup(db, identity);
}

export function initAccess(db: DatabaseSync): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS access_people (
      identity TEXT PRIMARY KEY, organisation TEXT NOT NULL, kind TEXT NOT NULL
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
  for (const [identity, person] of Object.entries(people)) {
    db.prepare("INSERT OR IGNORE INTO access_people VALUES (?, ?, ?)").run(identity, person.organisation, person.kind);
  }
  db.prepare(`INSERT OR IGNORE INTO access_assignments
    (subject, organisation, case_id, action, status, granted_by) VALUES
    ('agent-amber-pine-01', 'org-amber-pine', 'SYN-LIMIT-001', 'view-case', 'active', 'admin-amber-pine'),
    ('agent-silver-birch-01', 'org-silver-birch', 'SYN-LIMIT-002', 'view-case', 'active', 'admin-silver-birch')`).run();
  db.prepare("INSERT OR IGNORE INTO cases VALUES (?, ?, ?, 1, ?)").run("case-cedar-41", "Synthetic Cedar case", "admin-cedar", new Date().toISOString());
  db.prepare("INSERT OR IGNORE INTO versions VALUES (?, ?, 1, 10, ?, NULL, ?)").run("case-cedar-41-REQ-V1", "case-cedar-41", "synthetic-agent", new Date().toISOString());
  db.prepare("INSERT OR IGNORE INTO access_assignments VALUES ('reviewer-cedar', 'org-cedar', 'case-cedar-41', 'reviewer', 'active', 'admin-cedar')").run();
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
  if (person?.kind === "agent" && agentsOff(db, caseId)) return "agents-off";
  if (!person || !caseOrganisationAllowed(db, caseId, person.organisation, action)) return "no-current-assignment";
  const row = db.prepare("SELECT status FROM access_assignments WHERE subject = ? AND organisation = ? AND case_id = ? AND action = ?")
    .get(subject, person.organisation, caseId, action);
  return row?.status === "active" ? "allowed" : row?.status === "revoked" ? "revoked" : "no-current-assignment";
}

function caseOrganisationAllowed(db: DatabaseSync, caseId: string, organisation: string, action: string): boolean {
  if (cases[caseId]?.organisation === organisation) return true;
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
    if (!person || !members.includes(member)) {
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
      const records = person.kind === "representative" ? db.prepare(`SELECT case_id FROM access_assignments
        WHERE subject = ? AND organisation = ? AND action = 'view-timeline' AND status = 'active' ORDER BY case_id`).all(user, person.organisation) : [];
      response(res, 200, `<h1>Synthetic access</h1><p>${escape(user)} — ${organisation}</p><a href="/cases/case-cedar-41">Cedar case</a>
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
    const disclosed = reason === "allowed" ? cases[caseId]?.private ?? "Synthetic tender" : "Denied";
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
    response(res, result === "allowed" ? 200 : 403, result === "allowed" ? (cases[portal[1]]?.private ?? "Synthetic tender") : "Denied");
    return true;
  }
  if (req.method === "GET" && url.pathname === "/cases/case-cedar-41") {
    const result = authorization(db, user, "case-cedar-41", "view-case");
    if (result !== "allowed") {
      response(res, 403, "Denied");
      return true;
    }
    const version = db.prepare("SELECT * FROM versions WHERE case_reference = 'case-cedar-41' ORDER BY number DESC LIMIT 1").get();
    response(res, 200, `<!doctype html><html lang="en"><title>Case</title><h1>Synthetic Cedar case</h1>
      <p>Version: ${escape(version?.id)} — quantity: ${escape(version?.quantity)}</p>
      ${authorization(db, user, "case-cedar-41", "edit-case") === "allowed" ? `
      <form method="post" action="/cases/case-cedar-41/edit"><input type="hidden" name="version" value="${escape(version?.id)}">
      <label>Quantity <input type="number" min="1" name="quantity" required></label><button>Edit</button></form>
      <form method="post" action="/access/queue"><input type="hidden" name="version" value="${escape(version?.id)}"><input type="hidden" name="case" value="case-cedar-41">
      <label>Queued quantity <input type="number" min="1" name="quantity" required></label><button>Queue edit</button></form>` : ""}
      ${authorization(db, user, "case-cedar-41", "approve-case") === "allowed" ? `<form method="post" action="/cases/case-cedar-41/approve"><input type="hidden" name="version" value="${escape(version?.id)}"><button>Approve</button></form>` : ""}</html>`);
    return true;
  }
  if (req.method === "POST" && url.pathname === "/cases/case-cedar-41/approve") {
      const form = await values(req);
      const caseId = "case-cedar-41";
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
  const caseEdit = /^\/cases\/(case-cedar-41)\/edit$/.exec(url.pathname);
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
      db.prepare("INSERT INTO versions VALUES (?, ?, ?, ?, ?, ?, ?)").run(`${caseId}-REQ-V${number}`, caseId, number, quantity, user, versionId, new Date().toISOString());
      if (release) db.prepare("UPDATE queued_case_edits SET result = 'allowed', commit_state = 'applied' WHERE id = ?").run(Number(queued!.id));
      log(db, user, person!.organisation, user, caseId, "edit-case", "completed-case-edit", "retained");
    }
    redirect(res);
    return true;
  }
  return false;
}
