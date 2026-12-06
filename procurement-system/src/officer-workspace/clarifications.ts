import { randomUUID } from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";
import type { DatabaseSync } from "node:sqlite";
import { isAgentActor } from "../agent-runtime/runtime.ts";
import { assignedEntraCaseRole, type Session } from "../identity/accounts.ts";
import { authorization, gatewayMember, supplierIdentity, xroadAuthorization } from "./access.ts";
import { raisePolicyEscalation } from "./escalation.ts";

type Row = Record<string, any>;
type DisclosureClearance = { id: number; text: string };
export type PartitionedClarificationAccess = {
  caseReference: string; principal: string; role: Session["role"];
  supplierOrganisation?: string; recipientOrganisations?: readonly string[];
};

function withWriteTransaction<T>(db: DatabaseSync, run: () => T): T {
  db.exec("BEGIN IMMEDIATE");
  try {
    const result = run();
    db.exec("COMMIT");
    return result;
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
}

function hasClarificationAssignment(db: DatabaseSync, caseId: string, user: string, action: string, organisation: string): boolean {
  return Boolean(db.prepare(`SELECT 1 FROM access_assignments
    WHERE subject = ? AND organisation = ? AND case_id = ? AND action = ? AND status = 'active'`)
    .get(user, organisation, caseId, action));
}

export function canManageClarifications(
  db: DatabaseSync, caseId: string, user: string, scope?: PartitionedClarificationAccess,
): boolean {
  if (isAgentActor(user)) return false;
  if (scope) return scope.caseReference === caseId && scope.principal === user && scope.role === "Procurement.Officer";
  const assigned = assignedEntraCaseRole(db, user, caseId, "Procurement.Officer");
  if (assigned !== undefined) return assigned;
  const person = supplierIdentity(db, user);
  if (person?.kind !== "officer") return false;
  return hasClarificationAssignment(db, caseId, user, "clarify-case", person.organisation);
}

function canAuditClarifications(
  db: DatabaseSync, caseId: string, user: string, scope?: PartitionedClarificationAccess,
): boolean {
  if (isAgentActor(user)) return false;
  if (scope) return scope.caseReference === caseId && scope.principal === user && scope.role === "Procurement.Auditor";
  const assigned = assignedEntraCaseRole(db, user, caseId, "Procurement.Auditor");
  if (assigned !== undefined) return assigned;
  const person = supplierIdentity(db, user);
  if (!person || !["officer", "auditor"].includes(person.kind)) return false;
  return hasClarificationAssignment(db, caseId, user, "audit-clarifications", person.organisation);
}

function currentPolicy(db: DatabaseSync, caseId: string): Row | undefined {
  return db.prepare(`SELECT v.*, p.prohibited_actions_json, p.indeterminate_actions_json
    FROM case_limit_versions v LEFT JOIN system_limit_policies p
      ON p.policy_version = v.policy_version AND p.policy_source = v.policy_source
        AND p.effective_from = v.policy_effective_from
        AND date(p.effective_from) <= date('now')
    WHERE v.case_reference = ? ORDER BY v.version_number DESC LIMIT 1`).get(caseId) as Row | undefined;
}

function disclosurePolicyProblem(version: Row | undefined, requestedVersion: string): string {
  if (version?.status !== "published" || requestedVersion !== version.version) return "missing or stale case version";
  if (version.prohibited_actions_json == null || version.indeterminate_actions_json == null) return "missing applicable policy";
  if ((JSON.parse(version.prohibited_actions_json) as string[]).includes("distribute-clarification")) return "prohibited by policy";
  if ((JSON.parse(version.indeterminate_actions_json) as string[]).includes("distribute-clarification")) return "policy indeterminate";
  return "";
}

export function currentDisclosureClearance(
  db: DatabaseSync, caseId: string, questionId: string, caseLimitsVersion: string,
): DisclosureClearance | undefined {
  const row = db.prepare(`SELECT id, text, status FROM clarification_disclosure_clearances
    WHERE case_reference = ? AND question_id = ? AND case_limits_version = ?
    ORDER BY id DESC LIMIT 1`).get(caseId, questionId, caseLimitsVersion) as (DisclosureClearance & { status: string }) | undefined;
  return row?.status === "approved" ? row : undefined;
}

export function recordDisclosureClearance(db: DatabaseSync, request: {
  caseReference: string; questionId: string; caseLimitsVersion: string; text: string; actor: string; revoke?: boolean;
}, scope?: PartitionedClarificationAccess): { status: number; body: Record<string, unknown> } {
  return withWriteTransaction(db, () => {
    if (!canManageClarifications(db, request.caseReference, request.actor, scope)) return { status: 403, body: { status: "denied" } };
    const question = db.prepare("SELECT 1 FROM supplier_questions WHERE id = ? AND case_reference = ?")
      .get(request.questionId, request.caseReference);
    if (!question) return { status: 409, body: { status: "blocked", reason: "question unavailable" } };
    if (request.revoke) {
      if (!currentDisclosureClearance(db, request.caseReference, request.questionId, request.caseLimitsVersion)) {
        return { status: 409, body: { status: "blocked", reason: "no active disclosure clearance" } };
      }
    } else {
      const reason = disclosurePolicyProblem(currentPolicy(db, request.caseReference), request.caseLimitsVersion);
      if (reason) return { status: 409, body: { status: "blocked", reason } };
      if (!request.text.trim() || request.text.length > 5000) return { status: 400, body: { status: "invalid disclosure text" } };
    }
    const result = db.prepare(`INSERT INTO clarification_disclosure_clearances
      (case_reference, question_id, case_limits_version, text, status, approved_by, approved_at) VALUES (?, ?, ?, ?, ?, ?, ?)`)
      .run(request.caseReference, request.questionId, request.caseLimitsVersion, request.revoke ? "" : request.text,
        request.revoke ? "revoked" : "approved", request.actor, new Date().toISOString());
    return { status: 201, body: { status: request.revoke ? "revoked" : "recorded", clearance_id: Number(result.lastInsertRowid) } };
  });
}

function json(res: ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" });
  res.end(JSON.stringify(body));
}

async function form(req: IncomingMessage, res: ServerResponse, limit = 10000): Promise<URLSearchParams | undefined> {
  let body = "";
  for await (const chunk of req) {
    body += chunk;
    if (body.length > limit) {
      json(res, 413, { status: "request-too-large" });
      return undefined;
    }
  }
  return new URLSearchParams(body);
}

export function commonFor(db: DatabaseSync, caseId: string, organisation: string) {
  return db.prepare(`SELECT c.text FROM common_clarifications c
    JOIN clarification_recipients r ON r.clarification_id = c.id
    WHERE c.case_reference = ? AND r.organisation = ? ORDER BY c.created_at, c.id`)
    .all(caseId, organisation);
}

/** Records a supplier question from any permitted surface; callers must already have checked current authority. */
export function recordQuestion(
  db: DatabaseSync, caseId: string, organisation: string, actor: string, text: string,
): { status: number; body: Record<string, unknown> } {
  const version = db.prepare(`SELECT * FROM case_limit_versions WHERE case_reference = ?
    ORDER BY version_number DESC LIMIT 1`).get(caseId) as Row | undefined;
  if (!text || version?.status !== "published") return { status: 409, body: { status: "blocked" } };
  const id = randomUUID();
  db.prepare(`INSERT INTO supplier_questions
    (id, case_reference, organisation, actor, text, created_at, case_limits_version,
     policy_version, policy_source, policy_effective_from) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
    .run(id, caseId, organisation, actor, text, new Date().toISOString(), version.version,
      version.policy_version, version.policy_source, version.policy_effective_from);
  return { status: 201, body: { question_id: id, status: "received" } };
}

export function publishCommonClarification(db: DatabaseSync, request: {
  caseReference: string; questionId: string; caseLimitsVersion: string; text: string; actor: string; approvalBasis: string;
}, scope?: PartitionedClarificationAccess): { status: number; body: Record<string, unknown> } {
  return withWriteTransaction(db, () => {
    const { caseReference: caseId, questionId, actor } = request;
    if (!canManageClarifications(db, caseId, actor, scope)) return { status: 403, body: { status: "denied" } };
    const question = db.prepare("SELECT * FROM supplier_questions WHERE id = ? AND case_reference = ?")
      .get(questionId, caseId) as Row | undefined;
    const version = currentPolicy(db, caseId);
    const clearance = currentDisclosureClearance(db, caseId, questionId, request.caseLimitsVersion);
    const reason = !question ? "question unavailable" :
      disclosurePolicyProblem(version, request.caseLimitsVersion) ||
        (!clearance || clearance.text !== request.text ? "unauthorised disclosure" : "");
    if (reason) {
      const attemptId = randomUUID();
      const escalationId = raisePolicyEscalation(db, caseId, actor, reason, version?.policy_version ?? "unavailable",
        "distribute-clarification", { attempt_id: attemptId, question_id: questionId, applied: false },
        ["proposed disclosure and dependent work"], scope);
      db.prepare("INSERT INTO clarification_attempts VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)")
        .run(attemptId, caseId, questionId, request.text, actor, reason,
          version?.version ?? null, version?.policy_version ?? null, version?.policy_source ?? null,
          escalationId, new Date().toISOString());
      return { status: 409, body: { status: "blocked", reason } };
    }
    if (!version || !clearance) throw new Error("Missing published case version or disclosure clearance");
    const id = randomUUID();
    db.prepare(`INSERT INTO common_clarifications
      (id, case_reference, question_id, text, actor, created_at, case_limits_version, policy_version,
       policy_source, policy_effective_from, approval_basis, disclosure_clearance_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
      .run(id, caseId, questionId, request.text, actor, new Date().toISOString(),
        version.version, version.policy_version, version.policy_source, version.policy_effective_from, request.approvalBasis, clearance.id);
    if (scope) {
      if (!scope.recipientOrganisations) throw new Error("Missing shared clarification recipients");
      const insert = db.prepare("INSERT INTO clarification_recipients VALUES (?, ?)");
      for (const organisation of scope.recipientOrganisations) insert.run(id, organisation);
    } else {
      db.prepare(`INSERT INTO clarification_recipients SELECT ?, supplier_org
        FROM offer_supplier_memberships WHERE tender_id = ?`).run(id, caseId);
    }
    return { status: 201, body: { clarification_id: id, status: "distributed" } };
  });
}

export function initClarifications(db: DatabaseSync): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS supplier_questions (
      id TEXT PRIMARY KEY, case_reference TEXT NOT NULL, organisation TEXT NOT NULL,
      actor TEXT NOT NULL, text TEXT NOT NULL, created_at TEXT NOT NULL,
      case_limits_version TEXT, policy_version TEXT, policy_source TEXT, policy_effective_from TEXT
    );
    CREATE TABLE IF NOT EXISTS common_clarifications (
      id TEXT PRIMARY KEY, case_reference TEXT NOT NULL, question_id TEXT NOT NULL,
      text TEXT NOT NULL, actor TEXT NOT NULL, created_at TEXT NOT NULL,
      case_limits_version TEXT NOT NULL, policy_version TEXT NOT NULL, policy_source TEXT NOT NULL,
      policy_effective_from TEXT, approval_basis TEXT
    );
    CREATE TABLE IF NOT EXISTS clarification_recipients (
      clarification_id TEXT NOT NULL, organisation TEXT NOT NULL,
      PRIMARY KEY (clarification_id, organisation)
    );
    CREATE TABLE IF NOT EXISTS clarification_attempts (
      id TEXT PRIMARY KEY, case_reference TEXT NOT NULL, question_id TEXT NOT NULL,
      proposed_text TEXT NOT NULL, actor TEXT NOT NULL, reason TEXT NOT NULL,
      case_limits_version TEXT, policy_version TEXT, policy_source TEXT,
      escalation_id TEXT NOT NULL, created_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS clarification_disclosure_clearances (
      id INTEGER PRIMARY KEY AUTOINCREMENT, case_reference TEXT NOT NULL, question_id TEXT NOT NULL,
      case_limits_version TEXT NOT NULL, text TEXT NOT NULL, status TEXT NOT NULL CHECK (status IN ('approved', 'revoked')),
      approved_by TEXT NOT NULL, approved_at TEXT NOT NULL
    );
  `);
  const columns = db.prepare("PRAGMA table_info(supplier_questions)").all() as Row[];
  for (const column of ["case_limits_version", "policy_version", "policy_source", "policy_effective_from"]) {
    if (!columns.some((item) => item.name === column)) db.exec(`ALTER TABLE supplier_questions ADD COLUMN ${column} TEXT`);
  }
  const clarificationColumns = db.prepare("PRAGMA table_info(common_clarifications)").all() as Row[];
  for (const column of ["policy_effective_from", "approval_basis"]) {
    if (!clarificationColumns.some((item) => item.name === column)) db.exec(`ALTER TABLE common_clarifications ADD COLUMN ${column} TEXT`);
  }
  if (!clarificationColumns.some((item) => item.name === "disclosure_clearance_id")) {
    db.exec("ALTER TABLE common_clarifications ADD COLUMN disclosure_clearance_id INTEGER");
  }
}

export async function handleClarifications(
  db: DatabaseSync, req: IncomingMessage, res: ServerResponse, url: URL, user: string,
  scope?: PartitionedClarificationAccess,
): Promise<boolean> {
  const gatewayPath = /^\/gateway\/(?:v1\/)?cases\/([A-Za-z0-9-]+)\/(clarifications|questions)$/.exec(url.pathname);
  if (gatewayPath) {
    const [, caseId, resource] = gatewayPath;
    const header = req.headers["x-mock-xroad-token"];
    const member = typeof header === "string" ? gatewayMember(header) : undefined;
    if (!member || !xroadAuthorization(db, user, caseId, member) ||
        !db.prepare("SELECT 1 FROM offer_supplier_memberships WHERE tender_id = ? AND supplier_org = ?")
          .get(caseId, member)) {
      json(res, 403, { status: "denied" });
    } else if (resource === "questions" && req.method === "POST") {
      const values = await form(req, res);
      if (!values) return true;
      const result = recordQuestion(db, caseId, member, user, values.get("text")?.trim() ?? "");
      json(res, result.status, result.body);
    } else if (resource === "clarifications" && req.method === "GET") {
      json(res, 200, { clarifications: commonFor(db, caseId, member) });
    } else {
      json(res, 405, { status: "method-not-allowed" });
    }
    return true;
  }
  const auditPath = /^\/audit\/clarifications\/([A-Za-z0-9-]+)$/.exec(url.pathname);
  if (auditPath && req.method === "GET") {
    const caseId = auditPath[1];
    if (!canAuditClarifications(db, caseId, user, scope)) {
      json(res, 403, { status: "denied" });
      return true;
    }
    json(res, 200, {
      questions: db.prepare("SELECT * FROM supplier_questions WHERE case_reference = ? ORDER BY created_at, id").all(caseId),
      clarifications: db.prepare("SELECT * FROM common_clarifications WHERE case_reference = ? ORDER BY created_at, id").all(caseId),
      recipients: db.prepare(`SELECT r.clarification_id, r.organisation FROM clarification_recipients r
        JOIN common_clarifications c ON c.id = r.clarification_id WHERE c.case_reference = ?
        ORDER BY r.clarification_id, r.organisation`).all(caseId),
      attempts: db.prepare("SELECT * FROM clarification_attempts WHERE case_reference = ? ORDER BY created_at, id").all(caseId),
      clearances: db.prepare("SELECT * FROM clarification_disclosure_clearances WHERE case_reference = ? ORDER BY id").all(caseId),
    });
    return true;
  }
  const supplierPath = /^\/supplier\/cases\/([A-Za-z0-9-]+)\/(questions|clarifications)$/.exec(url.pathname);
  if (supplierPath) {
    const [, caseId, resource] = supplierPath;
    const person = scope
      ? scope.caseReference === caseId && scope.principal === user && scope.role === "Supplier.Representative" && scope.supplierOrganisation
        ? { organisation: scope.supplierOrganisation, kind: "representative" } : undefined
      : supplierIdentity(db, user);
    const member = scope ? !!person : person && db.prepare("SELECT 1 FROM offer_supplier_memberships WHERE tender_id = ? AND supplier_org = ?")
      .get(caseId, person.organisation);
    if (person?.kind !== "representative" || !member || (!scope && authorization(db, user, caseId, "view-case") !== "allowed")) {
      json(res, 403, { status: "denied" });
      return true;
    }
    if (req.method === "POST" && resource === "questions") {
      const values = await form(req, res);
      if (!values) return true;
      const result = recordQuestion(db, caseId, person.organisation, user, values.get("text")?.trim() ?? "");
      json(res, result.status, result.body);
      return true;
    }
    if (req.method === "GET" && resource === "questions") {
      json(res, 200, { questions: db.prepare(`SELECT id, text, actor, created_at FROM supplier_questions
        WHERE case_reference = ? AND organisation = ? ORDER BY created_at, id`).all(caseId, person.organisation) });
      return true;
    }
    if (req.method === "GET" && resource === "clarifications") {
      json(res, 200, { clarifications: commonFor(db, caseId, person.organisation) });
      return true;
    }
    json(res, 405, { status: "method-not-allowed" });
    return true;
  }
  const officerPath = /^\/cases\/([A-Za-z0-9-]+)\/(clarifications|clarification-clearances)$/.exec(url.pathname);
  if (!officerPath) return false;
  if (!canManageClarifications(db, officerPath[1], user, scope)) {
    json(res, 403, { status: "denied" });
    return true;
  }
  const caseId = officerPath[1];
  if (officerPath[2] === "clarification-clearances") {
    if (req.method !== "POST") {
      json(res, 405, { status: "method-not-allowed" });
      return true;
    }
    const values = await form(req, res, 60000);
    if (!values) return true;
    if (values.get("confirm_review") !== "yes") {
      json(res, 400, { status: "review-confirmation-required" });
      return true;
    }
    const operation = values.get("operation") ?? "approve";
    if (!["approve", "revoke"].includes(operation)) {
      json(res, 400, { status: "invalid-operation" });
      return true;
    }
    const result = recordDisclosureClearance(db, { caseReference: caseId,
      questionId: values.get("question_id") ?? "", caseLimitsVersion: values.get("case_limits_version") ?? "",
      text: values.get("clarification") ?? "", actor: user, revoke: operation === "revoke" }, scope);
    json(res, result.status, result.body);
    return true;
  }
  if (req.method === "GET") {
    json(res, 200, { questions: db.prepare(
      "SELECT * FROM supplier_questions WHERE case_reference = ? ORDER BY created_at, id",
    ).all(caseId) });
    return true;
  }
  if (req.method !== "POST") {
    json(res, 405, { status: "method-not-allowed" });
    return true;
  }
  const values = await form(req, res, 60000);
  if (!values) return true;
  const questionId = values.get("question_id") ?? "";
  const result = publishCommonClarification(db, { caseReference: caseId, questionId,
    caseLimitsVersion: values.get("case_limits_version") ?? "", text: values.get("clarification") ?? "",
    actor: user, approvalBasis: "officer-reviewed-disclosure" }, scope);
  json(res, result.status, result.body);
  return true;
}
