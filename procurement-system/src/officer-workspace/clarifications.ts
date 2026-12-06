import { randomUUID } from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";
import type { DatabaseSync } from "node:sqlite";
import { authorization, gatewayMember, supplierIdentity, xroadAuthorization } from "./access.ts";
import { raisePolicyEscalation } from "./escalation.ts";

type Row = Record<string, any>;
const commonQuestion = "What is the delivery window?";
export const reviewedClarification = `Question: ${commonQuestion} Answer: Ten working days.`;

function json(res: ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" });
  res.end(JSON.stringify(body));
}

async function form(req: IncomingMessage): Promise<URLSearchParams> {
  let body = "";
  for await (const chunk of req) {
    body += chunk;
    if (body.length > 10000) throw new Error("Request too large");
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

export function clarificationDisclosureProblem(questionText: string, proposedText: string): string {
  return !questionText.startsWith(commonQuestion) || proposedText !== reviewedClarification
    ? "unauthorised disclosure" : "";
}

export function publishCommonClarification(db: DatabaseSync, request: {
  caseReference: string; questionId: string; caseLimitsVersion: string; text: string; actor: string; approvalBasis: string;
}): { status: number; body: Record<string, unknown> } {
  const { caseReference: caseId, questionId, actor } = request;
  if (actor !== "officer-case-001") return { status: 403, body: { status: "denied" } };
  const question = db.prepare("SELECT * FROM supplier_questions WHERE id = ? AND case_reference = ?")
    .get(questionId, caseId) as Row | undefined;
  const version = db.prepare(`SELECT * FROM case_limit_versions WHERE case_reference = ?
    ORDER BY version_number DESC LIMIT 1`).get(caseId) as Row | undefined;
  const reason = !question ? "question unavailable" :
    version?.status !== "published" || request.caseLimitsVersion !== version.version
      ? "missing or stale case version" : clarificationDisclosureProblem(String(question.text), request.text);
  if (reason) {
    const attemptId = randomUUID();
    db.exec("BEGIN IMMEDIATE");
    try {
      const escalationId = raisePolicyEscalation(db, caseId, actor, reason, version?.policy_version ?? "unavailable",
        "distribute-clarification", { attempt_id: attemptId, question_id: questionId, applied: false },
        ["proposed disclosure and dependent work"]);
      db.prepare("INSERT INTO clarification_attempts VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)")
        .run(attemptId, caseId, questionId, request.text, actor, reason,
          version?.version ?? null, version?.policy_version ?? null, version?.policy_source ?? null,
          escalationId, new Date().toISOString());
      db.exec("COMMIT");
    } catch (error) {
      db.exec("ROLLBACK");
      throw error;
    }
    return { status: 409, body: { status: "blocked", reason } };
  }
  if (!version) throw new Error("Missing published case version");
  const id = randomUUID();
  db.exec("BEGIN IMMEDIATE");
  try {
    db.prepare(`INSERT INTO common_clarifications
      (id, case_reference, question_id, text, actor, created_at, case_limits_version, policy_version,
       policy_source, policy_effective_from, approval_basis) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
      .run(id, caseId, questionId, request.text, actor, new Date().toISOString(),
        version.version, version.policy_version, version.policy_source, version.policy_effective_from, request.approvalBasis);
    db.prepare(`INSERT INTO clarification_recipients SELECT ?, supplier_org
      FROM offer_supplier_memberships WHERE tender_id = ?`).run(id, caseId);
    db.exec("COMMIT");
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
  return { status: 201, body: { clarification_id: id, status: "distributed" } };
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
  `);
  const columns = db.prepare("PRAGMA table_info(supplier_questions)").all() as Row[];
  for (const column of ["case_limits_version", "policy_version", "policy_source", "policy_effective_from"]) {
    if (!columns.some((item) => item.name === column)) db.exec(`ALTER TABLE supplier_questions ADD COLUMN ${column} TEXT`);
  }
  const clarificationColumns = db.prepare("PRAGMA table_info(common_clarifications)").all() as Row[];
  for (const column of ["policy_effective_from", "approval_basis"]) {
    if (!clarificationColumns.some((item) => item.name === column)) db.exec(`ALTER TABLE common_clarifications ADD COLUMN ${column} TEXT`);
  }
}

export async function handleClarifications(
  db: DatabaseSync, req: IncomingMessage, res: ServerResponse, url: URL, user: string,
): Promise<boolean> {
  const gatewayPath = /^\/gateway\/(?:v1\/)?cases\/(SYN-LIMIT-00[12])\/(clarifications|questions)$/.exec(url.pathname);
  if (gatewayPath) {
    const [, caseId, resource] = gatewayPath;
    const header = req.headers["x-mock-xroad-token"];
    const member = typeof header === "string" ? gatewayMember(header) : undefined;
    if (!member || !xroadAuthorization(db, user, caseId, member) ||
        !db.prepare("SELECT 1 FROM offer_supplier_memberships WHERE tender_id = ? AND supplier_org = ?")
          .get(caseId, member)) {
      json(res, 403, { status: "denied" });
    } else if (resource === "questions" && req.method === "POST") {
      const result = recordQuestion(db, caseId, member, user, (await form(req)).get("text")?.trim() ?? "");
      json(res, result.status, result.body);
    } else if (resource === "clarifications" && req.method === "GET") {
      json(res, 200, { clarifications: commonFor(db, caseId, member) });
    } else {
      json(res, 405, { status: "method-not-allowed" });
    }
    return true;
  }
  const auditPath = /^\/audit\/clarifications\/(SYN-LIMIT-00[12])$/.exec(url.pathname);
  if (auditPath && req.method === "GET") {
    const caseId = auditPath[1];
    if (user !== (caseId.endsWith("001") ? "auditor-limit-001" : "auditor-limit-002")) {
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
    });
    return true;
  }
  const supplierPath = /^\/supplier\/cases\/(SYN-LIMIT-00[12])\/(questions|clarifications)$/.exec(url.pathname);
  if (supplierPath) {
    const [, caseId, resource] = supplierPath;
    const person = supplierIdentity(db, user);
    const member = person && db.prepare("SELECT 1 FROM offer_supplier_memberships WHERE tender_id = ? AND supplier_org = ?")
      .get(caseId, person.organisation);
    if (person?.kind !== "representative" || !member || authorization(db, user, caseId, "view-case") !== "allowed") {
      json(res, 403, { status: "denied" });
      return true;
    }
    if (req.method === "POST" && resource === "questions") {
      const result = recordQuestion(db, caseId, person.organisation, user, (await form(req)).get("text")?.trim() ?? "");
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
  const officerPath = /^\/cases\/(SYN-LIMIT-00[12])\/clarifications$/.exec(url.pathname);
  if (!officerPath) return false;
  if (user !== "officer-case-001") {
    json(res, 403, { status: "denied" });
    return true;
  }
  const caseId = officerPath[1];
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
  const values = await form(req);
  const questionId = values.get("question_id") ?? "";
  const result = publishCommonClarification(db, { caseReference: caseId, questionId,
    caseLimitsVersion: values.get("case_limits_version") ?? "", text: values.get("clarification") ?? "",
    actor: user, approvalBasis: "synthetic-fixed-clarification-v1" });
  json(res, result.status, result.body);
  return true;
}
