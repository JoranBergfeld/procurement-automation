import { BASE_STYLE } from "./style.ts";
import type { IncomingMessage, ServerResponse } from "node:http";
import type { DatabaseSync } from "node:sqlite";
import { activeAssignment, authorization, gatewayMember, supplierIdentity, xroadAuthorization } from "./access.ts";
import { assignedEntraCaseRole } from "../identity/accounts.ts";
import { raisePolicyEscalation, type PartitionedEscalationAccess } from "./escalation.ts";
import {
  blockNegotiation, checkNegotiation, checkNegotiationPermission, NEGOTIATION_POSITION_ACTION, type NegotiationRequest,
} from "./negotiation.ts";

type Limits = { maximum_total_value_eur: number; maximum_negotiation_adjustment_eur: number };
type Policy = {
  policy_version: string;
  policy_source: string;
  effective_from: string;
  limits: Limits;
  prohibited_actions: string[];
  indeterminate_actions: string[];
};
type Row = Record<string, any>;
type LimitsAction = "manage-limits" | "audit-limits" | "view-limits";

function casePolicyVersion(db: DatabaseSync, reference: string): string | undefined {
  const row = db.prepare("SELECT policy_version FROM case_limit_configuration WHERE case_reference = ?").get(reference);
  return row ? String(row.policy_version) : undefined;
}

function permitted(
  db: DatabaseSync, reference: string, subject: string, action: LimitsAction,
): boolean {
  const role = action === "manage-limits" ? "Procurement.Officer"
    : action === "audit-limits" ? "Procurement.Auditor" : "Supplier.Representative";
  const assigned = assignedEntraCaseRole(db, subject, reference, role);
  if (assigned !== undefined) {
    return assigned && (action !== "view-limits" || authorization(db, subject, reference, "view-case") === "allowed");
  }
  const kind = supplierIdentity(db, subject)?.kind;
  const expected = action === "manage-limits" ? "officer" : action === "audit-limits" ? "auditor" : "representative";
  return kind === expected && activeAssignment(db, subject, reference, action);
}

function policyRow(db: DatabaseSync, version: string): (Policy & { source: string }) | undefined {
  const row = db.prepare("SELECT * FROM system_limit_policies WHERE policy_version = ?").get(version) as Row | undefined;
  if (!row) return undefined;
  return {
    policy_version: row.policy_version,
    policy_source: row.policy_source,
    effective_from: row.effective_from,
    limits: JSON.parse(row.limits_json) as Limits,
    prohibited_actions: JSON.parse(row.prohibited_actions_json) as string[],
    indeterminate_actions: JSON.parse(row.indeterminate_actions_json) as string[],
    source: row.policy_source,
  };
}

function current(db: DatabaseSync, reference: string): Row | undefined {
  return db.prepare("SELECT * FROM case_limit_versions WHERE case_reference = ? ORDER BY version_number DESC LIMIT 1")
    .get(reference) as Row | undefined;
}

function formatVersion(number: number): string {
  return `case-limits-v${number}`;
}

function sendJson(res: ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" });
  res.end(JSON.stringify(body));
}

function sendPage(res: ServerResponse, status: number, title: string, content: string): void {
  res.writeHead(status, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" });
  res.end(`<!doctype html><html lang="en"><head><meta charset="utf-8">${BASE_STYLE}<title>${escape(title)}</title></head>
    <body><header>Synthetic procurement workspace — local demonstration only; not a real procurement</header>
    <main><h1>${escape(title)}</h1>${content}</main></body></html>`);
}

function escape(value: unknown): string {
  return String(value).replace(/[&<>"']/g, (char) => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
  })[char]!);
}

async function form(req: IncomingMessage): Promise<URLSearchParams> {
  let body = "";
  for await (const chunk of req) {
    body += chunk;
    if (body.length > 10000) throw new Error("Request too large");
  }
  return new URLSearchParams(body);
}

function parseLimits(values: URLSearchParams): Limits | undefined {
  const totalValue = values.get("maximum_total_value_eur");
  const adjustmentValue = values.get("maximum_negotiation_adjustment_eur");
  if (!totalValue || !/^\d+$/.test(totalValue) || !adjustmentValue || !/^\d+$/.test(adjustmentValue)) return undefined;
  const total = Number(totalValue);
  const adjustment = Number(adjustmentValue);
  return Number.isSafeInteger(total) && total >= 0 && Number.isSafeInteger(adjustment) && adjustment >= 0
    ? { maximum_total_value_eur: total, maximum_negotiation_adjustment_eur: adjustment }
    : undefined;
}

function allowedBySystem(limits: Limits, policy: Policy): boolean {
  return limits.maximum_total_value_eur <= policy.limits.maximum_total_value_eur &&
    limits.maximum_negotiation_adjustment_eur <= policy.limits.maximum_negotiation_adjustment_eur;
}

function recordAttempt(
  db: DatabaseSync, reference: string, action: string, status: string, reason: string,
  actor: string, policyVersion: string, currentVersion: string | null, requested: unknown,
): number {
  const result = db.prepare(`INSERT INTO case_limit_attempts
    (case_reference, action, status, reason, actor_id, policy_version, case_limits_version, requested_json, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`)
    .run(reference, action, status, reason, actor, policyVersion, currentVersion,
      JSON.stringify(requested), new Date().toISOString());
  return Number(result.lastInsertRowid);
}

function policyBlock(
  db: DatabaseSync, reference: string, actor: string, action: string, reason: string,
  policyVersion: string, version: string | null, details: unknown,
  access?: PartitionedEscalationAccess,
): string {
  db.exec("BEGIN IMMEDIATE");
  try {
    const attemptId = recordAttempt(db, reference, action, "blocked", reason, actor, policyVersion, version, details);
    const escalationId = raisePolicyEscalation(db, reference, actor, reason, policyVersion, action, {
      attempt_id: attemptId, action, applied: false, requested: details,
    }, undefined, access);
    db.prepare("UPDATE case_limit_attempts SET escalation_id = ? WHERE id = ?").run(escalationId, attemptId);
    db.exec("COMMIT");
    return escalationId;
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
}

// Value checks shared by the officer HTTP route and agent-proposed actions.
function valueCommitmentReason(policy: Policy, caseLimits: Limits, value: number | undefined): string {
  if (!Number.isSafeInteger(value) || (value ?? -1) < 0) return "invalid-consequential-action-value";
  if ((value ?? 0) > policy.limits.maximum_total_value_eur) return "case-limit-exceeds-system-limit";
  if ((value ?? 0) > caseLimits.maximum_total_value_eur) return "case-limit-exceeded";
  return "";
}

const NEGOTIATION_ACTION = /negotiat/i;

export type AgentActionCheck =
  | { allowed: true; policyVersion: string }
  | { allowed: false; reason: string; policyVersion: string; escalationId: string };

// Every action an agent proposes passes through here before a human may approve it, and again before it is applied.
// Agents only propose; a blocked proposal is escalated and never reaches the approval queue.
export function checkAgentAction(db: DatabaseSync, request: {
  caseReference: string; agentId: string; action: string; permittedActions: readonly string[]; valueEur?: number; runId?: string;
  negotiation?: NegotiationRequest;
}): AgentActionCheck {
  const { caseReference, action } = request;
  // Negotiation never passes on an agent's permission set alone. Only the single position action is supported,
  // and the negotiation policy gate decides it from the case's recorded procedure, documents and envelope.
  if (NEGOTIATION_ACTION.test(action) && request.permittedActions.includes(action)) {
    const check = action === NEGOTIATION_POSITION_ACTION && request.negotiation
      ? checkNegotiation(db, caseReference, request.negotiation)
      : { allowed: false as const, reason: "unsupported-negotiation-action", detail: `${action} is not a supported negotiation action`,
        basis: checkNegotiationPermission(db, caseReference).basis };
    const negotiationPolicy = check.basis.system_version ?? "no-applicable-policy";
    if (check.allowed) return { allowed: true, policyVersion: negotiationPolicy };
    const escalationId = blockNegotiation(db, { caseReference, actor: `agent:${request.agentId}`, action, reason: check.reason,
      detail: check.detail, basis: check.basis, term: request.negotiation?.term, value: request.negotiation?.value, runId: request.runId });
    return { allowed: false, reason: check.reason, policyVersion: negotiationPolicy, escalationId };
  }
  const latest = current(db, caseReference);
  const policyVersion = latest?.policy_version ?? casePolicyVersion(db, caseReference) ?? "no-applicable-policy";
  const policy = policyRow(db, policyVersion);
  const commitsValue = request.valueEur !== undefined || action === "record-value-commitment";
  const reason = !request.permittedActions.includes(action) ? "action-not-permitted-for-agent"
    : policy?.prohibited_actions.includes(action) ? "prohibited-by-policy"
      : policy?.indeterminate_actions.includes(action) ? "policy-indeterminate"
        : !commitsValue ? ""
          : !policy || !latest || latest.status !== "published" ? "policy-indeterminate"
            : valueCommitmentReason(policy, JSON.parse(latest.limits_json) as Limits, request.valueEur);
  if (!reason) return { allowed: true, policyVersion };
  const escalationId = policyBlock(db, caseReference, `agent:${request.agentId}`, action, reason, policyVersion,
    latest?.version ?? null, { agent_id: request.agentId, run_id: request.runId ?? null, value_eur: request.valueEur ?? null });
  return { allowed: false, reason, policyVersion, escalationId };
}

function policyEvidence(policy: Policy) {
  return {
    version: policy.policy_version,
    source: policy.policy_source,
    effective_from: policy.effective_from,
    limits: policy.limits,
  };
}

function caseLimitsEvidence(row: Row | undefined) {
  if (!row) return null;
  return {
    version: row.version,
    status: row.status,
    policy_version: row.policy_version,
    policy_source: row.policy_source,
    policy_effective_from: row.policy_effective_from,
    limits: JSON.parse(row.limits_json) as Limits,
    visibility: JSON.parse(row.visibility_json) as Record<string, string>,
    amendment_reason: row.amendment_reason ?? null,
  };
}

function auditEvidence(db: DatabaseSync, reference: string): Record<string, unknown> {
  const rows = db.prepare("SELECT * FROM case_limit_versions WHERE case_reference = ? ORDER BY version_number").all(reference) as Row[];
  const actions = db.prepare(`SELECT action, status, value_eur, policy_version, policy_source, policy_effective_from,
      case_limits_version, legal_permission, actor_id, created_at FROM case_limit_actions WHERE case_reference = ? ORDER BY id`)
    .all(reference) as Row[];
  const attempts = db.prepare(`SELECT id, action, status, reason, actor_id, policy_version, case_limits_version,
      requested_json, escalation_id, created_at FROM case_limit_attempts WHERE case_reference = ? ORDER BY id`)
    .all(reference) as Row[];
  const escalations = db.prepare("SELECT id, reason, status, blocking_scope, responsible_role FROM escalations WHERE case_reference = ? AND kind = 'policy-guardrail' ORDER BY raised_at, id")
    .all(reference) as Row[];
  const latest = rows.at(-1);
  return {
    case_limits: {
      current_version: latest?.version ?? null,
      versions: rows.map((row) => ({
        version: row.version,
        status: row.status,
        policy_version: row.policy_version,
        policy_source: row.policy_source,
        policy_effective_from: row.policy_effective_from,
        limits: JSON.parse(row.limits_json) as Limits,
        visibility: JSON.parse(row.visibility_json) as Record<string, string>,
        amendment_reason: row.amendment_reason ?? null,
        created_by: row.created_by,
        created_at: row.created_at,
      })),
      actions,
      attempts: attempts.map(({ requested_json, ...attempt }) => ({
        ...attempt,
        requested: JSON.parse(requested_json) as Record<string, string>,
      })),
      escalations,
    },
  };
}

function supplierView(db: DatabaseSync, reference: string): Record<string, unknown> | undefined {
  const version = current(db, reference);
  if (!version || version.status !== "published") return undefined;
  const limits = JSON.parse(version.limits_json) as Limits;
  const visibility = JSON.parse(version.visibility_json) as Record<string, string>;
  const supplierVisible: Record<string, number> = {};
  for (const [key, visibilityScope] of Object.entries(visibility)) {
    if (visibilityScope === "supplier") supplierVisible[key] = limits[key as keyof Limits];
  }
  return {
    case_id: reference,
    case_limits_version: version.version,
    supplier_visible_limits: supplierVisible,
  };
}

export function initLimits(db: DatabaseSync): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS system_limit_policies (
      policy_version TEXT PRIMARY KEY, policy_source TEXT NOT NULL, effective_from TEXT NOT NULL,
      limits_json TEXT NOT NULL, prohibited_actions_json TEXT NOT NULL, indeterminate_actions_json TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS case_limit_configuration (
      case_reference TEXT PRIMARY KEY REFERENCES cases(reference), policy_version TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS case_limit_versions (
      case_reference TEXT NOT NULL REFERENCES cases(reference), version_number INTEGER NOT NULL,
      version TEXT NOT NULL, status TEXT NOT NULL, policy_version TEXT NOT NULL,
      policy_source TEXT NOT NULL, policy_effective_from TEXT NOT NULL, limits_json TEXT NOT NULL,
      visibility_json TEXT NOT NULL, amendment_reason TEXT, created_by TEXT NOT NULL, created_at TEXT NOT NULL,
      PRIMARY KEY (case_reference, version_number)
    );
    CREATE TABLE IF NOT EXISTS case_limit_actions (
      id INTEGER PRIMARY KEY AUTOINCREMENT, case_reference TEXT NOT NULL REFERENCES cases(reference),
      action TEXT NOT NULL, status TEXT NOT NULL, value_eur INTEGER, reason TEXT,
      policy_version TEXT NOT NULL, policy_source TEXT NOT NULL, policy_effective_from TEXT NOT NULL,
      case_limits_version TEXT NOT NULL, legal_permission TEXT NOT NULL, actor_id TEXT NOT NULL,
      created_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS case_limit_attempts (
      id INTEGER PRIMARY KEY AUTOINCREMENT, case_reference TEXT NOT NULL REFERENCES cases(reference),
      action TEXT NOT NULL, status TEXT NOT NULL, reason TEXT NOT NULL, actor_id TEXT NOT NULL,
      policy_version TEXT NOT NULL, case_limits_version TEXT, requested_json TEXT NOT NULL,
      escalation_id TEXT, created_at TEXT NOT NULL
    );
  `);
}

export async function handleLimits(
  db: DatabaseSync, req: IncomingMessage, res: ServerResponse, url: URL, user: string,
  authorizeCase?: (reference: string, action: LimitsAction) => boolean,
  access?: PartitionedEscalationAccess,
): Promise<boolean> {
  const may = (reference: string, action: LimitsAction) =>
    authorizeCase ? authorizeCase(reference, action) : permitted(db, reference, user, action);
  const configured = (pattern: RegExp): RegExpExecArray | null => {
    const match = pattern.exec(url.pathname);
    return match && casePolicyVersion(db, match[1]) ? match : null;
  };
  const statePath = configured(/^\/limits\/([A-Za-z0-9-]+)$/);
  const pagePath = configured(/^\/cases\/([A-Za-z0-9-]+)\/limits$/);
  const supplierPath = configured(/^\/supplier\/cases\/([A-Za-z0-9-]+)$/);
  const supplierPagePath = configured(/^\/supplier\/limits\/([A-Za-z0-9-]+)$/);
  const gatewayPath = configured(/^\/gateway\/cases\/([A-Za-z0-9-]+)$/);
  const auditPath = configured(/^\/audit\/cases\/([A-Za-z0-9-]+)$/);

  if (req.method === "GET" && statePath) {
    if (!may(statePath[1], "manage-limits")) {
      sendJson(res, 403, { status: "denied" });
      return true;
    }
    const policy = policyRow(db, casePolicyVersion(db, statePath[1])!);
    if (!policy) { sendJson(res, 409, { status: "missing-applicable-policy" }); return true; }
    sendJson(res, 200, {
      system_policy: policyEvidence(policy),
      case_limits: caseLimitsEvidence(current(db, statePath[1])),
    });
    return true;
  }
  if (req.method === "GET" && pagePath) {
    if (!may(pagePath[1], "manage-limits")) {
      sendPage(res, 403, "Denied", "Officer access is required.");
      return true;
    }
    const reference = pagePath[1];
    const policy = policyRow(db, casePolicyVersion(db, reference)!);
    if (!policy) { sendPage(res, 409, "Not available", "The configured policy is unavailable."); return true; }
    const limits = current(db, reference);
    const selected = limits ? JSON.parse(limits.limits_json) as Limits : policy.limits;
    const formFields = `<label>Maximum total value (€) <input name="maximum_total_value_eur" type="number" min="0" value="${escape(selected.maximum_total_value_eur)}" required></label>
      <label>Maximum negotiation adjustment (€) <input name="maximum_negotiation_adjustment_eur" type="number" min="0" value="${escape(selected.maximum_negotiation_adjustment_eur)}" required></label>`;
    const controls = !limits
      ? `<form method="post" action="/limits/${reference}/publish"><input type="hidden" name="policy_version" value="${escape(policy.policy_version)}">${formFields}<button>Publish narrowed case limits</button></form>`
      : `<form method="post" action="/limits/${reference}/amendments"><input type="hidden" name="policy_version" value="${escape(limits.policy_version)}"><input type="hidden" name="case_limits_version" value="${escape(limits.version)}">${formFields}
        <label>Formal amendment reason <input name="reason" required></label><button>Publish formal amendment</button></form>
        <form method="post" action="/limits/${reference}/actions"><input type="hidden" name="case_limits_version" value="${escape(limits.version)}">
        <input type="hidden" name="action" value="record-value-commitment"><label>Value (€) <input name="value_eur" type="number" min="0" required></label>
        <button>Check and record value commitment</button></form>`;
    sendPage(res, 200, `Case limits — ${reference}`, `<p>System policy: ${escape(policy.policy_version)} from ${escape(policy.policy_source)}, effective ${escape(policy.effective_from)}. Policy fixture is synthetic, not legal authority.</p>
      <p>Current case limits: ${escape(limits?.version ?? "not published")}</p>${controls}
      <p>Supplier-visible total-value limit; internal negotiation limit is never sent to supplier surfaces.</p>`);
    return true;
  }
  if (req.method === "GET" && supplierPath) {
    const view = may(supplierPath[1], "view-limits") ? supplierView(db, supplierPath[1]) : undefined;
    sendJson(res, view ? 200 : 403, view ?? { status: "denied" });
    return true;
  }
  if (req.method === "GET" && supplierPagePath) {
    const view = may(supplierPagePath[1], "view-limits") ? supplierView(db, supplierPagePath[1]) : undefined;
    if (!view) {
      sendPage(res, 403, "Not available", "No published case limits are available for this supplier.");
      return true;
    }
    const visibleLimits = view.supplier_visible_limits as Record<string, number>;
    sendPage(res, 200, "Published case limits", `<p>Case: ${escape(view.case_id)}</p>
      <p>Case limits version: ${escape(view.case_limits_version)}</p><ul>
      ${Object.entries(visibleLimits).map(([key, value]) => `<li>${escape(key)}: €${escape(value)}</li>`).join("")}</ul>
      <p>Only supplier-visible published limits are shown. This is a local synthetic demonstration.</p>`);
    return true;
  }
  if (req.method === "GET" && gatewayPath) {
    const memberToken = req.headers["x-mock-xroad-token"];
    const member = typeof memberToken === "string" ? gatewayMember(memberToken) : undefined;
    const result = member && xroadAuthorization(db, user, gatewayPath[1], member)
      ? supplierView(db, gatewayPath[1]) : undefined;
    if (!result) {
      sendJson(res, 403, { status: "denied" });
      return true;
    }
    sendJson(res, 200, { ...result, gateway_trace: { member, authorization: "allowed" } });
    return true;
  }
  if (req.method === "GET" && auditPath) {
    if (!may(auditPath[1], "audit-limits")) {
      sendJson(res, 403, { status: "denied" });
      return true;
    }
    const policy = policyRow(db, casePolicyVersion(db, auditPath[1])!);
    if (!policy) { sendJson(res, 409, { status: "missing-applicable-policy" }); return true; }
    sendJson(res, 200, {
      case: { reference: auditPath[1] },
      system_policy: policyEvidence(policy),
      ...auditEvidence(db, auditPath[1]),
    });
    return true;
  }

  const publishPath = configured(/^\/limits\/([A-Za-z0-9-]+)\/publish$/);
  const amendmentPath = configured(/^\/limits\/([A-Za-z0-9-]+)\/amendments$/);
  const actionPath = configured(/^\/limits\/([A-Za-z0-9-]+)\/actions$/);
  if (req.method === "POST" && (publishPath || amendmentPath || actionPath)) {
    const reference = publishPath?.[1] ?? amendmentPath?.[1] ?? actionPath?.[1]!;
    if (!may(reference, "manage-limits")) {
      sendJson(res, 403, { status: "denied" });
      return true;
    }
    const values = await form(req);
    const configuredPolicy = casePolicyVersion(db, reference)!;
    const latest = current(db, reference);
    if (publishPath) {
      if (latest) {
        sendJson(res, 409, { status: "conflict", case_limits_version: latest.version });
        return true;
      }
      const policyVersion = values.get("policy_version") ?? "";
      const policy = policyRow(db, policyVersion);
      const limits = parseLimits(values);
      if (!policy || policy.policy_version !== configuredPolicy || policy.effective_from > new Date().toISOString().slice(0, 10) || !limits) {
        sendJson(res, 400, { status: "invalid-or-inapplicable-policy" });
        return true;
      }
      if (!allowedBySystem(limits, policy)) {
        const reason = "case-limit-exceeds-system-limit";
        policyBlock(db, reference, user, "publish-case-limits", reason, policy.policy_version, null, limits, access);
        sendJson(res, 409, { status: "blocked", reason });
        return true;
      }
      const visibility = {
        maximum_total_value_eur: "supplier",
        maximum_negotiation_adjustment_eur: "internal",
      };
      db.prepare(`INSERT INTO case_limit_versions
        (case_reference, version_number, version, status, policy_version, policy_source, policy_effective_from,
         limits_json, visibility_json, amendment_reason, created_by, created_at)
        VALUES (?, 1, 'case-limits-v1', 'published', ?, ?, ?, ?, ?, NULL, ?, ?)`)
        .run(reference, policy.policy_version, policy.policy_source, policy.effective_from,
          JSON.stringify(limits), JSON.stringify(visibility), user, new Date().toISOString());
      sendJson(res, 201, { status: "published", case_id: reference, policy_version: policy.policy_version, case_limits_version: "case-limits-v1" });
      return true;
    }
    if (amendmentPath) {
      const reason = values.get("reason")?.trim() ?? "";
      const submittedVersion = values.get("case_limits_version") ?? "";
      const policy = policyRow(db, values.get("policy_version") ?? "");
      const limits = parseLimits(values);
      if (!latest || latest.status !== "published" || submittedVersion !== latest.version || !policy ||
          policy.policy_version !== latest.policy_version || !limits || !reason || reason.length > 500) {
        sendJson(res, 409, { status: "conflict-or-invalid-amendment" });
        return true;
      }
      const previousLimits = JSON.parse(latest.limits_json) as Limits;
      if (limits.maximum_total_value_eur > previousLimits.maximum_total_value_eur ||
          limits.maximum_negotiation_adjustment_eur > previousLimits.maximum_negotiation_adjustment_eur ||
          !allowedBySystem(limits, policy)) {
        const reasonCode = !allowedBySystem(limits, policy)
          ? "case-limit-exceeds-system-limit" : "case-limit-widening-prohibited";
        policyBlock(db, reference, user, "amend-case-limits", reasonCode, policy.policy_version, latest.version, limits, access);
        sendJson(res, 409, { status: "blocked", reason: reasonCode, case_limits_version: latest.version });
        return true;
      }
      const nextNumber = Number(latest.version_number) + 1;
      const nextVersion = formatVersion(nextNumber);
      db.exec("BEGIN IMMEDIATE");
      try {
        db.prepare("UPDATE case_limit_versions SET status = 'superseded' WHERE case_reference = ? AND version = ?")
          .run(reference, latest.version);
        db.prepare(`INSERT INTO case_limit_versions
          (case_reference, version_number, version, status, policy_version, policy_source, policy_effective_from,
           limits_json, visibility_json, amendment_reason, created_by, created_at)
          VALUES (?, ?, ?, 'published', ?, ?, ?, ?, ?, ?, ?, ?)`)
          .run(reference, nextNumber, nextVersion, policy.policy_version, policy.policy_source, policy.effective_from,
            JSON.stringify(limits), latest.visibility_json, reason, user, new Date().toISOString());
        db.exec("COMMIT");
      } catch (error) {
        db.exec("ROLLBACK");
        throw error;
      }
      sendJson(res, 201, { status: "published", case_limits_version: nextVersion });
      return true;
    }

    const action = values.get("action") ?? "";
    const submittedVersion = values.get("case_limits_version") ?? "";
    const policy = policyRow(db, latest?.policy_version ?? "");
    const numericValue = values.has("value_eur") ? Number(values.get("value_eur")) : undefined;
    const requested = Object.fromEntries(values.entries());
    if (!latest || latest.status !== "published" || submittedVersion !== latest.version || !policy) {
      const policyVersion = latest?.policy_version ?? configuredPolicy;
      const blockedReason = submittedVersion !== latest?.version ? "stale-case-limits-version" : "policy-indeterminate";
      policyBlock(db, reference, user, action || "consequential-action", blockedReason, policyVersion, latest?.version ?? null, requested, access);
      sendJson(res, 409, { status: "blocked", reason: blockedReason, action });
      return true;
    }
    const mandatoryOverride = values.has("override_mandatory_legal_check") ||
      values.has("legal_permission") || values.has("waive_guardrail");
    const prohibited = policy.prohibited_actions.includes(action);
    const indeterminate = policy.indeterminate_actions.includes(action) ||
      (action !== "record-value-commitment" && !prohibited);
    const reason = mandatoryOverride ? "mandatory-legal-check-cannot-be-waived"
      : prohibited ? "prohibited-by-policy"
        : indeterminate ? "policy-indeterminate"
          : valueCommitmentReason(policy, JSON.parse(latest.limits_json) as Limits, numericValue);
    if (reason) {
      policyBlock(db, reference, user, action, reason, policy.policy_version, latest.version, requested, access);
      sendJson(res, 409, { status: "blocked", reason, action });
      return true;
    }
    const result = {
      status: "applied",
      action,
      policy_version: policy.policy_version,
      policy_source: policy.policy_source,
      policy_effective_from: policy.effective_from,
      case_limits_version: latest.version,
      legal_permission: "not-established",
    };
    db.prepare(`INSERT INTO case_limit_actions
      (case_reference, action, status, value_eur, reason, policy_version, policy_source, policy_effective_from,
       case_limits_version, legal_permission, actor_id, created_at)
      VALUES (?, ?, 'applied', ?, NULL, ?, ?, ?, ?, 'not-established', ?, ?)`)
      .run(reference, action, numericValue ?? null, policy.policy_version, policy.policy_source,
        policy.effective_from, latest.version, user, new Date().toISOString());
    sendJson(res, 200, result);
    return true;
  }
  return false;
}
