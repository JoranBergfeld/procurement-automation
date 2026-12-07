import { BASE_STYLE } from "../officer-workspace/style.ts";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";
import type { DatabaseSync } from "node:sqlite";
import { ENTRA_ROLES, isGuid, PRIVILEGED_ROLES, type EntraConfig, type EntraRole } from "./config.ts";
import { cookieValue, safeReturnTo, TRANSACTION_COOKIE, type SignInFailure, type VerifiedSignIn } from "./oidc.ts";

export const SESSION_COOKIE = "__Host-procurement_session";
export type Session = { oid: string; principal: string; role: EntraRole; idHash: string };
export type PrincipalDirectory = (db: DatabaseSync, principal: string) => { role: EntraRole; landing: string } | undefined;

export function initAuth(db: DatabaseSync): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS auth_principals (
      principal TEXT PRIMARY KEY, role TEXT NOT NULL, organisation TEXT NOT NULL
    );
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
    CREATE TABLE IF NOT EXISTS auth_legacy_bindings (
      oid TEXT PRIMARY KEY, principal TEXT NOT NULL, disabled_at TEXT NOT NULL, reprovisioned_at TEXT
    );
    CREATE TABLE IF NOT EXISTS auth_case_assignments (
      principal TEXT NOT NULL REFERENCES auth_principals(principal), case_reference TEXT NOT NULL,
      role TEXT NOT NULL, status TEXT NOT NULL CHECK (status IN ('active', 'revoked')),
      granted_by TEXT NOT NULL, updated_at TEXT NOT NULL,
      PRIMARY KEY (principal, case_reference, role)
    );
    CREATE TABLE IF NOT EXISTS auth_case_owners (
      case_reference TEXT PRIMARY KEY REFERENCES cases(reference), organisation TEXT NOT NULL,
      recorded_by TEXT NOT NULL, recorded_at TEXT NOT NULL
    );
  `);
  const legacy = db.prepare(`SELECT a.oid, a.principal, a.status FROM auth_accounts a
    LEFT JOIN auth_principals p ON p.principal = a.principal WHERE p.principal IS NULL`).all();
  for (const account of legacy) {
    const now = new Date().toISOString();
    const recorded = db.prepare("SELECT 1 FROM auth_legacy_bindings WHERE oid = ?").get(account.oid);
    db.prepare("INSERT OR IGNORE INTO auth_legacy_bindings (oid, principal, disabled_at) VALUES (?, ?, ?)")
      .run(account.oid, account.principal, now);
    db.prepare("UPDATE auth_accounts SET status = 'disabled', updated_at = ? WHERE oid = ?").run(now, account.oid);
    db.prepare("UPDATE auth_sessions SET revoked_at = ? WHERE oid = ? AND revoked_at IS NULL").run(now, account.oid);
    if (!recorded || account.status !== "disabled") {
      audit(db, "legacy-binding-disabled", "migration", String(account.oid), String(account.principal), "disabled",
        "fixture or unrecognised principal; explicit reprovisioning required");
    }
  }
}

function createPrincipal(db: DatabaseSync, role: EntraRole, organisation: string): string {
  const principal = `person-${randomUUID()}`;
  db.prepare("INSERT INTO auth_principals (principal, role, organisation) VALUES (?, ?, ?)").run(principal, role, organisation);
  return principal;
}

export const principalDirectory: PrincipalDirectory = (db, principal) => {
  const row = db.prepare("SELECT role FROM auth_principals WHERE principal = ?").get(principal);
  if (!row || !(ENTRA_ROLES as readonly string[]).includes(String(row.role))) return undefined;
  const role = row.role as EntraRole;
  const landing = role === "Platform.Administrator" ? "/admin/accounts"
    : role === "Institution.Administrator" ? "/admin/institution"
    : role === "Supplier.Representative" ? "/workspace/supplier"
    : role === "Procurement.Auditor" ? "/audit/cases"
    : "/workspace/officer";
  return { role, landing };
};

export function hasCaseAssignment(db: DatabaseSync, session: Session, reference: string): boolean {
  // Demo-only: officers may work on unowned cases whose reference has the configured demo prefix.
  const demoPrefix = process.env.DEMO_OFFICER_CASE_PREFIX;
  if (demoPrefix && session.role === "Procurement.Officer" && reference.startsWith(demoPrefix) &&
    !db.prepare("SELECT 1 FROM auth_case_owners WHERE case_reference = ?").get(reference)) return true;
  return !!db.prepare(`SELECT 1 FROM auth_case_assignments
    WHERE principal = ? AND case_reference = ? AND role = ? AND status = 'active'`)
    .get(session.principal, reference, session.role);
}

export function assignedEntraCaseRole(
  db: DatabaseSync, principal: string, reference: string, role: EntraRole,
): boolean | undefined {
  const row = db.prepare(`SELECT p.role,
    EXISTS(SELECT 1 FROM auth_accounts a WHERE a.principal = p.principal AND a.role = p.role AND a.status = 'active') AS active,
    EXISTS(SELECT 1 FROM auth_case_assignments c WHERE c.principal = p.principal AND c.role = p.role
      AND c.case_reference = ? AND c.status = 'active') AS assigned
    FROM auth_principals p WHERE p.principal = ?`).get(reference, principal);
  return row ? row.role === role && row.active === 1 && row.assigned === 1 : undefined;
}

export function recordCaseOwner(db: DatabaseSync, session: Session, reference: string, recordedAt: string): void {
  const principal = db.prepare("SELECT organisation FROM auth_principals WHERE principal = ? AND role = 'Procurement.Officer'")
    .get(session.principal);
  if (!principal || !principal.organisation) throw new Error("Case creator has no organisation");
  db.prepare("INSERT INTO auth_case_owners VALUES (?, ?, ?, ?)").run(reference, principal.organisation, session.principal, recordedAt);
  // The creating officer works on the case straight away rather than waiting for an administrator's grant.
  db.prepare(`INSERT INTO auth_case_assignments (principal, case_reference, role, status, granted_by, updated_at)
    VALUES (?, ?, 'Procurement.Officer', 'active', ?, ?) ON CONFLICT(principal, case_reference, role) DO NOTHING`)
    .run(session.principal, reference, session.principal, recordedAt);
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
  res.end(`<!doctype html><html lang="en"><head><meta charset="utf-8">${BASE_STYLE}<title>${escape(title)}</title></head>
  <body><header><strong>Synthetic procurement workspace</strong> — synthetic data only; not a real procurement<a href="/" style="float:right;font-weight:600">Home</a></header>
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
  const refuse = (reason: string, principal: string | null = null) => {
    audit(db, "sign-in", outcome.oid, outcome.oid, principal, "refused", reason);
    page(res, 403, "Sign-in failed", REFUSED, { "set-cookie": clearTransaction });
  };
  const legacy = account && account.status === "disabled" && db.prepare(`SELECT 1 FROM auth_legacy_bindings
    WHERE oid = ? AND principal = ? AND reprovisioned_at IS NULL`).get(outcome.oid, account.principal);
  if ((!account || legacy) && config.bootstrapPlatformAdminOid === outcome.oid &&
    !db.prepare(`SELECT 1 FROM auth_accounts a JOIN auth_principals p ON p.principal = a.principal
      WHERE a.role = 'Platform.Administrator' AND p.role = a.role`).get()) {
    if (!outcome.roles.includes("Platform.Administrator")) return refuse("token lacks the Platform.Administrator app role");
    if (config.privilegedMfa === "require-amr" && !outcome.mfa) return refuse("privileged role signed in without a multifactor amr claim");
    db.exec("BEGIN IMMEDIATE");
    try {
      const principal = createPrincipal(db, "Platform.Administrator", "");
      if (account) {
        db.prepare(`UPDATE auth_accounts SET principal = ?, role = 'Platform.Administrator', status = 'active',
          created_by = 'bootstrap', updated_at = ?, first_sign_in_at = NULL, last_sign_in_at = NULL WHERE oid = ?`)
          .run(principal, now, outcome.oid);
        db.prepare("UPDATE auth_legacy_bindings SET reprovisioned_at = ? WHERE oid = ?").run(now, outcome.oid);
      } else {
        db.prepare("INSERT INTO auth_accounts (oid, principal, role, status, created_by, created_at, updated_at) VALUES (?, ?, ?, 'active', 'bootstrap', ?, ?)")
          .run(outcome.oid, principal, "Platform.Administrator", now, now);
      }
      audit(db, "account-bootstrapped", "bootstrap", outcome.oid, principal, "created", "first platform administrator from ENTRA_BOOTSTRAP_PLATFORM_ADMIN_OID");
      db.exec("COMMIT");
    } catch (error) {
      db.exec("ROLLBACK");
      throw error;
    }
    account = db.prepare("SELECT principal, role, status FROM auth_accounts WHERE oid = ?").get(outcome.oid);
  }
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

const ROLE_SCREENS: Record<string, [string, string, string][]> = {
  "Platform.Administrator": [["/admin/accounts", "Accounts", "Provision Entra accounts, roles and case assignments"]],
  "Institution.Administrator": [["/admin/institution", "Institution", "Manage your institution's people and case assignments"]],
  "Procurement.Officer": [
    ["/workspace/officer", "My cases", "Open the procurement workspace for your cases"],
    ["/cases", "Case register", "Browse cases and start a new procurement"],
    ["/evidence-delivery/requests", "Evidence requests", "Request and track evidence packages"],
  ],
  "Procurement.Staff": [["/cases", "Case register", "Browse the cases you can view"]],
  "Procurement.Reviewer": [
    ["/escalations", "Escalations", "Decide escalated agent actions"],
    ["/cases", "Case register", "Browse cases under review"],
    ["/workspace/officer", "Workspace", "Open case workspaces"],
    ["/evidence-delivery/requests", "Evidence requests", "Review and decide evidence packages"],
  ],
  "Procurement.Auditor": [
    ["/audit/cases", "Audit cases", "Inspect the evidence trail of assigned cases"],
    ["/evidence-delivery/requests", "Evidence requests", "Inspect delivered evidence packages"],
  ],
  "Supplier.Representative": [
    ["/workspace/supplier", "Supplier workspace", "Tenders you can respond to"],
    ["/supplier/notices", "Notices", "Published contract notices"],
    ["/supplier/tenders/offers", "My offers", "Offers you have prepared or submitted"],
  ],
};

export function signInPage(res: ServerResponse, session: Session | undefined, landing: string | undefined): void {
  if (session) {
    const screens = ROLE_SCREENS[session.role] ?? (landing ? [[landing, "Workspace", "Open your workspace"]] : []);
    return page(res, 200, "Synthetic procurement workspace", `<p>Signed in as <strong>${escape(session.principal)}</strong> · ${escape(session.role.replace(".", " "))}</p>
      <ul>${screens.map(([href, name, about]) => `<li><a href="${escape(href)}">${escape(name)}</a><br><span style="color:#627d98;font-size:.85rem">${escape(about)}</span></li>`).join("")}</ul>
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

async function changeCaseAssignment(
  db: DatabaseSync, req: IncomingMessage, res: ServerResponse, session: Session,
  oid: string, directory: PrincipalDirectory, institution: string | undefined, returnTo: string,
): Promise<void> {
  const account = db.prepare(`SELECT a.principal, a.role, a.status, p.organisation FROM auth_accounts a
    LEFT JOIN auth_principals p ON p.principal = a.principal WHERE a.oid = ?`).get(oid);
  const values = await readForm(req);
  const reference = (values.get("case") ?? "").trim();
  const action = values.get("action");
  const role = String(account?.role ?? "");
  const entry = account && directory(db, String(account.principal));
  const owner = db.prepare("SELECT organisation FROM auth_case_owners WHERE case_reference = ?").get(reference);
  const supplierEligible = role !== "Supplier.Representative" || !!db.prepare(`SELECT 1 FROM offer_supplier_memberships
    WHERE tender_id = ? AND supplier_org = ?`).get(reference, account?.organisation ?? "");
  const scopeAllowed = !institution || (!!account && account.organisation === institution &&
    (role === "Supplier.Representative" ? supplierEligible : owner?.organisation === institution));
  const ownerAllowed = role === "Supplier.Representative" || !owner || owner.organisation === account?.organisation;
  const eligibleGrant = account?.status === "active" && supplierEligible && ownerAllowed &&
    !!db.prepare("SELECT 1 FROM cases WHERE reference = ?").get(reference);
  if (!account || oid === session.oid || !entry || entry.role !== role ||
    !["Procurement.Officer", "Procurement.Staff", "Procurement.Reviewer", "Procurement.Auditor", "Supplier.Representative"].includes(role) ||
    !/^[A-Z0-9-]{1,80}$/.test(reference) || !["grant", "revoke"].includes(action ?? "") ||
    !scopeAllowed || (action === "grant" && !eligibleGrant)) {
    audit(db, "case-assignment", session.principal, oid, account ? String(account.principal) : null, "refused",
      "invalid account, case, organisation scope or action");
    page(res, 403, "Denied", "<p>The account, case or assignment is not eligible.</p>");
    return;
  }
  if (action === "revoke" && !db.prepare(`SELECT 1 FROM auth_case_assignments
    WHERE principal = ? AND case_reference = ? AND role = ? AND status = 'active'`)
    .get(account.principal, reference, role)) {
    page(res, 404, "Not found", "<p>No active assignment for this case.</p>");
    return;
  }
  db.prepare(`INSERT INTO auth_case_assignments (principal, case_reference, role, status, granted_by, updated_at)
    VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT(principal, case_reference, role) DO UPDATE SET
    status = excluded.status, granted_by = excluded.granted_by, updated_at = excluded.updated_at`)
    .run(account.principal, reference, role, action === "grant" ? "active" : "revoked", session.principal, new Date().toISOString());
  audit(db, "case-assignment", session.principal, oid, String(account.principal), action === "grant" ? "granted" : "revoked",
    `case ${reference}; role ${role}`);
  res.writeHead(303, { location: returnTo, "cache-control": "no-store" });
  res.end();
}

export async function handleInstitutionAdministration(
  db: DatabaseSync, req: IncomingMessage, res: ServerResponse, url: URL, session: Session | undefined, directory: PrincipalDirectory,
): Promise<boolean> {
  const route = /^\/admin\/institution(?:\/accounts\/([0-9a-fA-F-]{36})\/case-assignments)?$/.exec(url.pathname);
  if (!route) return false;
  if (!session) {
    res.writeHead(303, { location: `/auth/login?returnTo=${encodeURIComponent(url.pathname)}`, "cache-control": "no-store" });
    res.end();
    return true;
  }
  const person = db.prepare("SELECT organisation FROM auth_principals WHERE principal = ? AND role = 'Institution.Administrator'")
    .get(session.principal);
  if (session.role !== "Institution.Administrator" || !person?.organisation) {
    page(res, 403, "Denied", "<p>Institution administration requires an organisation administrator.</p>");
    return true;
  }
  const organisation = String(person.organisation);
  if (!route[1] && req.method === "GET") {
    const accounts = db.prepare(`SELECT a.oid, a.principal, a.role, a.status FROM auth_accounts a
      JOIN auth_principals p ON p.principal = a.principal WHERE p.organisation = ? ORDER BY a.principal`).all(organisation);
    page(res, 200, "Institution administration", `<p>Organisation: ${escape(organisation)}. Case roles are limited to this organisation.</p>
      <ul>${accounts.map((account) => `<li>${escape(account.oid)} — ${escape(account.principal)} — ${escape(account.role)} — ${escape(account.status)}
        ${account.oid === session.oid ? "" : `<form method="post" action="/admin/institution/accounts/${escape(account.oid)}/case-assignments">
        <label>Case <input name="case" required></label><button name="action" value="grant">Grant case role</button>
        <button name="action" value="revoke">Revoke case role</button></form>`}</li>`).join("")}</ul>`);
    return true;
  }
  if (!route[1] || req.method !== "POST") {
    page(res, 405, "Method not allowed", "<p>Use the institution administration forms.</p>");
    return true;
  }
  await changeCaseAssignment(db, req, res, session, route[1].toLowerCase(), directory, organisation, "/admin/institution");
  return true;
}

// Platform administrators manage accounts; they hold no case, bid or approval permission.
export async function handleAccountAdministration(
  db: DatabaseSync, req: IncomingMessage, res: ServerResponse, url: URL, session: Session | undefined, directory: PrincipalDirectory,
): Promise<boolean> {
  const route = /^\/admin\/accounts(?:\/([0-9a-fA-F-]{36})\/(disable|enable|revoke-sessions|case-assignments))?$/.exec(url.pathname);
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
      registration; this page provisions a new workspace principal for each Entra account.</p>
      <table><thead><tr><th>Object id</th><th>Principal</th><th>Entra app role</th><th>Status</th><th>Created by</th><th>First sign-in</th><th>Last sign-in</th><th>Actions</th></tr></thead><tbody>
      ${accounts.map((account) => `<tr><td>${escape(account.oid)}</td><td>${escape(account.principal)}</td><td>${escape(account.role)}</td>
        <td>${escape(account.status)}</td><td>${escape(account.created_by)}</td><td>${escape(account.first_sign_in_at ?? "never")}</td>
        <td>${escape(account.last_sign_in_at ?? "never")}</td><td>${account.oid === session.oid ? "Your own account" : `
        <form method="post" action="/admin/accounts/${escape(account.oid)}/${account.status === "active" ? "disable" : "enable"}"><button>${account.status === "active" ? "Disable" : "Enable"}</button></form>
        <form method="post" action="/admin/accounts/${escape(account.oid)}/revoke-sessions"><button>Revoke sessions</button></form>
        <form method="post" action="/admin/accounts/${escape(account.oid)}/case-assignments">
        <label>Case <input name="case" required></label><button name="action" value="grant">Grant case role</button>
        <button name="action" value="revoke">Revoke case role</button></form>`}</td></tr>`).join("")}
      </tbody></table>
      <h2>Provision an Entra account</h2><form method="post" action="/admin/accounts">
      <label>Entra object id <input name="oid" required></label>
      <label>Entra app role <select name="role">${ENTRA_ROLES.map((role) => `<option>${escape(role)}</option>`).join("")}</select></label>
      <label>Organisation <input name="organisation"></label>
      <button>Provision account</button></form>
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
    const role = form.get("role") ?? "";
    const organisation = (form.get("organisation") ?? "").trim();
    if (!isGuid(oid) || !(ENTRA_ROLES as readonly string[]).includes(role) || form.has("principal") ||
      (role !== "Platform.Administrator" && !/^[A-Za-z0-9][A-Za-z0-9._-]{0,79}$/.test(organisation)) ||
      (role === "Platform.Administrator" && organisation !== "")) {
      audit(db, "account-provisioned", actor, isGuid(oid) ? oid : null, null, "refused", "invalid object id, role or organisation, or supplied principal");
      page(res, 400, "Not provisioned", "<p>Enter an Entra object id, app role and organisation. Principals are generated by the workspace.</p><p><a href=\"/admin/accounts\">Back</a></p>");
      return true;
    }
    if (oid === session.oid) {
      audit(db, "account-provisioned", actor, oid, null, "refused", "administrators cannot change their own account");
      page(res, 403, "Not bound", "<p>You cannot change your own account.</p>");
      return true;
    }
    const existing = db.prepare("SELECT principal, status FROM auth_accounts WHERE oid = ?").get(oid);
    const legacy = existing?.status === "disabled" && db.prepare(`SELECT 1 FROM auth_legacy_bindings
      WHERE oid = ? AND principal = ? AND reprovisioned_at IS NULL`).get(oid, existing.principal);
    if (existing && !legacy) {
      audit(db, "account-provisioned", actor, oid, null, "refused", "object id already provisioned");
      page(res, 409, "Not provisioned", "<p>That Entra account is already provisioned.</p><p><a href=\"/admin/accounts\">Back</a></p>");
      return true;
    }
    db.exec("BEGIN IMMEDIATE");
    try {
      const principal = createPrincipal(db, role as EntraRole, organisation);
      if (existing) {
        db.prepare(`UPDATE auth_accounts SET principal = ?, role = ?, status = 'active', created_by = ?, updated_at = ?,
          first_sign_in_at = NULL, last_sign_in_at = NULL WHERE oid = ?`).run(principal, role, actor, now, oid);
        db.prepare("UPDATE auth_legacy_bindings SET reprovisioned_at = ? WHERE oid = ?").run(now, oid);
      } else {
        db.prepare("INSERT INTO auth_accounts (oid, principal, role, status, created_by, created_at, updated_at) VALUES (?, ?, ?, 'active', ?, ?, ?)")
          .run(oid, principal, role, actor, now, now);
      }
      audit(db, "account-provisioned", actor, oid, principal, "created",
        `${existing ? "legacy binding replaced; " : ""}requires Entra app role ${role}`);
      db.exec("COMMIT");
    } catch (error) {
      db.exec("ROLLBACK");
      throw error;
    }
  } else {
    const oid = route[1].toLowerCase();
    const account = db.prepare("SELECT principal, role, status FROM auth_accounts WHERE oid = ?").get(oid);
    if (!account) { page(res, 404, "Not found", "<p>No such account.</p>"); return true; }
    if (oid === session.oid) {
      audit(db, `account-${route[2]}`, actor, oid, String(account.principal), "refused", "administrators cannot change their own account");
      page(res, 403, "Denied", "<p>You cannot change your own account.</p>");
      return true;
    }
    if (route[2] === "case-assignments") {
      await changeCaseAssignment(db, req, res, session, oid, directory, undefined, "/admin/accounts");
      return true;
    } else if (route[2] === "enable") {
      if (directory(db, String(account.principal))?.role !== account.role) {
        audit(db, "account-enable", actor, oid, String(account.principal), "refused", "legacy or unrecognised principal requires reprovisioning");
        page(res, 409, "Not enabled", "<p>This account must be reprovisioned with a new principal.</p>");
        return true;
      }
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
    if (route[2] !== "case-assignments") {
      audit(db, `account-${route[2]}`, actor, oid, String(account.principal), "succeeded", route[2] === "enable" ? "account enabled" : "sessions revoked");
    }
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
