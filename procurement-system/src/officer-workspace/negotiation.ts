import { createHash, randomUUID } from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";
import type { DatabaseSync } from "node:sqlite";
import { authorization, gatewayMember, supplierIdentity, xroadAuthorization } from "./access.ts";
import { escalationAuditEvidence, raisePolicyEscalation } from "./escalation.ts";

// Synthetic negotiation policy: system-level rules, case facts, the case negotiation envelope and the deterministic
// gate every negotiation position passes. See docs/decisions/negotiation-policy.md. Nothing here is legal advice
// or authority for a real procurement; the rules await qualified legal review.

type Row = Record<string, any>;
type SourcedRule = { source: string; reading: "checked-text" | "interpretation" };
type TermRule = { label: string; unit: string; minimum: number; maximum: number };
type NegotiationRules = {
  permitted_procedures: ({ procedure: string; condition: string } & SourcedRule)[];
  prohibited_procedures: ({ procedure: string } & SourcedRule)[];
  non_negotiable_subjects: ({ subject: string } & SourcedRule)[];
  conduct: ({ rule: string } & SourcedRule)[];
  negotiable_terms: Record<string, TermRule>;
};
type NegotiationPolicy = {
  policy_version: string; policy_source: string; effective_from: string;
  decision_record: string; legal_text: string; review_status: string; rules: NegotiationRules;
};
type EnvelopeTerm = { baseline: number; minimum: number; maximum: number };

export type NegotiationBasis = { source: string | null; system_version: string | null; case_version: string | null };
export type NegotiationRequest = { term: string; value: number; caseVersion: string };
export type NegotiationBlock = { allowed: false; reason: string; detail: string; basis: NegotiationBasis };
export type NegotiationCheck =
  | { allowed: true; basis: NegotiationBasis; effectiveFrom: string; term: TermRule; baseline: number }
  | NegotiationBlock;

export const NEGOTIATION_POSITION_ACTION = "propose-negotiation-position";
// One scope item, in the words a reviewer reads in the queue: the blocked step and whatever depends on it.
const NEGOTIATION_SCOPE = ["proposed negotiation and dependent work"];
const LEGAL_STATUS = "synthetic-policy-pending-legal-review";
export const negotiationCasePattern = "(SYN-LIMIT-00[12]|SYN-NEG-10[123])";
const casePattern = negotiationCasePattern;
const procedureTypes = [
  "simple-procedure", "open-procedure", "restricted-procedure", "competitive-procedure-with-negotiation",
  "competitive-dialogue", "innovation-partnership", "negotiated-procedure-without-prior-publication",
  "framework-call-off", "dynamic-purchasing-call-off",
];

// Rules shared by every policy version below. Citations are to the Estonian Public Procurement Act (RHS),
// Riigi Teataja redaktsioon 103072026007. "interpretation" marks safeguards borrowed from §§ 70-71, which § 125
// does not itself import; they are applied here as the stricter reading until legal review.
const rules: NegotiationRules = {
  permitted_procedures: [{
    procedure: "simple-procedure",
    condition: "the published procurement documents state the possibility and the conditions of negotiation",
    source: "RHS § 125(6)", reading: "checked-text",
  }],
  prohibited_procedures: [
    { procedure: "open-procedure", source: "RHS § 52(4)", reading: "checked-text" },
    { procedure: "restricted-procedure", source: "RHS § 56(2)", reading: "checked-text" },
  ],
  non_negotiable_subjects: [
    { subject: "minimum-requirements", source: "RHS § 70(2), applied to § 125 by analogy", reading: "interpretation" },
    { subject: "award-criteria", source: "RHS § 70(2), applied to § 125 by analogy", reading: "interpretation" },
    { subject: "final-offers", source: "RHS § 71(1), applied to § 125 by analogy", reading: "interpretation" },
  ],
  conduct: [
    { rule: "every position is sent identically to every eligible supplier", source: "RHS § 3(1), § 70(5) by analogy", reading: "interpretation" },
    { rule: "no disclosure of another supplier's information or of confidential buyer limits", source: "RHS § 70(5) by analogy", reading: "interpretation" },
    { rule: "every position stays inside the recorded case envelope", source: "docs/decisions/negotiation-policy.md", reading: "interpretation" },
    { rule: "an agent proposes only; a human approves the exact message, and no agent accepts terms or awards", source: "docs/decisions/negotiation-policy.md", reading: "interpretation" },
  ],
  negotiable_terms: {
    "delivery-adjustment-units": { label: "delivery adjustment", unit: "units", minimum: 90, maximum: 120 },
  },
};

const policies: NegotiationPolicy[] = [
  { policy_version: "SYS-001", policy_source: "SIM-NEG-001" },
  { policy_version: "SYS-002", policy_source: "SIM-NEG-002" },
].map((policy) => ({
  ...policy, effective_from: "2026-12-05", decision_record: "docs/decisions/negotiation-policy.md",
  legal_text: "https://www.riigiteataja.ee/akt/103072026007", review_status: LEGAL_STATUS, rules,
}));

// Each synthetic case is governed by one system policy version; a case cannot choose or change it.
const cases: Record<string, { policy: string; auditor: string }> = {
  "SYN-LIMIT-001": { policy: "SYS-001", auditor: "auditor-limit-001" },
  "SYN-LIMIT-002": { policy: "SYS-002", auditor: "auditor-limit-002" },
  "SYN-NEG-101": { policy: "SYS-002", auditor: "auditor-negotiation" },
  "SYN-NEG-102": { policy: "SYS-002", auditor: "auditor-negotiation" },
  "SYN-NEG-103": { policy: "SYS-002", auditor: "auditor-negotiation" },
};

export const negotiationCaseReferences = Object.keys(cases);

const sha256 = (value: string) => createHash("sha256").update(value).digest("hex");
const today = () => new Date().toISOString().slice(0, 10);

function policyFor(db: DatabaseSync, caseReference: string): NegotiationPolicy | undefined {
  const row = db.prepare("SELECT * FROM negotiation_policies WHERE policy_version = ?")
    .get(cases[caseReference]?.policy ?? "") as Row | undefined;
  return row && {
    policy_version: row.policy_version, policy_source: row.policy_source, effective_from: row.effective_from,
    decision_record: row.decision_record, legal_text: row.legal_text, review_status: row.review_status,
    rules: JSON.parse(row.rules_json) as NegotiationRules,
  };
}

function currentEnvelope(db: DatabaseSync, caseReference: string): Row | undefined {
  return db.prepare("SELECT * FROM negotiation_envelopes WHERE case_reference = ? ORDER BY version_number DESC LIMIT 1")
    .get(caseReference) as Row | undefined;
}

// The deterministic gate. It reads only recorded facts: never a model output, a request field or earlier research.
// Anything missing or uncertain resolves to a block.
function negotiationPermission(db: DatabaseSync, caseReference: string):
  NegotiationBlock | { allowed: true; basis: NegotiationBasis; policy: NegotiationPolicy; envelope: Row } {
  const policy = policyFor(db, caseReference);
  const envelope = currentEnvelope(db, caseReference);
  const basis: NegotiationBasis = {
    source: policy?.policy_source ?? null, system_version: policy?.policy_version ?? null,
    case_version: envelope?.version ?? null,
  };
  const block = (reason: string, detail: string): NegotiationBlock => ({ allowed: false, reason, detail, basis });
  const unverified = (detail: string) => block("unverified negotiation permission", detail);
  if (!policy || policy.effective_from > today()) return unverified("no effective system negotiation policy applies to this case");
  const facts = db.prepare("SELECT * FROM negotiation_case_facts WHERE case_reference = ?").get(caseReference) as Row | undefined;
  if (!facts) return unverified("procedure type and publication state are not recorded");
  const prohibited = policy.rules.prohibited_procedures.find((rule) => rule.procedure === facts.procedure_type);
  if (prohibited) return block("negotiation prohibited in this procedure", `${facts.procedure_type}: ${prohibited.source}`);
  if (!policy.rules.permitted_procedures.some((rule) => rule.procedure === facts.procedure_type)) {
    return unverified(`no decision covers negotiation in ${facts.procedure_type}`);
  }
  if (!facts.documents_published) return unverified("the procurement documents are not published");
  if (!facts.negotiation_conditions) return unverified("the published documents do not state the possibility and conditions of negotiation");
  if (db.prepare("SELECT 1 FROM negotiation_closures WHERE case_reference = ?").get(caseReference)) {
    return block("final offers are not negotiated", "negotiation is closed and final offers were invited");
  }
  if (!envelope || envelope.status !== "published") return block("missing negotiation envelope", "no negotiation envelope is recorded for this case");
  return { allowed: true, basis, policy, envelope };
}

// Whether negotiation is permitted on the case at all, before any position is drafted.
export function checkNegotiationPermission(db: DatabaseSync, caseReference: string): NegotiationBlock | { allowed: true; basis: NegotiationBasis } {
  const permission = negotiationPermission(db, caseReference);
  return permission.allowed ? { allowed: true, basis: permission.basis } : permission;
}

export function checkNegotiation(db: DatabaseSync, caseReference: string, request: NegotiationRequest): NegotiationCheck {
  const permission = negotiationPermission(db, caseReference);
  if (!permission.allowed) return permission;
  const { policy, envelope, basis } = permission;
  const block = (reason: string, detail: string): NegotiationBlock => ({ allowed: false, reason, detail, basis });
  if (policy.rules.non_negotiable_subjects.some((rule) => rule.subject === request.term)) {
    return block("term is not negotiable", `${request.term} is not negotiable under ${policy.policy_version}`);
  }
  const systemTerm = policy.rules.negotiable_terms[request.term];
  const caseTerm = (JSON.parse(envelope.terms_json) as Record<string, EnvelopeTerm>)[request.term];
  if (!systemTerm || !caseTerm) return block("term outside negotiation envelope", `${request.term} is not in the recorded envelope`);
  if (request.caseVersion !== envelope.version) return block("stale negotiation envelope version", `current version is ${envelope.version}`);
  if (!Number.isSafeInteger(request.value)) return block("invalid negotiation position", "the position is not a whole number");
  if (request.value < systemTerm.minimum || request.value > systemTerm.maximum) {
    return block("system limit exceeded", `${policy.policy_version} permits ${request.term} only within its system bounds`);
  }
  if (request.value < caseTerm.minimum || request.value > caseTerm.maximum) {
    return block("published case limit exceeded", `${envelope.version} narrows ${request.term} below the requested position`);
  }
  return { allowed: true, basis, effectiveFrom: policy.effective_from, term: systemTerm, baseline: caseTerm.baseline };
}

// Records a blocked attempt with its governing versions and refers it to a human. Nothing takes effect.
export function blockNegotiation(db: DatabaseSync, attempt: {
  caseReference: string; actor: string; action: string; reason: string; detail: string; basis: NegotiationBasis;
  term?: string; value?: number; runId?: string; scope?: string[];
}): string {
  const attemptId = randomUUID();
  db.exec("BEGIN IMMEDIATE");
  try {
    const escalationId = raisePolicyEscalation(db, attempt.caseReference, attempt.actor, attempt.reason,
      attempt.basis.system_version ?? "no-applicable-policy", attempt.action, {
        attempt_id: attemptId, action: attempt.action, applied: false, detail: attempt.detail,
        policy_basis: attempt.basis, run_id: attempt.runId ?? null,
      }, attempt.scope ?? NEGOTIATION_SCOPE);
    db.prepare(`INSERT INTO negotiation_attempts (id, case_reference, action, term, value, actor, reason, detail,
      policy_source, policy_version, case_version, escalation_id, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
      .run(attemptId, attempt.caseReference, attempt.action, attempt.term ?? null,
        Number.isSafeInteger(attempt.value) ? attempt.value! : null, attempt.actor, attempt.reason, attempt.detail,
        attempt.basis.source, attempt.basis.system_version, attempt.basis.case_version, escalationId, new Date().toISOString());
    db.exec("COMMIT");
    return escalationId;
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
}

// The only text a supplier receives. It is rendered from recorded facts, so it cannot carry another supplier's
// information, the envelope bounds or an acceptance.
export function renderPositionMessage(caseReference: string, term: { label: string; unit: string }, baseline: number, value: number): string {
  return `Negotiation position for ${caseReference}: the buyer proposes a ${term.label} of ${value} ${term.unit} in place of ` +
    `${baseline} ${term.unit}. The same position is sent to every eligible supplier. It is a proposal under the published ` +
    "negotiation conditions; it does not accept any offer and it is not an award.";
}

export const messageHash = sha256;

// What the buyer's own agent may see to draft a position: the recorded envelope term and the published conditions.
// It contains no supplier data. Returns undefined when the term is not in the current envelope.
export function negotiationTermContext(db: DatabaseSync, caseReference: string, term: string) {
  const policy = policyFor(db, caseReference);
  const envelope = currentEnvelope(db, caseReference);
  const facts = db.prepare("SELECT negotiation_conditions FROM negotiation_case_facts WHERE case_reference = ?").get(caseReference) as Row | undefined;
  const systemTerm = policy?.rules.negotiable_terms[term];
  const caseTerm = envelope && (JSON.parse(envelope.terms_json) as Record<string, EnvelopeTerm>)[term];
  if (!systemTerm || !caseTerm || !envelope || !facts) return undefined;
  return { caseVersion: String(envelope.version), label: systemTerm.label, unit: systemTerm.unit, baseline: caseTerm.baseline,
    minimum: caseTerm.minimum, maximum: caseTerm.maximum, conditions: String(facts.negotiation_conditions) };
}

// Sends one position to every eligible supplier, or blocks and escalates it. Callers must already have established
// that `actor` is the authorised human; agents reach this only through an approved proposal.
export function recordNegotiationPosition(db: DatabaseSync, request: NegotiationRequest & {
  caseReference: string; actor: string; approvalBasis: string; message?: string; runId?: string;
}): { status: 201 | 409; body: Record<string, unknown> } {
  const { caseReference, actor } = request;
  const check = checkNegotiation(db, caseReference, request);
  const recipients = (db.prepare("SELECT supplier_org FROM offer_supplier_memberships WHERE tender_id = ? ORDER BY supplier_org")
    .all(caseReference) as Row[]).map((row) => String(row.supplier_org));
  const message = check.allowed ? renderPositionMessage(caseReference, check.term, check.baseline, request.value) : "";
  const blocked = !check.allowed ? check
    : !recipients.length ? { reason: "no eligible suppliers", detail: "no eligible supplier is recorded for this case", basis: check.basis }
      : request.message !== undefined && request.message !== message
        ? { reason: "approved message no longer matches the recorded facts", detail: "the approved text differs from the current rendering", basis: check.basis }
        : undefined;
  if (blocked || !check.allowed) {
    const escalationId = blockNegotiation(db, { caseReference, actor, action: NEGOTIATION_POSITION_ACTION,
      reason: blocked!.reason, detail: blocked!.detail, basis: blocked!.basis, term: request.term, value: request.value, runId: request.runId });
    return { status: 409, body: { status: "blocked", reason: blocked!.reason, escalation_id: escalationId, policy_basis: blocked!.basis } };
  }
  const id = randomUUID();
  db.exec("BEGIN IMMEDIATE");
  try {
    const number = Number((db.prepare("SELECT COUNT(*) AS count FROM negotiation_positions WHERE case_reference = ?")
      .get(caseReference) as Row).count) + 1;
    db.prepare(`INSERT INTO negotiation_positions (id, case_reference, number, term, value, baseline, message, message_sha256,
      policy_source, policy_version, policy_effective_from, case_version, approval_basis, actor, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
      .run(id, caseReference, number, request.term, request.value, check.baseline, message, sha256(message),
        check.basis.source, check.basis.system_version, check.effectiveFrom, check.basis.case_version,
        request.approvalBasis, actor, new Date().toISOString());
    const insert = db.prepare("INSERT INTO negotiation_position_recipients VALUES (?, ?)");
    for (const organisation of recipients) insert.run(id, organisation);
    db.exec("COMMIT");
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
  return { status: 201, body: { status: "sent", position_id: id, policy_basis: check.basis, recipients, legal_status: LEGAL_STATUS } };
}

export function messagesFor(db: DatabaseSync, caseReference: string, organisation: string) {
  return db.prepare(`SELECT p.number, p.message AS text, p.created_at AS sent_at FROM negotiation_positions p
    JOIN negotiation_position_recipients r ON r.position_id = p.id
    WHERE p.case_reference = ? AND r.organisation = ? ORDER BY p.number`).all(caseReference, organisation);
}

function envelopeEvidence(row: Row) {
  return {
    version: row.version, status: row.status, policy_version: row.policy_version, policy_source: row.policy_source,
    policy_effective_from: row.policy_effective_from, terms: JSON.parse(row.terms_json) as Record<string, EnvelopeTerm>,
    visibility: "internal", amendment_reason: row.amendment_reason ?? null, created_by: row.created_by, created_at: row.created_at,
  };
}

export function negotiationEvidence(db: DatabaseSync, caseReference: string): Record<string, unknown> {
  const envelopes = db.prepare("SELECT * FROM negotiation_envelopes WHERE case_reference = ? ORDER BY version_number")
    .all(caseReference) as Row[];
  const facts = db.prepare("SELECT * FROM negotiation_case_facts WHERE case_reference = ?").get(caseReference) as Row | undefined;
  const recipients = db.prepare("SELECT organisation FROM negotiation_position_recipients WHERE position_id = ? ORDER BY organisation");
  const decision = db.prepare(`SELECT decided_by, output_hash, decided_at FROM agent_run_decisions
    WHERE run_id = ? AND decision = 'approved' ORDER BY id DESC LIMIT 1`);
  return {
    case: { reference: caseReference },
    system_policy: policyFor(db, caseReference) ?? null,
    procedure: facts ? {
      procedure_type: facts.procedure_type, documents_published: !!facts.documents_published,
      documents_reference: facts.documents_reference, negotiation_conditions: facts.negotiation_conditions,
      recorded_by: facts.recorded_by, recorded_at: facts.recorded_at,
    } : null,
    envelope: { current_version: envelopes.at(-1)?.version ?? null, versions: envelopes.map(envelopeEvidence) },
    closed: db.prepare("SELECT closed_by, closed_at FROM negotiation_closures WHERE case_reference = ?").get(caseReference) ?? null,
    // Other work on the case, so a reader can see that a blocked negotiation step did not stop it.
    workflow: escalationAuditEvidence(db, caseReference).workflow,
    positions: (db.prepare("SELECT * FROM negotiation_positions WHERE case_reference = ? ORDER BY number").all(caseReference) as Row[])
      .map((row) => ({
        id: row.id, number: row.number, term: row.term, value: row.value, baseline: row.baseline,
        message: row.message, message_sha256: row.message_sha256,
        policy_basis: { source: row.policy_source, system_version: row.policy_version, case_version: row.case_version },
        policy_effective_from: row.policy_effective_from, legal_status: LEGAL_STATUS,
        approval_basis: row.approval_basis, actor: row.actor, created_at: row.created_at,
        human_approval: String(row.approval_basis).startsWith("agent-run:")
          ? decision.get(String(row.approval_basis).slice("agent-run:".length)) ?? null : null,
        recipients: (recipients.all(row.id) as Row[]).map((item) => item.organisation),
      })),
    attempts: (db.prepare("SELECT * FROM negotiation_attempts WHERE case_reference = ? ORDER BY created_at, id").all(caseReference) as Row[])
      .map((row) => ({
        id: row.id, action: row.action, term: row.term, value: row.value, actor: row.actor, reason: row.reason,
        detail: row.detail, took_effect: false, escalation_id: row.escalation_id, created_at: row.created_at,
        policy_basis: { source: row.policy_source, system_version: row.policy_version, case_version: row.case_version },
      })),
    escalations: (db.prepare(`SELECT e.id, e.reason, e.status, e.blocking_scope, e.responsible_role FROM escalations e
      JOIN negotiation_attempts a ON a.escalation_id = e.id WHERE e.case_reference = ? ORDER BY e.raised_at, e.id`)
      .all(caseReference) as Row[]).map((row) => ({ ...row, blocking_scope: JSON.parse(row.blocking_scope) as string[] })),
  };
}

export function initNegotiation(db: DatabaseSync): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS negotiation_policies (
      policy_version TEXT PRIMARY KEY, policy_source TEXT NOT NULL, effective_from TEXT NOT NULL,
      decision_record TEXT NOT NULL, legal_text TEXT NOT NULL, review_status TEXT NOT NULL, rules_json TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS negotiation_case_facts (
      case_reference TEXT PRIMARY KEY REFERENCES cases(reference), procedure_type TEXT NOT NULL,
      documents_published INTEGER NOT NULL, documents_reference TEXT NOT NULL, negotiation_conditions TEXT NOT NULL,
      recorded_by TEXT NOT NULL, recorded_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS negotiation_envelopes (
      case_reference TEXT NOT NULL REFERENCES cases(reference), version_number INTEGER NOT NULL, version TEXT NOT NULL,
      status TEXT NOT NULL, policy_version TEXT NOT NULL, policy_source TEXT NOT NULL, policy_effective_from TEXT NOT NULL,
      terms_json TEXT NOT NULL, amendment_reason TEXT, created_by TEXT NOT NULL, created_at TEXT NOT NULL,
      PRIMARY KEY (case_reference, version_number), UNIQUE (case_reference, version)
    );
    CREATE TABLE IF NOT EXISTS negotiation_closures (
      case_reference TEXT PRIMARY KEY REFERENCES cases(reference), closed_by TEXT NOT NULL, closed_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS negotiation_positions (
      id TEXT PRIMARY KEY, case_reference TEXT NOT NULL REFERENCES cases(reference), number INTEGER NOT NULL,
      term TEXT NOT NULL, value INTEGER NOT NULL, baseline INTEGER NOT NULL, message TEXT NOT NULL, message_sha256 TEXT NOT NULL,
      policy_source TEXT NOT NULL, policy_version TEXT NOT NULL, policy_effective_from TEXT NOT NULL, case_version TEXT NOT NULL,
      approval_basis TEXT NOT NULL, actor TEXT NOT NULL, created_at TEXT NOT NULL, UNIQUE (case_reference, number)
    );
    CREATE TABLE IF NOT EXISTS negotiation_position_recipients (
      position_id TEXT NOT NULL REFERENCES negotiation_positions(id), organisation TEXT NOT NULL,
      PRIMARY KEY (position_id, organisation)
    );
    CREATE TABLE IF NOT EXISTS negotiation_attempts (
      id TEXT PRIMARY KEY, case_reference TEXT NOT NULL REFERENCES cases(reference), action TEXT NOT NULL,
      term TEXT, value INTEGER, actor TEXT NOT NULL, reason TEXT NOT NULL, detail TEXT NOT NULL,
      policy_source TEXT, policy_version TEXT, case_version TEXT, escalation_id TEXT NOT NULL, created_at TEXT NOT NULL
    );
  `);
  const insertPolicy = db.prepare("INSERT OR IGNORE INTO negotiation_policies VALUES (?, ?, ?, ?, ?, ?, ?)");
  for (const policy of policies) {
    insertPolicy.run(policy.policy_version, policy.policy_source, policy.effective_from, policy.decision_record,
      policy.legal_text, policy.review_status, JSON.stringify(policy.rules));
  }
  const insertCase = db.prepare("INSERT OR IGNORE INTO cases VALUES (?, ?, ?, 1, ?)");
  const insertMember = db.prepare("INSERT OR IGNORE INTO offer_supplier_memberships VALUES (?, ?)");
  for (const reference of Object.keys(cases).filter((item) => item.startsWith("SYN-NEG-"))) {
    insertCase.run(reference, "synthetic negotiation-policy fixture", "system-negotiation-fixture", new Date().toISOString());
    for (const organisation of ["org-amber-pine", "org-silver-birch"]) insertMember.run(reference, organisation);
  }
}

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

const wholeNumber = (value: string | null) => value !== null && /^\d{1,9}$/.test(value) ? Number(value) : undefined;

function escape(value: unknown): string {
  return String(value).replace(/[&<>"']/g, (char) => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
  })[char]!);
}

function officerPage(db: DatabaseSync, caseReference: string): string {
  const policy = policyFor(db, caseReference);
  const facts = db.prepare("SELECT * FROM negotiation_case_facts WHERE case_reference = ?").get(caseReference) as Row | undefined;
  const envelope = currentEnvelope(db, caseReference);
  const terms = envelope ? Object.entries(JSON.parse(envelope.terms_json) as Record<string, EnvelopeTerm>) : [];
  const positions = db.prepare("SELECT number, message, case_version FROM negotiation_positions WHERE case_reference = ? ORDER BY number")
    .all(caseReference) as Row[];
  const attempts = db.prepare("SELECT action, reason, detail, escalation_id FROM negotiation_attempts WHERE case_reference = ? ORDER BY created_at, id")
    .all(caseReference) as Row[];
  const permission = checkNegotiationPermission(db, caseReference);
  const sourced = (items: (SourcedRule & Record<string, string>)[], key: string) => items
    .map((item) => `<li>${escape(item[key])} — ${escape(item.source)} (${escape(item.reading)})</li>`).join("");
  const termOptions = Object.keys(policy?.rules.negotiable_terms ?? {}).map((term) => `<option>${escape(term)}</option>`).join("");
  const versionField = `<input type="hidden" name="case_version" value="${escape(envelope?.version ?? "")}">`;
  const title = `Negotiation — ${caseReference}`;
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>${escape(title)}</title></head>
    <body><header>Synthetic procurement workspace — local demonstration only; not a real procurement</header>
    <main><h1>${escape(title)}</h1>
    <p>These rules are a synthetic implementation policy pending qualified legal review. They are not legal advice and do not
      authorise negotiation in a real procurement.</p>
    <h2>System negotiation rules</h2>
    ${policy ? `<p>Version ${escape(policy.policy_version)} from ${escape(policy.policy_source)}, effective ${escape(policy.effective_from)}.
      Decision record: ${escape(policy.decision_record)}. Legal text: <a href="${escape(policy.legal_text)}">${escape(policy.legal_text)}</a>.</p>
      <h3>Permitted</h3><ul>${policy.rules.permitted_procedures.map((rule) =>
        `<li>${escape(rule.procedure)}, when ${escape(rule.condition)} — ${escape(rule.source)} (${escape(rule.reading)})</li>`).join("")}</ul>
      <h3>Prohibited</h3><ul>${sourced(policy.rules.prohibited_procedures, "procedure")}</ul>
      <p>Every other procedure type is blocked until a decision covers it.</p>
      <h3>Never negotiable</h3><ul>${sourced(policy.rules.non_negotiable_subjects, "subject")}</ul>
      <h3>Conduct</h3><ul>${sourced(policy.rules.conduct, "rule")}</ul>
      <h3>Negotiable terms and system bounds</h3><ul>${Object.entries(policy.rules.negotiable_terms).map(([term, rule]) =>
        `<li>${escape(term)}: ${escape(rule.minimum)}..${escape(rule.maximum)} ${escape(rule.unit)}</li>`).join("")}</ul>`
      : "<p>No system negotiation policy applies to this case.</p>"}
    <h2>Case record</h2>
    <p>Procedure: ${facts ? `${escape(facts.procedure_type)}; documents ${facts.documents_published ? "published" : "not published"}
      (${escape(facts.documents_reference)}); negotiation conditions: ${escape(facts.negotiation_conditions || "none stated")}` : "not recorded"}</p>
    <p>Negotiation envelope (internal, never shown to suppliers): ${envelope
      ? `${escape(envelope.version)} — ${terms.map(([term, bounds]) => `${escape(term)} ${bounds.minimum}..${bounds.maximum}, current value ${bounds.baseline}`).join("; ")}`
      : "not recorded"}</p>
    <p>Negotiation is currently ${permission.allowed ? "permitted within the envelope" : `blocked: ${escape(permission.reason)} (${escape(permission.detail)})`}.</p>
    ${facts ? "" : `<form method="post" action="/negotiation/${caseReference}/procedure"><h3>Record procedure and publication</h3>
      <label>Procedure type <select name="procedure_type">${procedureTypes.map((type) => `<option>${escape(type)}</option>`).join("")}</select></label>
      <label>Procurement documents published <select name="documents_published"><option>yes</option><option>no</option></select></label>
      <label>Published documents reference <input name="documents_reference"></label>
      <label>Negotiation possibility and conditions stated in the documents <textarea name="negotiation_conditions"></textarea></label>
      <button>Record and lock</button></form>`}
    <form method="post" action="/negotiation/${caseReference}/envelope"><h3>${envelope ? "Publish a narrowing amendment" : "Publish the negotiation envelope"}</h3>
      <input type="hidden" name="policy_version" value="${escape(policy?.policy_version ?? "")}">
      ${envelope ? `<input type="hidden" name="current_case_version" value="${escape(envelope.version)}">
        <label>Formal amendment reason <input name="reason" required></label>` : ""}
      <label>Published case version <input name="case_version" required></label>
      <label>Term <select name="term">${termOptions}</select></label>
      <label>Current value <input name="baseline" type="number" min="0" required></label>
      <label>Minimum <input name="minimum" type="number" min="0" required></label>
      <label>Maximum <input name="maximum" type="number" min="0" required></label><button>Publish</button></form>
    ${envelope ? `<form method="post" action="/negotiation/${caseReference}/positions"><h3>Send a position to every eligible supplier</h3>${versionField}
      <label>Term <select name="term">${termOptions}</select></label>
      <label>Proposed value <input name="value" type="number" min="0" required></label><button>Check and send</button></form>
      <form method="post" action="/cases/${caseReference}/negotiation-agent"><h3>Ask the Buyer agent to draft a position</h3>
      <input type="hidden" name="operation" value="draft"><label>Term <select name="term">${termOptions}</select></label>
      <label>Objective <input name="objective" required maxlength="1000"></label><button>Draft for review</button></form>
      <p>Agent drafts are reviewed, approved by exact hash and applied at <a href="/cases/${caseReference}/negotiation-agent">the agent run list</a>.</p>
      <form method="post" action="/negotiation/${caseReference}/close"><button>Close negotiation and invite final offers</button></form>` : ""}
    <h2>Positions sent</h2>${positions.length ? `<ol>${positions.map((item) =>
      `<li>${escape(item.message)} (case version ${escape(item.case_version)})</li>`).join("")}</ol>` : "<p>None.</p>"}
    <h2>Blocked attempts</h2>${attempts.length ? `<ul>${attempts.map((item) =>
      `<li>${escape(item.action)}: ${escape(item.reason)} — ${escape(item.detail)} (escalation ${escape(item.escalation_id)})</li>`).join("")}</ul>` : "<p>None.</p>"}
    </main></body></html>`;
}

function recordProcedure(db: DatabaseSync, caseReference: string, user: string, values: URLSearchParams) {
  const procedureType = values.get("procedure_type") ?? "";
  const published = values.get("documents_published");
  const reference = values.get("documents_reference")?.trim() ?? "";
  const conditions = values.get("negotiation_conditions")?.trim() ?? "";
  if (!procedureTypes.includes(procedureType) || !["yes", "no"].includes(published ?? "") ||
      reference.length > 200 || conditions.length > 2000 || (published === "yes" && !reference)) {
    return { status: 400, body: { status: "invalid-procedure-record" } };
  }
  if (db.prepare("SELECT 1 FROM negotiation_case_facts WHERE case_reference = ?").get(caseReference)) {
    return { status: 409, body: { status: "conflict", reason: "the procedure record is locked" } };
  }
  db.prepare("INSERT INTO negotiation_case_facts VALUES (?, ?, ?, ?, ?, ?, ?)")
    .run(caseReference, procedureType, Number(published === "yes"), reference, conditions, user, new Date().toISOString());
  return { status: 201, body: { status: "recorded", case_id: caseReference, procedure_type: procedureType } };
}

// Publishes the first envelope or a formal amendment. A case may only narrow: it cannot add a term the system
// rules do not list, exceed the system bounds, or widen an earlier published version.
function publishEnvelope(db: DatabaseSync, caseReference: string, user: string, values: URLSearchParams) {
  const policy = policyFor(db, caseReference);
  const version = values.get("case_version") ?? "";
  const term = values.get("term") ?? "";
  const [baseline, minimum, maximum] = ["baseline", "minimum", "maximum"].map((key) => wholeNumber(values.get(key)));
  if (!policy || values.get("policy_version") !== policy.policy_version || policy.effective_from > today()) {
    return { status: 400, body: { status: "invalid-or-inapplicable-policy" } };
  }
  if (!/^[A-Z0-9][A-Z0-9-]{2,39}$/.test(version) || !term || baseline === undefined || minimum === undefined ||
      maximum === undefined || minimum > maximum) {
    return { status: 400, body: { status: "invalid-envelope" } };
  }
  const latest = currentEnvelope(db, caseReference);
  const reason = values.get("reason")?.trim() ?? "";
  if (db.prepare("SELECT 1 FROM negotiation_envelopes WHERE case_reference = ? AND version = ?").get(caseReference, version) ||
      (latest && (values.get("current_case_version") !== latest.version || !reason || reason.length > 500))) {
    return { status: 409, body: { status: "conflict-or-invalid-amendment", case_version: latest?.version ?? null } };
  }
  const systemTerm = policy.rules.negotiable_terms[term];
  const previous = latest && (JSON.parse(latest.terms_json) as Record<string, EnvelopeTerm>)[term];
  if (previous && previous.baseline !== baseline) {
    return { status: 409, body: { status: "conflict-or-invalid-amendment", case_version: latest.version } };
  }
  const blocked = !systemTerm ? "term is not negotiable"
    : minimum < systemTerm.minimum || maximum > systemTerm.maximum ? "case-limit-exceeds-system-limit"
      : latest && (!previous || minimum < previous.minimum || maximum > previous.maximum) ? "case-limit-widening-prohibited" : "";
  const basis = { source: policy.policy_source, system_version: policy.policy_version, case_version: latest?.version ?? null };
  if (blocked) {
    const escalationId = blockNegotiation(db, { caseReference, actor: user, action: "publish-negotiation-envelope",
      reason: blocked, detail: `requested ${term} ${minimum}..${maximum} as ${version}`, basis, term, scope: ["case-limit-amendment"] });
    return { status: 409, body: { status: "blocked", reason: blocked, escalation_id: escalationId, case_version: latest?.version ?? null } };
  }
  db.exec("BEGIN IMMEDIATE");
  try {
    db.prepare("UPDATE negotiation_envelopes SET status = 'superseded' WHERE case_reference = ?").run(caseReference);
    db.prepare("INSERT INTO negotiation_envelopes VALUES (?, ?, ?, 'published', ?, ?, ?, ?, ?, ?, ?)")
      .run(caseReference, Number(latest?.version_number ?? 0) + 1, version, policy.policy_version, policy.policy_source,
        policy.effective_from, JSON.stringify({ [term]: { baseline, minimum, maximum } }), latest ? reason : null,
        user, new Date().toISOString());
    db.exec("COMMIT");
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
  return { status: 201, body: { status: "published", case_id: caseReference, policy_version: policy.policy_version, case_version: version } };
}

// One supplier's side of the case correspondence: its own questions, the common clarifications it received and the
// negotiation positions it received. `supplier` is an organisation, or an identity for a party with no organisation.
function supplierCorrespondence(db: DatabaseSync, caseReference: string, supplier: string) {
  return {
    questions: db.prepare(`SELECT id, text, actor, created_at FROM supplier_questions
      WHERE case_reference = ? AND (organisation = ? OR actor = ?) ORDER BY created_at, id`).all(caseReference, supplier, supplier),
    clarifications: db.prepare(`SELECT c.text, c.created_at AS distributed_at FROM common_clarifications c
      JOIN clarification_recipients r ON r.clarification_id = c.id
      WHERE c.case_reference = ? AND r.organisation = ? ORDER BY c.created_at, c.id`).all(caseReference, supplier),
    negotiation_positions: messagesFor(db, caseReference, supplier),
  };
}

export async function handleNegotiation(
  db: DatabaseSync, req: IncomingMessage, res: ServerResponse, url: URL, user: string,
): Promise<boolean> {
  const correspondencePath = new RegExp(`^/supplier/cases/${casePattern}/correspondence$`).exec(url.pathname);
  if (correspondencePath) {
    const person = supplierIdentity(db, user);
    const member = person && db.prepare("SELECT 1 FROM offer_supplier_memberships WHERE tender_id = ? AND supplier_org = ?")
      .get(correspondencePath[1], person.organisation);
    if (person?.kind !== "representative" || !member || authorization(db, user, correspondencePath[1], "view-case") !== "allowed") {
      json(res, 403, { status: "denied" });
    } else if (req.method !== "GET") {
      json(res, 405, { status: "method-not-allowed" });
    } else {
      json(res, 200, { case_id: correspondencePath[1], ...supplierCorrespondence(db, correspondencePath[1], person.organisation) });
    }
    return true;
  }
  const tracePath = new RegExp(`^/audit/correspondence/${casePattern}/([a-z0-9-]{1,80})$`).exec(url.pathname);
  if (tracePath) {
    const [, caseReference, supplier] = tracePath;
    if (req.method !== "GET" || user !== cases[caseReference].auditor) {
      json(res, 403, { status: "denied" });
    } else {
      json(res, 200, {
        case_id: caseReference, supplier,
        eligible: !!db.prepare("SELECT 1 FROM offer_supplier_memberships WHERE tender_id = ? AND supplier_org = ?").get(caseReference, supplier),
        ...supplierCorrespondence(db, caseReference, supplier),
        // Questions carry the asking identity, so a supplier agent's questions are attributable. The product does
        // not log what an agent read through the gateway.
        gateway_reads_recorded: false,
      });
    }
    return true;
  }
  const gatewayPath = new RegExp(`^/gateway/(?:v1/)?cases/${casePattern}/(negotiation|correspondence)$`).exec(url.pathname);
  if (gatewayPath) {
    const header = req.headers["x-mock-xroad-token"];
    const member = typeof header === "string" ? gatewayMember(header) : undefined;
    if (!member || !xroadAuthorization(db, user, gatewayPath[1], member) ||
        !db.prepare("SELECT 1 FROM offer_supplier_memberships WHERE tender_id = ? AND supplier_org = ?").get(gatewayPath[1], member)) {
      json(res, 403, { status: "denied" });
    } else if (req.method !== "GET") {
      json(res, 405, { status: "method-not-allowed" });
    } else {
      json(res, 200, { ...(gatewayPath[2] === "negotiation" ? { messages: messagesFor(db, gatewayPath[1], member) }
        : { case_id: gatewayPath[1], ...supplierCorrespondence(db, gatewayPath[1], member) }),
        gateway_trace: { member, authorization: "allowed" } });
    }
    return true;
  }
  const supplierPath = new RegExp(`^/supplier/cases/${casePattern}/negotiation$`).exec(url.pathname);
  if (supplierPath) {
    const person = supplierIdentity(db, user);
    const member = person && db.prepare("SELECT 1 FROM offer_supplier_memberships WHERE tender_id = ? AND supplier_org = ?")
      .get(supplierPath[1], person.organisation);
    if (person?.kind !== "representative" || !member || authorization(db, user, supplierPath[1], "view-case") !== "allowed") {
      json(res, 403, { status: "denied" });
    } else if (req.method !== "GET") {
      json(res, 405, { status: "method-not-allowed" });
    } else {
      json(res, 200, { messages: messagesFor(db, supplierPath[1], person.organisation) });
    }
    return true;
  }
  const auditPath = new RegExp(`^/audit/negotiation/${casePattern}$`).exec(url.pathname);
  if (auditPath) {
    if (req.method !== "GET" || user !== cases[auditPath[1]].auditor) json(res, 403, { status: "denied" });
    else json(res, 200, negotiationEvidence(db, auditPath[1]));
    return true;
  }
  const pagePath = new RegExp(`^/cases/${casePattern}/negotiation$`).exec(url.pathname);
  if (pagePath && req.method === "GET") {
    const allowed = user === "officer-case-001";
    res.writeHead(allowed ? 200 : 403, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" });
    res.end(allowed ? officerPage(db, pagePath[1]) : "<!doctype html><title>Denied</title><p>Officer access is required.</p>");
    return true;
  }
  const officerPath = new RegExp(`^/negotiation/${casePattern}(?:/(procedure|envelope|positions|close))?$`).exec(url.pathname);
  if (!officerPath) return false;
  const [, caseReference, resource] = officerPath;
  if (user !== "officer-case-001") {
    json(res, 403, { status: "denied" });
    return true;
  }
  if (!resource) {
    if (req.method === "GET") json(res, 200, negotiationEvidence(db, caseReference));
    else json(res, 405, { status: "method-not-allowed" });
    return true;
  }
  if (req.method !== "POST") {
    json(res, 405, { status: "method-not-allowed" });
    return true;
  }
  const values = await form(req);
  if (resource === "procedure") {
    const result = recordProcedure(db, caseReference, user, values);
    json(res, result.status, result.body);
  } else if (resource === "envelope") {
    const result = publishEnvelope(db, caseReference, user, values);
    json(res, result.status, result.body);
  } else if (resource === "close") {
    db.prepare("INSERT OR IGNORE INTO negotiation_closures VALUES (?, ?, ?)").run(caseReference, user, new Date().toISOString());
    json(res, 200, { status: "closed", case_id: caseReference });
  } else {
    const term = values.get("term") ?? "";
    const value = wholeNumber(values.get("value")) ?? Number.NaN;
    if (["override_mandatory_legal_check", "legal_permission", "waive_guardrail"].some((key) => values.has(key))) {
      const basis = checkNegotiationPermission(db, caseReference).basis;
      const reason = "mandatory legal check cannot be waived";
      const escalationId = blockNegotiation(db, { caseReference, actor: user, action: NEGOTIATION_POSITION_ACTION, reason,
        detail: "the request tried to assert or waive legal permission", basis, term, value });
      json(res, 409, { status: "blocked", reason, escalation_id: escalationId, policy_basis: basis });
    } else {
      const result = recordNegotiationPosition(db, { caseReference, term, value, caseVersion: values.get("case_version") ?? "",
        actor: user, approvalBasis: "officer-direct" });
      json(res, result.status, result.body);
    }
  }
  return true;
}
