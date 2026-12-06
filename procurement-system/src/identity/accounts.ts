import { createHash, randomBytes } from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";
import type { DatabaseSync } from "node:sqlite";
import { isGuid, PRIVILEGED_ROLES, type EntraConfig, type EntraRole } from "./config.ts";
import { cookieValue, safeReturnTo, TRANSACTION_COOKIE, type SignInFailure, type VerifiedSignIn } from "./oidc.ts";

export const SESSION_COOKIE = "__Host-procurement_session";
export const PLATFORM_ADMINS = ["platform-admin-001", "platform-admin-002"] as const;

export type Session = { oid: string; principal: string; role: EntraRole; idHash: string };
// The application decides which Entra app role a principal needs; scoping to an institution or supplier stays in the app.
export type PrincipalDirectory = (db: DatabaseSync, principal: string) => { role: EntraRole; landing: string } | undefined;

export function initAuth(db: DatabaseSync): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS auth_accounts (
      oid TEXT PRIMARY KEY, principal TEXT NOT NULL, role TEXT NOT NULL,
      status TEXT NOT NULL CHECK (status IN ('active', 'disabled')), created_by TEXT NOT NULL,
      created_at TEXT NOT NULL, updated_at TEXT NOT NULL, first_sign_in_at TEXT, last_sign_in_at TEXT
    );
    CREATE UNIQUE INDEX IF NOT EXISTS auth_accounts_active_principal ON auth_accounts(principal) WHERE status = 'active';
    CREATE TABLE IF NOT EXISTS auth_sessions (
      id_hash TEXT PRIMARY KEY, oid TEXT NOT NULL, principal TEXT NOT NULL, role TEXT NOT NULL,
      mfa INTEGER NOT NULL, created_at TEXT NOT NULL, last_seen_at TEXT NOT NULL, expires_at TEXT NOT NULL, revoked_at TEXT
    );
    CREATE TABLE IF NOT EXISTS auth_events (
      id INTEGER PRIMARY KEY, occurred_at TEXT NOT NULL, event TEXT NOT NULL, actor TEXT NOT NULL,
      subject_oid TEXT, principal TEXT, result TEXT NOT NULL, reason TEXT NOT NULL
    );
  `);
}

function audit(db: DatabaseSync, event: string, actor: string, subjectOid: string | null, principal: string | null, result: string, reason: string) {
  db.prepare("INSERT INTO auth_events (occurred_at, event, actor, subject_oid, principal, result, reason) VALUES (?, ?, ?, ?, ?, ?, ?)")
    .run(new Date().toISOString(), event, actor, subjectOid, principal, result, reason.slice(0, 200));
}

const hash = (value: string) => createHash("sha256").update(value).digest("hex");

function escape(value: unknown): string {
  return String(value).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
}

function page(res: ServerResponse, status: number, title: string, content: string, headers: Record<string, string | string[]> = {}) {
  res.writeHead(status, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store", ...headers });
  res.end(`<!doctype html><html lang="en"><head><meta charset="utf-8"><title>${escape(title)}</title></head>
  <body><header><strong>Synthetic procurement workspace</strong> — synthetic data only; not a real procurement</header>
  <main><h1>${escape(title)}</h1>${content}</main></body></html>`);
}

const clearTransaction = `${TRANSACTION_COOKIE}=; Secure; HttpOnly; SameSite=Lax; Path=/; Max-Age=0`;
const clearSession = `${SESSION_COOKIE}=; Secure; HttpOnly; SameSite=Lax; Path=/; Max-Age=0`;
// One message for every refusal so the response never reveals whether an account exists or why it was refused.
const REFUSED = "<p>Sign-in was not completed. If you need access, ask your platform administrator.</p><p><a href=\"/\">Back</a></p>";

export function resolveSession(db: DatabaseSync, req: IncomingMessage, config: EntraConfig, directory: PrincipalDirectory): Session | undefined {
  const raw = cookieValue(req, SESSION_COOKIE);
  if (!raw || raw.length > 100) return undefined;
  const idHash = hash(raw);
  const row = db.prepare(`SELECT s.oid, s.principal, s.role, s.last_seen_at, s.expires_at, s.revoked_at, a.status, a.principal AS bound
    FROM auth_sessions s LEFT JOIN auth_accounts a ON a.oid = s.oid WHERE s.id_hash = ?`).get(idHash);
  if (!row || row.revoked_at || row.status !== "active" || row.bound !== row.principal) return undefined;
  const now = Date.now();
  if (Date.parse(String(row.expires_at)) <= now || Date.parse(String(row.last_seen_at)) + config.sessionIdleSeconds * 1000 <= now) return undefined;
  if (directory(db, String(row.principal))?.role !== row.role) return undefined;
  if (now - Date.parse(String(row.last_seen_at)) > 60_000) {
    db.prepare("UPDATE auth_sessions SET last_seen_at = ? WHERE id_hash = ?").run(new Date(now).toISOString(), idHash);
  }
  return { oid: String(row.oid), principal: String(row.principal), role: row.role as EntraRole, idHash };
}

export function completeSignIn(
  db: DatabaseSync, res: ServerResponse, config: EntraConfig, directory: PrincipalDirectory, outcome: VerifiedSignIn | SignInFailure,
): void {
  if ("failure" in outcome) {
    audit(db, "sign-in", "entra", null, null, "refused", `${outcome.failure}: ${outcome.reason}`);
    return page(res, outcome.failure === "transaction" ? 400 : 401, "Sign-in failed", REFUSED, { "set-cookie": clearTransaction });
  }
  let account = db.prepare("SELECT principal, role, status FROM auth_accounts WHERE oid = ?").get(outcome.oid);
  const now = new Date().toISOString();
  if (!account && config.bootstrapPlatformAdminOid === outcome.oid &&
    !db.prepare("SELECT 1 FROM auth_accounts WHERE role = 'Platform.Administrator'").get()) {
    db.prepare("INSERT INTO auth_accounts (oid, principal, role, status, created_by, created_at, updated_at) VALUES (?, ?, ?, 'active', 'bootstrap', ?, ?)")
      .run(outcome.oid, PLATFORM_ADMINS[0], "Platform.Administrator", now, now);
    audit(db, "account-bootstrapped", "bootstrap", outcome.oid, PLATFORM_ADMINS[0], "created", "first platform administrator from ENTRA_BOOTSTRAP_PLATFORM_ADMIN_OID");
    account = db.prepare("SELECT principal, role, status FROM auth_accounts WHERE oid = ?").get(outcome.oid);
  }
  const refuse = (reason: string, principal: string | null = null) => {
    audit(db, "sign-in", outcome.oid, outcome.oid, principal, "refused", reason);
    page(res, 403, "Sign-in failed", REFUSED, { "set-cookie": clearTransaction });
  };
  if (!account) return refuse("no account is bound to this object id");
  const principal = String(account.principal);
  const role = String(account.role) as EntraRole;
  if (account.status !== "active") return refuse("account disabled", principal);
  const entry = directory(db, principal);
  if (!entry || entry.role !== role) return refuse("bound principal no longer maps to the recorded role", principal);
  if (!outcome.roles.includes(role)) return refuse(`token lacks the ${role} app role`, principal);
  if (PRIVILEGED_ROLES.includes(role) && config.privilegedMfa === "require-amr" && !outcome.mfa) {
    return refuse("privileged role signed in without a multifactor amr claim", principal);
  }
  const id = randomBytes(32).toString("base64url");
  db.prepare("INSERT INTO auth_sessions (id_hash, oid, principal, role, mfa, created_at, last_seen_at, expires_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)")
    .run(hash(id), outcome.oid, principal, role, Number(outcome.mfa), now, now, new Date(Date.now() + config.sessionMaxAgeSeconds * 1000).toISOString());
  db.prepare("UPDATE auth_accounts SET first_sign_in_at = COALESCE(first_sign_in_at, ?), last_sign_in_at = ? WHERE oid = ?").run(now, now, outcome.oid);
  audit(db, "sign-in", outcome.oid, outcome.oid, principal, "succeeded", `role ${role}${outcome.mfa ? " with mfa" : ""}`);
  res.writeHead(303, {
    location: outcome.returnTo !== "/" ? outcome.returnTo : entry.landing, "cache-control": "no-store",
    "set-cookie": [clearTransaction, `${SESSION_COOKIE}=${id}; Secure; HttpOnly; SameSite=Lax; Path=/; Max-Age=${config.sessionMaxAgeSeconds}`],
  });
  res.end();
}

export function signOut(db: DatabaseSync, res: ServerResponse, session: Session | undefined): void {
  if (session) {
    db.prepare("UPDATE auth_sessions SET revoked_at = ? WHERE id_hash = ? AND revoked_at IS NULL").run(new Date().toISOString(), session.idHash);
    audit(db, "sign-out", session.oid, session.oid, session.principal, "succeeded", "user signed out");
  }
  page(res, 200, "Signed out", "<p>You have signed out of this workspace.</p><p><a href=\"/\">Sign in again</a></p>", { "set-cookie": clearSession });
}

export function signInPage(res: ServerResponse, session: Session | undefined, landing: string | undefined): void {
  if (session) {
    return page(res, 200, "Synthetic procurement workspace", `<p>Signed in as ${escape(session.principal)} (${escape(session.role)}).</p>
      <p><a href="${escape(landing ?? "/")}">Open your workspace</a></p>
      <form method="post" action="/auth/logout"><button>Sign out</button></form>`);
  }
  page(res, 200, "Synthetic procurement workspace", `<p><a href="/auth/login">Sign in with Microsoft</a></p>
    <p>Only accounts provisioned by a platform administrator can use this workspace.</p>`);
}

async function readForm(req: IncomingMessage): Promise<URLSearchParams> {
  let body = "";
  for await (const chunk of req) {
    body += chunk;
    if (body.length > 4000) throw new Error("Request too large");
  }
  return new URLSearchParams(body);
}

// Platform administrators manage sign-in bindings only; they hold no case, bid or approval permission.
export async function handleAccountAdministration(
  db: DatabaseSync, req: IncomingMessage, res: ServerResponse, url: URL, session: Session | undefined, directory: PrincipalDirectory,
): Promise<boolean> {
  const route = /^\/admin\/accounts(?:\/([0-9a-fA-F-]{36})\/(disable|enable|revoke-sessions))?$/.exec(url.pathname);
  if (!route) return false;
  if (!session) {
    res.writeHead(303, { location: `/auth/login?returnTo=${encodeURIComponent(url.pathname)}`, "cache-control": "no-store" });
    res.end();
    return true;
  }
  if (session.role !== "Platform.Administrator") { page(res, 403, "Denied", "<p>Platform administration requires the platform administrator role.</p>"); return true; }
  const actor = session.principal;
  if (!route[1] && req.method === "GET") {
    const accounts = db.prepare("SELECT oid, principal, role, status, created_by, created_at, first_sign_in_at, last_sign_in_at FROM auth_accounts ORDER BY principal").all();
    const events = db.prepare("SELECT occurred_at, event, actor, subject_oid, principal, result, reason FROM auth_events ORDER BY id DESC LIMIT 50").all();
    page(res, 200, "Account administration", `<p>Signed in as ${escape(actor)}. Entra holds passwords, recovery and multifactor
      registration; this page binds Entra object ids to workspace principals.</p>
      <table><thead><tr><th>Object id</th><th>Principal</th><th>Entra app role</th><th>Status</th><th>Created by</th><th>First sign-in</th><th>Last sign-in</th><th>Actions</th></tr></thead><tbody>
      ${accounts.map((account) => `<tr><td>${escape(account.oid)}</td><td>${escape(account.principal)}</td><td>${escape(account.role)}</td>
        <td>${escape(account.status)}</td><td>${escape(account.created_by)}</td><td>${escape(account.first_sign_in_at ?? "never")}</td>
        <td>${escape(account.last_sign_in_at ?? "never")}</td><td>${account.oid === session.oid ? "Your own account" : `
        <form method="post" action="/admin/accounts/${escape(account.oid)}/${account.status === "active" ? "disable" : "enable"}"><button>${account.status === "active" ? "Disable" : "Enable"}</button></form>
        <form method="post" action="/admin/accounts/${escape(account.oid)}/revoke-sessions"><button>Revoke sessions</button></form>`}</td></tr>`).join("")}
      </tbody></table>
      <h2>Bind an Entra account</h2><form method="post" action="/admin/accounts">
      <label>Entra object id <input name="oid" required></label> <label>Workspace principal <input name="principal" required></label>
      <button>Bind account</button></form>
      <h2>Recent sign-in and account events</h2><ol>${events.map((event) => `<li>${escape(event.occurred_at)} ${escape(event.event)} by ${escape(event.actor)}
        for ${escape(event.principal ?? event.subject_oid ?? "unknown")}: ${escape(event.result)} (${escape(event.reason)})</li>`).join("")}</ol>
      <form method="post" action="/auth/logout"><button>Sign out</button></form>`);
    return true;
  }
  if (req.method !== "POST") { page(res, 405, "Method not allowed", "<p>Use the account administration forms.</p>"); return true; }
  const now = new Date().toISOString();
  if (!route[1]) {
    const form = await readForm(req);
    const oid = (form.get("oid") ?? "").trim().toLowerCase();
    const principal = (form.get("principal") ?? "").trim();
    const entry = directory(db, principal);
    if (!isGuid(oid) || !entry) {
      audit(db, "account-bound", actor, isGuid(oid) ? oid : null, principal.slice(0, 80) || null, "refused", "invalid object id or unbindable principal");
      page(res, 400, "Not bound", "<p>Enter an Entra object id and a workspace principal that a person may hold.</p><p><a href=\"/admin/accounts\">Back</a></p>");
      return true;
    }
    if (oid === session.oid) {
      audit(db, "account-bound", actor, oid, principal, "refused", "administrators cannot rebind their own account");
      page(res, 403, "Not bound", "<p>You cannot change your own account.</p>");
      return true;
    }
    const conflict = db.prepare("SELECT 1 FROM auth_accounts WHERE oid = ? OR (principal = ? AND status = 'active')").get(oid, principal);
    if (conflict) {
      audit(db, "account-bound", actor, oid, principal, "refused", "object id already bound or principal already held");
      page(res, 409, "Not bound", "<p>That Entra account is already bound, or another active account holds that principal.</p><p><a href=\"/admin/accounts\">Back</a></p>");
      return true;
    }
    db.prepare("INSERT INTO auth_accounts (oid, principal, role, status, created_by, created_at, updated_at) VALUES (?, ?, ?, 'active', ?, ?, ?)")
      .run(oid, principal, entry.role, actor, now, now);
    audit(db, "account-bound", actor, oid, principal, "created", `requires Entra app role ${entry.role}`);
  } else {
    const oid = route[1].toLowerCase();
    const account = db.prepare("SELECT principal, status FROM auth_accounts WHERE oid = ?").get(oid);
    if (!account) { page(res, 404, "Not found", "<p>No such account.</p>"); return true; }
    if (oid === session.oid) {
      audit(db, `account-${route[2]}`, actor, oid, String(account.principal), "refused", "administrators cannot change their own account");
      page(res, 403, "Denied", "<p>You cannot change your own account.</p>");
      return true;
    }
    if (route[2] === "enable") {
      if (db.prepare("SELECT 1 FROM auth_accounts WHERE principal = ? AND status = 'active' AND oid <> ?").get(account.principal, oid)) {
        audit(db, "account-enable", actor, oid, String(account.principal), "refused", "another active account holds the principal");
        page(res, 409, "Not enabled", "<p>Another active account holds that principal.</p>");
        return true;
      }
      db.prepare("UPDATE auth_accounts SET status = 'active', updated_at = ? WHERE oid = ?").run(now, oid);
    } else {
      if (route[2] === "disable") db.prepare("UPDATE auth_accounts SET status = 'disabled', updated_at = ? WHERE oid = ?").run(now, oid);
      db.prepare("UPDATE auth_sessions SET revoked_at = ? WHERE oid = ? AND revoked_at IS NULL").run(now, oid);
    }
    audit(db, `account-${route[2]}`, actor, oid, String(account.principal), "succeeded", route[2] === "enable" ? "account enabled" : "sessions revoked");
  }
  res.writeHead(303, { location: "/admin/accounts", "cache-control": "no-store" });
  res.end();
  return true;
}

// Cross-site form posts are refused before they reach any handler; sessions use SameSite=Lax cookies.
export function sameOriginWrite(req: IncomingMessage, config: EntraConfig): boolean {
  if (req.method === "GET" || req.method === "HEAD" || req.method === "OPTIONS") return true;
  const origin = req.headers.origin;
  if (typeof origin === "string") return origin === config.publicBaseUrl;
  return req.headers["sec-fetch-site"] === "same-origin";
}

export class SignInThrottle {
  #attempts = new Map<string, number[]>();
  readonly limit: number;
  constructor(limit = 30) { this.limit = limit; }

  allow(req: IncomingMessage): boolean {
    const forwarded = req.headers["x-forwarded-for"];
    const client = (typeof forwarded === "string" ? forwarded.split(",")[0].trim() : "") || req.socket.remoteAddress || "unknown";
    const now = Date.now();
    const recent = (this.#attempts.get(client) ?? []).filter((at) => now - at < 60_000);
    recent.push(now);
    this.#attempts.set(client, recent);
    if (this.#attempts.size > 10_000) this.#attempts.clear();
    return recent.length <= this.limit;
  }
}

export { safeReturnTo };
