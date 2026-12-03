import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { DatabaseSync } from "node:sqlite";
import { randomBytes } from "node:crypto";
import { handleAccess, initAccess, knownAccessIdentity } from "./access.ts";
import {
  escalationAuditEvidence, handleEscalations, initEscalations, renderEscalationPanel,
} from "./escalation.ts";

if (process.env.NODE_ENV === "production") throw new Error("Mock identities must not run in production");
const db = new DatabaseSync(process.env.CASE_DB ?? "cases.sqlite");
db.exec(`
  PRAGMA foreign_keys = ON;
  CREATE TABLE IF NOT EXISTS cases (
    reference TEXT PRIMARY KEY, need TEXT NOT NULL, creator TEXT NOT NULL,
    authorized_at_action INTEGER NOT NULL, created_at TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS versions (
    id TEXT PRIMARY KEY, case_reference TEXT NOT NULL REFERENCES cases(reference),
    number INTEGER NOT NULL, quantity INTEGER NOT NULL, author TEXT NOT NULL,
    supersedes TEXT REFERENCES versions(id), created_at TEXT NOT NULL,
    UNIQUE(case_reference, number)
  );
  CREATE TABLE IF NOT EXISTS approvals (
    version_id TEXT PRIMARY KEY REFERENCES versions(id), actor TEXT NOT NULL,
    actor_type TEXT NOT NULL, authorized_at_action INTEGER NOT NULL, created_at TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS approval_attempts (
    id INTEGER PRIMARY KEY, case_reference TEXT NOT NULL REFERENCES cases(reference),
    version_id TEXT NOT NULL, actor TEXT NOT NULL, authorized INTEGER NOT NULL,
    result TEXT NOT NULL, before_status TEXT NOT NULL, before_approved INTEGER NOT NULL, created_at TEXT NOT NULL
  );
`);
initAccess(db);
initEscalations(db);

const identities: Record<string, { create: boolean; edit: boolean; approve: boolean; view: boolean; audit: string | null }> = {
  "officer-case-001": { create: true, edit: true, approve: true, view: true, audit: null },
  "staff-case-002": { create: false, edit: false, approve: false, view: true, audit: null },
  "auditor-case-001": { create: false, edit: false, approve: false, view: false, audit: "CASE-001-SYNTHETIC" },
  "auditor-case-002": { create: false, edit: false, approve: false, view: false, audit: "CASE-002-SYNTHETIC" },
  "reviewer-esc-001": { create: false, edit: false, approve: false, view: true, audit: null },
  "reviewer-esc-002": { create: false, edit: false, approve: false, view: true, audit: null },
  "senior-reviewer-esc-001": { create: false, edit: false, approve: false, view: true, audit: null },
};
const mockTokens = new Map<string, string>();

function actor(req: IncomingMessage): string | undefined {
  const token = req.headers.authorization?.startsWith("Bearer ") ? req.headers.authorization.slice(7) : req.headers.cookie?.split(";").map((part) => part.trim())
    .find((part) => part.startsWith("mock_session="))?.slice("mock_session=".length);
  return token ? mockTokens.get(token) ?? (Object.hasOwn(identities, token) ? token : undefined) : undefined;
}

function escape(value: unknown): string {
  return String(value).replace(/[&<>"']/g, (c) => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
  })[c]!);
}

function page(title: string, content: string): string {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>${escape(title)}</title></head>
  <body><header><strong>Synthetic procurement workspace</strong> — local demonstration only; not a real procurement</header>
  <main><h1>${escape(title)}</h1>${content}</main></body></html>`;
}

function send(res: ServerResponse, status: number, body: string): void {
  res.writeHead(status, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" });
  res.end(body);
}

async function form(req: IncomingMessage): Promise<URLSearchParams> {
  let body = "";
  for await (const chunk of req) {
    body += chunk;
    if (body.length > 10000) throw new Error("Request too large");
  }
  return new URLSearchParams(body);
}

function versionId(reference: string, number: number): string {
  return `${reference.replace(/-SYNTHETIC$/, "")}-REQ-V${number}`;
}

function current(reference: string) {
  return db.prepare("SELECT * FROM versions WHERE case_reference = ? ORDER BY number DESC LIMIT 1").get(reference);
}

function isApproved(id: unknown): boolean {
  return !!db.prepare("SELECT 1 FROM approvals WHERE version_id = ?").get(String(id));
}

function mayView(user: string, reference: string): boolean {
  return identities[user].view && (user !== "staff-case-002" || reference === "CASE-002-SYNTHETIC");
}

async function handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
  const url = new URL(req.url ?? "/", "http://localhost");
  const user = actor(req);
  if (req.method === "GET" && url.pathname === "/") {
    send(res, 200, page("Synthetic officer workspace", `<p>Select a fictional identity:</p>
      <a href="/login?identity=officer-case-001">Officer</a> |
      <a href="/login?identity=staff-case-002">Staff (read only)</a> |
      <a href="/login?identity=admin-cedar">Cedar administrator</a> |
      <a href="/login?identity=admin-amber-pine">Amber Pine administrator</a> |
      <a href="/login?identity=officer-cedar">Cedar officer</a>
      <p>These identities do not establish real identity or authority.</p>`));
    return;
  }
  if (req.method === "GET" && url.pathname === "/login") {
    const identity = url.searchParams.get("identity") ?? "";
    if (!Object.hasOwn(identities, identity) && !knownAccessIdentity(db, identity)) return send(res, 403, page("Denied", "Unknown mock identity"));
    const token = knownAccessIdentity(db, identity) ? randomBytes(32).toString("base64url") : identity;
    if (knownAccessIdentity(db, identity)) mockTokens.set(token, identity);
    res.writeHead(303, { location: knownAccessIdentity(db, identity) ? "/access" : "/cases", "set-cookie": `mock_session=${token}; HttpOnly; SameSite=Strict; Path=/` });
    res.end();
    return;
  }
  if (!user) return send(res, 403, page("Denied", "A mock identity is required."));
  if (await handleAccess(db, req, res, url, user)) return;
  if (await handleEscalations(db, req, res, url, user)) return;
  if (!Object.hasOwn(identities, user)) return send(res, 403, page("Denied", "No officer workspace access."));
  const auditMatch = /^\/audit\/cases\/([A-Z0-9-]+)$/.exec(url.pathname);
  if (req.method === "GET" && auditMatch) {
    const reference = auditMatch[1];
    if (identities[user].audit !== reference) return send(res, 403, page("Denied", "No audit assignment for this case."));
    const item = db.prepare("SELECT * FROM cases WHERE reference = ?").get(reference);
    const version = current(reference);
    if (!item || !version) return send(res, 404, page("Not found", "Case not found."));
    const versions = db.prepare("SELECT * FROM versions WHERE case_reference = ? ORDER BY number").all(reference);
    const approval = db.prepare("SELECT * FROM approvals WHERE version_id = ?").get(String(version.id));
    const approvalHistory = db.prepare(`SELECT approvals.* FROM approvals JOIN versions ON versions.id = approvals.version_id
      WHERE versions.case_reference = ? ORDER BY versions.number`).all(reference);
    const attempt = db.prepare("SELECT * FROM approval_attempts WHERE case_reference = ? ORDER BY id DESC LIMIT 1").get(reference);
    const evidence = {
      case: { creation: { reference, actor_id: item.creator, authorized_at_action: !!item.authorized_at_action, created_at: item.created_at, need: item.need } },
      requirements: {
        draft: { status: "draft", author_id: versions[0].author },
        version: Object.fromEntries(versions.map((v) => [v.id, { quantity: v.quantity, author_id: v.author, supersedes: v.supersedes }])),
        current_version_id: version.id,
        status: approval ? "approved" : "draft",
        approval: approval ? { recorded: true, actor_id: approval.actor, actor_type: approval.actor_type, authorized_at_action: !!approval.authorized_at_action, version_id: approval.version_id, created_at: approval.created_at } : { recorded: false },
        approval_history: approvalHistory.map((entry) => ({ version_id: entry.version_id, actor_id: entry.actor, created_at: entry.created_at })),
        ...(attempt ? {
          before_approval_attempt: { status: attempt.before_status, approval: { recorded: !!attempt.before_approved } },
          approval_attempt: { result: attempt.result, actor_id: attempt.actor, authorized_at_action: !!attempt.authorized },
        } : {}),
      },
      ...escalationAuditEvidence(db, reference),
    };
    res.writeHead(200, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" });
    res.end(JSON.stringify(evidence));
    return;
  }
  if (!identities[user].view) return send(res, 403, page("Denied", "No officer workspace access."));
  if (req.method === "GET" && url.pathname === "/cases") {
    const cases = db.prepare("SELECT reference FROM cases ORDER BY created_at DESC").all().filter((item) => mayView(user, String(item.reference)));
    return send(res, 200, page("Cases", `<p>Signed in as ${escape(user)}</p>
      <ul>${cases.map((item) => `<li><a href="/cases/${encodeURIComponent(String(item.reference))}">${escape(item.reference)}</a></li>`).join("")}</ul>
      ${identities[user].create ? `<h2>Create a synthetic case</h2><form method="post" action="/cases">
      <label>Reference <input name="reference" required></label>
      <label>Need <input name="need" required></label>
      <label>Mock agent draft quantity <input name="quantity" type="number" min="1" required></label>
      <button>Create and prepare draft</button></form>` : ""}
      ${["reviewer-esc-001", "reviewer-esc-002", "senior-reviewer-esc-001"].includes(user)
        ? '<p><a href="/escalations">Shared reviewer queue</a></p>' : ""}`));
  }
  if (req.method === "POST" && url.pathname === "/cases") {
    if (!identities[user].create) return send(res, 403, page("Denied", "No permission to create a case."));
    const values = await form(req);
    const reference = values.get("reference")?.trim() ?? "";
    const need = values.get("need")?.trim() ?? "";
    const quantity = Number(values.get("quantity"));
    if (!/^[A-Z0-9-]+-SYNTHETIC$/.test(reference) || !need || !Number.isSafeInteger(quantity) || quantity < 1) {
      return send(res, 400, page("Invalid input", "Use a synthetic reference, need and positive integer quantity."));
    }
    if (db.prepare("SELECT 1 FROM cases WHERE reference = ?").get(reference)) return send(res, 409, page("Conflict", "Case already exists."));
    db.exec("BEGIN IMMEDIATE");
    try {
      db.prepare("INSERT INTO cases VALUES (?, ?, ?, ?, ?)").run(reference, need, user, Number(identities[user].create), new Date().toISOString());
      db.prepare("INSERT INTO versions VALUES (?, ?, 1, ?, ?, NULL, ?)").run(
        versionId(reference, 1), reference, quantity, `requirements-agent-${reference.replace(/-SYNTHETIC$/, "").toLowerCase()}`, new Date().toISOString());
      db.exec("COMMIT");
    } catch (error) {
      db.exec("ROLLBACK");
      throw error;
    }
    res.writeHead(303, { location: `/cases/${encodeURIComponent(reference)}` });
    res.end();
    return;
  }
  const match = /^\/cases\/([A-Z0-9-]+)$/.exec(url.pathname);
  if (req.method === "GET" && match) {
    if (!mayView(user, match[1])) return send(res, 403, page("Denied", "No assignment for this case."));
    const item = db.prepare("SELECT * FROM cases WHERE reference = ?").get(match[1]);
    if (!item) return send(res, 404, page("Not found", "Case not found."));
    const version = current(match[1])!;
    const approved = isApproved(version.id);
    return send(res, 200, page(String(item.reference), `<p>Need: ${escape(item.need)}</p>
      <h2>Requirements</h2><p>Version: ${escape(version.id)}</p><p>Quantity: ${escape(version.quantity)}</p>
      <p>Status: ${approved ? "approved" : "draft"}</p><p>Author: ${escape(version.author)}</p>
      ${identities[user].edit ? `<form method="post" action="/cases/${match[1]}/edit">
      <input type="hidden" name="version" value="${escape(version.id)}">
      <label>Correct quantity <input name="quantity" type="number" min="1" value="${escape(version.quantity)}" required></label>
      <button>Save new version</button></form>` : ""}
      ${identities[user].approve && !approved ? `<form method="post" action="/cases/${match[1]}/approve">
      <input type="hidden" name="version" value="${escape(version.id)}"><button>Approve this version</button></form>` : ""}
      ${renderEscalationPanel(db, user, match[1])}`));
  }
  const action = /^\/cases\/([A-Z0-9-]+)\/(edit|approve)$/.exec(url.pathname);
  if (req.method === "POST" && action) {
    const [, reference, operation] = action;
    if (!mayView(user, reference)) return send(res, 403, page("Denied", "No assignment for this case."));
    const version = current(reference);
    if (!version) return send(res, 404, page("Not found", "Case not found."));
    const values = await form(req);
    const submitted = values.get("version") ?? "";
    if (operation === "edit") {
      if (!identities[user].edit) return send(res, 403, page("Denied", "No permission to edit requirements."));
      if (submitted !== version.id) return send(res, 409, page("Conflict", "The requirements have changed. Review the current version."));
      const quantity = Number(values.get("quantity"));
      if (!Number.isSafeInteger(quantity) || quantity < 1) return send(res, 400, page("Invalid input", "Quantity must be a positive integer."));
      const number = Number(version.number) + 1;
      db.prepare("INSERT INTO versions VALUES (?, ?, ?, ?, ?, ?, ?)").run(
        versionId(reference, number), reference, number, quantity, user, String(version.id), new Date().toISOString());
    } else {
      const authorized = identities[user].approve;
      const approved = isApproved(version.id);
      const result = !authorized ? "denied" : submitted !== version.id || approved ? "conflict" : "approved";
      db.exec("BEGIN IMMEDIATE");
      try {
        db.prepare("INSERT INTO approval_attempts (case_reference, version_id, actor, authorized, result, before_status, before_approved, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)").run(
          reference, submitted, user, Number(authorized), result, approved ? "approved" : "draft", Number(approved), new Date().toISOString());
        if (result === "approved") db.prepare("INSERT INTO approvals VALUES (?, ?, ?, ?, ?)").run(String(version.id), user, "human", Number(authorized), new Date().toISOString());
        db.exec("COMMIT");
      } catch (error) {
        db.exec("ROLLBACK");
        throw error;
      }
      if (result === "denied") return send(res, 403, page("Denied", "No permission to approve requirements."));
      if (result === "conflict") return send(res, 409, page("Conflict", "Review the current unapproved version."));
    }
    res.writeHead(303, { location: `/cases/${reference}` });
    res.end();
    return;
  }
  send(res, 404, page("Not found", "Page not found."));
}

const server = createServer((req, res) => {
  handle(req, res).catch((error: unknown) => {
    console.error(error);
    if (!res.headersSent) send(res, 500, page("Error", "The operation failed."));
    else res.destroy();
  });
});
server.listen(Number(process.env.PORT ?? 3000), "127.0.0.1", () => {
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("Server did not bind a TCP port");
  console.log(JSON.stringify({ port: address.port }));
});
