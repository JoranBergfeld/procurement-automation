import { BASE_STYLE } from "./style.ts";
import { createHash, randomUUID } from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";
import type { DatabaseSync } from "node:sqlite";
import { authorization, gatewayMember, supplierIdentity, xroadAuthorization } from "./access.ts";
import { assignedEntraCaseRole } from "../identity/accounts.ts";
import { escalationAuditEvidence, raisePolicyEscalation, type PartitionedEscalationAccess } from "./escalation.ts";
import {
  evaluateNegotiation, evaluatePosition, minimumTenderDate, negotiationRules, validateEnvelope,
  type Envelope, type RuleFacts,
} from "./negotiation-rules.ts";

// Synthetic negotiation policy: system-level rules, case facts, the case negotiation envelope and the deterministic
// gate every negotiation position passes. See docs/decisions/negotiation-policy.md. Nothing here is legal advice
// or authority for a real procurement. Negotiation rests on documented assumptions made in lieu of a legal review
// (docs/assumptions/negotiation-policy.md); qualified legal review is still pending and is never recorded as given.

type Row = Record<string, any>;
type TermRule = { label: string; unit: string; minimum: number; maximum: number };
type NegotiationPolicy = {
  policy_version: string; policy_source: string; effective_from: string;
  decision_record: string; legal_text: string; review_status: string; rules: typeof negotiationRules;
};

export type NegotiationBasis = { source: string | null; system_version: string | null; case_version: string | null };
export type NegotiationRequest = { term: string; value: number; caseVersion: string };
export type PartitionedNegotiationAccess = PartitionedEscalationAccess & {
  supplierOrganisation?: string; recipientOrganisations?: readonly string[];
};
export type NegotiationBlock = { allowed: false; reason: string; detail: string; basis: NegotiationBasis };
export type NegotiationCheck =
  | { allowed: true; basis: NegotiationBasis; rulesVersion: string; effectiveFrom: string; term: TermRule; baseline: number }
  | NegotiationBlock;

export const NEGOTIATION_POSITION_ACTION = "propose-negotiation-position";
// One scope item, in the words a reviewer reads in the queue: the blocked step and whatever depends on it.
const NEGOTIATION_SCOPE = ["proposed negotiation and dependent work"];
const LEGAL_STATUS = "synthetic-policy-pending-legal-review";
const ASSUMED_BASIS = "documented-assumptions";
export const LEGAL_BASIS_LABEL = "assumed in lieu of legal review — not legal approval";

export type NegotiationLegalBasis = {
  mode: "documented-assumptions" | "disabled" | "unrecognised"; configured: string; label: string | null;
  assumptions_record: string | null; legal_review: "pending"; approval: null;
};

// Which basis permits negotiation under the rule set, from NEGOTIATION_LEGAL_BASIS. Only the documented assumptions
// permit it; "disabled" or any other value blocks. There is deliberately no setting that asserts a legal approval.
export function negotiationLegalBasis(env: NodeJS.ProcessEnv = process.env): NegotiationLegalBasis {
  const configured = env.NEGOTIATION_LEGAL_BASIS ?? ASSUMED_BASIS;
  const assumed = configured === ASSUMED_BASIS;
  return {
    mode: assumed ? ASSUMED_BASIS : configured === "disabled" ? "disabled" : "unrecognised", configured,
    label: assumed ? LEGAL_BASIS_LABEL : null, assumptions_record: assumed ? "docs/assumptions/negotiation-policy.md" : null,
    legal_review: "pending", approval: null,
  };
}

export const negotiationCasePattern = "([A-Za-z0-9-]{1,100})";
const casePattern = negotiationCasePattern;
const procedureTypes = Object.keys(negotiationRules.procedures);

export function negotiationCaseReferences(db: DatabaseSync, user: string): string[] {
  return (db.prepare("SELECT reference FROM cases ORDER BY reference").all() as { reference: string }[])
    .filter((row) => negotiationOfficerAllowed(db, user, row.reference)).map((row) => row.reference);
}

export function negotiationOfficerAllowed(
  db: DatabaseSync, user: string | undefined, reference: string, access?: PartitionedEscalationAccess,
): boolean {
  if (!user) return false;
  if (access) return access.principal === user && access.caseReference === reference && access.role === "Procurement.Officer";
  const assigned = assignedEntraCaseRole(db, user, reference, "Procurement.Officer");
  if (assigned !== undefined) return assigned;
  if (supplierIdentity(db, user)?.kind === "agent") return false;
  return !!db.prepare(`SELECT 1 FROM cases c WHERE c.reference = ? AND
    (c.creator = ? AND c.authorized_at_action = 1 OR EXISTS
    (SELECT 1 FROM negotiation_case_access a WHERE a.case_reference = c.reference AND a.identity = ? AND a.role = 'officer'))`)
    .get(reference, user, user);
}

function negotiationAuditorAllowed(
  db: DatabaseSync, user: string, reference: string, access?: PartitionedEscalationAccess,
): boolean {
  if (access) return access.principal === user && access.caseReference === reference && access.role === "Procurement.Auditor";
  const assigned = assignedEntraCaseRole(db, user, reference, "Procurement.Auditor");
  if (assigned !== undefined) return assigned;
  return !!db.prepare("SELECT 1 FROM negotiation_case_access WHERE case_reference = ? AND identity = ? AND role = 'auditor'")
    .get(reference, user);
}

const sha256 = (value: string) => createHash("sha256").update(value).digest("hex");
const today = () => new Date().toISOString().slice(0, 10);

function policyFor(db: DatabaseSync, caseReference: string): NegotiationPolicy | undefined {
  if (!db.prepare("SELECT 1 FROM cases WHERE reference = ?").get(caseReference)) return undefined;
  const row = db.prepare("SELECT * FROM negotiation_policies WHERE policy_version = ?")
    .get(negotiationRules.version) as Row | undefined;
  if (!row || row.rules_json !== JSON.stringify(negotiationRules) || row.review_status !== LEGAL_STATUS ||
      row.policy_source !== "RHS-103072026007" || row.effective_from !== negotiationRules.validFrom ||
      row.legal_text !== negotiationRules.legalText || row.decision_record !== "docs/decisions/negotiation-policy.md") return undefined;
  return {
    policy_version: row.policy_version, policy_source: row.policy_source, effective_from: row.effective_from,
    decision_record: row.decision_record, legal_text: row.legal_text, review_status: row.review_status,
    rules: negotiationRules,
  };
}

function recordedRuleFacts(db: DatabaseSync, reference: string): RuleFacts | undefined {
  const row = db.prepare("SELECT * FROM negotiation_case_facts WHERE case_reference = ?").get(reference) as Row | undefined;
  if (!row?.rule_context_json) return undefined;
  const context = parseRuleContext(new URLSearchParams({ rule_context: row.rule_context_json }));
  if (!context) return undefined;
  return { ...context, procedure: row.procedure_type, documentsPublished: row.documents_published === 1,
    negotiationAnnounced: !!row.negotiation_conditions, conditions: row.negotiation_conditions,
    synthetic: (process.env.DATA_HANDLING_MODE ?? "synthetic-only") === "synthetic-only" &&
      (process.env.SYNTHETIC_ONLY === undefined || process.env.SYNTHETIC_ONLY === "true"),
    finalOffersInvited: !!db.prepare("SELECT 1 FROM negotiation_closures WHERE case_reference = ?").get(reference) };
}

function currentEnvelope(db: DatabaseSync, caseReference: string): Row | undefined {
  return db.prepare("SELECT * FROM negotiation_envelopes WHERE case_reference = ? ORDER BY version_number DESC LIMIT 1")
    .get(caseReference) as Row | undefined;
}

// Legacy fixture identifiers are receipt aliases only. They cannot select, supply or waive the governing rules.
function policyBasis(db: DatabaseSync, reference: string, policy: NegotiationPolicy | undefined, envelope: Row | undefined): NegotiationBasis {
  const alias = policy && db.prepare("SELECT source, system_version FROM negotiation_basis_aliases WHERE case_reference = ? AND rules_version = ?")
    .get(reference, policy.policy_version) as { source: string; system_version: string } | undefined;
  return { source: alias?.source ?? policy?.policy_source ?? null, system_version: alias?.system_version ?? policy?.policy_version ?? null,
    case_version: envelope?.version ?? null };
}

// The deterministic gate. It reads only recorded facts: never a model output, a request field or earlier research.
// Anything missing or uncertain resolves to a block.
function negotiationPermission(db: DatabaseSync, caseReference: string):
  NegotiationBlock | { allowed: true; basis: NegotiationBasis; policy: NegotiationPolicy; envelope: Row; facts: RuleFacts } {
  const policy = policyFor(db, caseReference);
  const envelope = currentEnvelope(db, caseReference);
  const basis = policyBasis(db, caseReference, policy, envelope);
  const block = (reason: string, detail: string): NegotiationBlock => ({ allowed: false, reason, detail, basis });
  const unverified = (detail: string) => block("unverified negotiation permission", detail);
  const legalBasis = negotiationLegalBasis();
  if (legalBasis.mode !== ASSUMED_BASIS) {
    return unverified(`negotiation legal basis is ${legalBasis.mode} by configuration (NEGOTIATION_LEGAL_BASIS)`);
  }
  if (!policy || policy.effective_from > today()) return unverified("no effective system negotiation policy applies to this case");
  const facts = db.prepare("SELECT * FROM negotiation_case_facts WHERE case_reference = ?").get(caseReference) as Row | undefined;
  if (!facts) return unverified("procedure type and publication state are not recorded");
  const procedure = Object.hasOwn(policy.rules.procedures, facts.procedure_type)
    ? policy.rules.procedures[facts.procedure_type as keyof typeof policy.rules.procedures] : undefined;
  if (procedure?.disposition === "prohibited") {
    return block("negotiation prohibited in this procedure", `${facts.procedure_type}: ${procedure.source}`);
  }
  if (!procedure || procedure.disposition === "pending-review") {
    return unverified(procedure ? `not covered by the documented assumptions: ${procedure.reason}` : "unknown procedure");
  }
  const context = recordedRuleFacts(db, caseReference);
  if (!context) return unverified("value, buyer rules, calendar and published terms are not recorded");
  if (context.finalOffersInvited) {
    return block("final offers are not negotiated", "negotiation is closed and final offers were invited");
  }
  const permission = evaluateNegotiation(context);
  if (!permission.allowed) return unverified(permission.reason);
  if (context.tenderDeadline > today()) return unverified("the recorded tender deadline has not passed");
  if (!envelope || envelope.status !== "published") return block("missing negotiation envelope", "no negotiation envelope is recorded for this case");
  if (envelope.policy_version !== policy.policy_version) return unverified("the envelope belongs to a superseded policy; a new envelope is required");
  const valid = validateEnvelope(context, JSON.parse(envelope.terms_json) as Envelope);
  if (!valid.allowed) return unverified(valid.reason);
  return { allowed: true, basis, policy, envelope, facts: context };
}

// Whether negotiation is permitted on the case at all, before any position is drafted.
export function checkNegotiationPermission(db: DatabaseSync, caseReference: string): NegotiationBlock | { allowed: true; basis: NegotiationBasis } {
  const permission = negotiationPermission(db, caseReference);
  return permission.allowed ? { allowed: true, basis: permission.basis } : permission;
}

export function checkNegotiation(db: DatabaseSync, caseReference: string, request: NegotiationRequest): NegotiationCheck {
  const permission = negotiationPermission(db, caseReference);
  if (!permission.allowed) return permission;
  const { policy, envelope, basis, facts } = permission;
  const block = (reason: string, detail: string): NegotiationBlock => ({ allowed: false, reason, detail, basis });
  if (["minimum-requirements", "award-criteria", "final-offers"].includes(request.term)) {
    return block("term is not negotiable", `${request.term} is not negotiable under ${policy.policy_version}`);
  }
  const terms = JSON.parse(envelope.terms_json) as Envelope;
  const caseTerm = Object.hasOwn(terms, request.term) ? terms[request.term] : undefined;
  if (!caseTerm) return block("term outside negotiation envelope", `${request.term} is not in the recorded envelope`);
  if (request.caseVersion !== envelope.version) return block("stale negotiation envelope version", `current version is ${envelope.version}`);
  if (!Number.isSafeInteger(request.value)) return block("invalid negotiation position", "the position is not a whole number");
  const position = evaluatePosition(facts, terms, request.term, request.value);
  if (!position.allowed) {
    return block("published case limit exceeded", `${envelope.version} narrows ${request.term} below the requested position`);
  }
  return { allowed: true, basis, rulesVersion: policy.policy_version, effectiveFrom: policy.effective_from, term: caseTerm, baseline: caseTerm.baseline };
}

// Records a blocked attempt with its governing versions and refers it to a human. Nothing takes effect.
export function blockNegotiation(db: DatabaseSync, attempt: {
  caseReference: string; actor: string; action: string; reason: string; detail: string; basis: NegotiationBasis;
  term?: string; value?: number; runId?: string; scope?: string[];
}, access?: PartitionedEscalationAccess): string {
  const attemptId = randomUUID();
  db.exec("BEGIN IMMEDIATE");
  try {
    const escalationId = raisePolicyEscalation(db, attempt.caseReference, attempt.actor, attempt.reason,
      attempt.basis.system_version ?? "no-applicable-policy", attempt.action, {
        attempt_id: attemptId, action: attempt.action, applied: false, detail: attempt.detail,
        policy_basis: attempt.basis, run_id: attempt.runId ?? null,
      }, attempt.scope ?? NEGOTIATION_SCOPE, access);
    db.prepare(`INSERT INTO negotiation_attempts (id, case_reference, action, term, value, actor, reason, detail,
      policy_source, policy_version, case_version, escalation_id, created_at, governing_rules_version, legal_basis)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
      .run(attemptId, attempt.caseReference, attempt.action, attempt.term ?? null,
        Number.isSafeInteger(attempt.value) ? attempt.value! : null, attempt.actor, attempt.reason, attempt.detail,
        attempt.basis.source, attempt.basis.system_version, attempt.basis.case_version, escalationId, new Date().toISOString(),
        policyFor(db, attempt.caseReference)?.policy_version ?? null, JSON.stringify(negotiationLegalBasis()));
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
  const envelope = currentEnvelope(db, caseReference);
  const facts = db.prepare("SELECT negotiation_conditions FROM negotiation_case_facts WHERE case_reference = ?").get(caseReference) as Row | undefined;
  const terms = envelope && JSON.parse(envelope.terms_json) as Envelope | undefined;
  const caseTerm = terms && Object.hasOwn(terms, term) ? terms[term] : undefined;
  if (!caseTerm || !envelope || !facts) return undefined;
  return { caseVersion: String(envelope.version), label: caseTerm.label, unit: caseTerm.unit, baseline: caseTerm.baseline,
    minimum: caseTerm.minimum, maximum: caseTerm.maximum, conditions: String(facts.negotiation_conditions) };
}

// Sends one position to every eligible supplier, or blocks and escalates it. Callers must already have established
// that `actor` is the authorised human; agents reach this only through an approved proposal.
export function recordNegotiationPosition(db: DatabaseSync, request: NegotiationRequest & {
  caseReference: string; actor: string; approvalBasis: string; message?: string; runId?: string;
}, access?: PartitionedNegotiationAccess): { status: 201 | 409; body: Record<string, unknown> } {
  const { caseReference, actor } = request;
  if (access && (!negotiationOfficerAllowed(db, actor, caseReference, access) || !access.recipientOrganisations)) {
    throw new Error("Missing authorized case or shared negotiation recipients");
  }
  const check = checkNegotiation(db, caseReference, request);
  const recipients = access?.recipientOrganisations ? [...access.recipientOrganisations] :
    (db.prepare("SELECT supplier_org FROM offer_supplier_memberships WHERE tender_id = ? ORDER BY supplier_org")
      .all(caseReference) as Row[]).map((row) => String(row.supplier_org));
  const message = check.allowed ? renderPositionMessage(caseReference, check.term, check.baseline, request.value) : "";
  const blocked = !check.allowed ? check
    : !recipients.length ? { reason: "no eligible suppliers", detail: "no eligible supplier is recorded for this case", basis: check.basis }
      : request.message !== undefined && request.message !== message
        ? { reason: "approved message no longer matches the recorded facts", detail: "the approved text differs from the current rendering", basis: check.basis }
        : undefined;
  if (blocked || !check.allowed) {
    const escalationId = blockNegotiation(db, { caseReference, actor, action: NEGOTIATION_POSITION_ACTION,
      reason: blocked!.reason, detail: blocked!.detail, basis: blocked!.basis, term: request.term, value: request.value, runId: request.runId }, access);
    return { status: 409, body: { status: "blocked", reason: blocked!.reason, escalation_id: escalationId, policy_basis: blocked!.basis } };
  }
  const id = randomUUID();
  const legalBasis = negotiationLegalBasis();
  db.exec("BEGIN IMMEDIATE");
  try {
    const number = Number((db.prepare("SELECT COUNT(*) AS count FROM negotiation_positions WHERE case_reference = ?")
      .get(caseReference) as Row).count) + 1;
    db.prepare(`INSERT INTO negotiation_positions (id, case_reference, number, term, value, baseline, message, message_sha256,
      policy_source, policy_version, policy_effective_from, case_version, approval_basis, actor, created_at, governing_rules_version,
      legal_basis) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
      .run(id, caseReference, number, request.term, request.value, check.baseline, message, sha256(message),
        check.basis.source, check.basis.system_version, check.effectiveFrom, check.basis.case_version,
        request.approvalBasis, actor, new Date().toISOString(), check.rulesVersion, JSON.stringify(legalBasis));
    const insert = db.prepare("INSERT INTO negotiation_position_recipients VALUES (?, ?)");
    for (const organisation of recipients) insert.run(id, organisation);
    db.exec("COMMIT");
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
  return { status: 201, body: { status: "sent", position_id: id, policy_basis: check.basis,
    governing_rules_version: check.rulesVersion, recipients, legal_status: LEGAL_STATUS, legal_basis: legalBasis } };
}

export function messagesFor(db: DatabaseSync, caseReference: string, organisation: string) {
  return db.prepare(`SELECT p.number, p.message AS text, p.created_at AS sent_at FROM negotiation_positions p
    JOIN negotiation_position_recipients r ON r.position_id = p.id
    WHERE p.case_reference = ? AND r.organisation = ? ORDER BY p.number`).all(caseReference, organisation);
}

function envelopeEvidence(row: Row) {
  return {
    version: row.version, status: row.status, policy_version: row.policy_version, policy_source: row.policy_source,
    policy_effective_from: row.policy_effective_from, terms: JSON.parse(row.terms_json) as Envelope,
    visibility: "internal", amendment_reason: row.amendment_reason ?? null, created_by: row.created_by, created_at: row.created_at,
  };
}

export function negotiationEvidence(db: DatabaseSync, caseReference: string): Record<string, unknown> {
  const envelopes = db.prepare("SELECT * FROM negotiation_envelopes WHERE case_reference = ? ORDER BY version_number")
    .all(caseReference) as Row[];
  const facts = db.prepare("SELECT * FROM negotiation_case_facts WHERE case_reference = ?").get(caseReference) as Row | undefined;
  const context = facts?.rule_context_json
    ? parseRuleContext(new URLSearchParams({ rule_context: facts.rule_context_json })) : undefined;
  const ruleFacts = recordedRuleFacts(db, caseReference);
  const recipients = db.prepare("SELECT organisation FROM negotiation_position_recipients WHERE position_id = ? ORDER BY organisation");
  const decision = db.prepare(`SELECT decided_by, output_hash, decided_at FROM agent_run_decisions
    WHERE run_id = ? AND decision = 'approved' ORDER BY id DESC LIMIT 1`);
  return {
    case: { reference: caseReference },
    system_policy: policyFor(db, caseReference) ?? null,
    legal_basis: negotiationLegalBasis(),
    procedure: facts ? {
      procedure_type: facts.procedure_type, documents_published: !!facts.documents_published,
      documents_reference: facts.documents_reference, negotiation_conditions: facts.negotiation_conditions,
      recorded_by: facts.recorded_by, recorded_at: facts.recorded_at,
      rule_context: context ?? null,
      rule_context_status: context ? "recorded" : facts.rule_context_json ? "invalid" : "missing",
      context_recorded_by: facts.context_recorded_by ?? null, context_recorded_at: facts.context_recorded_at ?? null,
      earliest_tender_date: ruleFacts ? minimumTenderDate(ruleFacts) : null,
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
        governing_rules_version: row.governing_rules_version ?? null,
        policy_effective_from: row.policy_effective_from, legal_status: LEGAL_STATUS,
        legal_basis: row.legal_basis ? JSON.parse(row.legal_basis) : null,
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
        governing_rules_version: row.governing_rules_version ?? null,
        legal_basis: row.legal_basis ? JSON.parse(row.legal_basis) : null,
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
    CREATE TABLE IF NOT EXISTS negotiation_case_access (
      case_reference TEXT NOT NULL REFERENCES cases(reference), identity TEXT NOT NULL, role TEXT NOT NULL,
      PRIMARY KEY (case_reference, identity, role)
    );
    CREATE TABLE IF NOT EXISTS negotiation_basis_aliases (
      case_reference TEXT PRIMARY KEY REFERENCES cases(reference), source TEXT NOT NULL,
      system_version TEXT NOT NULL, rules_version TEXT NOT NULL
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
  if (!(db.prepare("PRAGMA table_info(negotiation_case_facts)").all() as { name: string }[])
    .some((column) => column.name === "rule_context_json")) {
    db.exec("ALTER TABLE negotiation_case_facts ADD COLUMN rule_context_json TEXT");
  }
  for (const name of ["context_recorded_by", "context_recorded_at"]) {
    if (!(db.prepare("PRAGMA table_info(negotiation_case_facts)").all() as { name: string }[]).some((column) => column.name === name)) {
      db.exec(`ALTER TABLE negotiation_case_facts ADD COLUMN ${name} TEXT`);
    }
  }
  for (const table of ["negotiation_positions", "negotiation_attempts"]) {
    for (const name of ["governing_rules_version", "legal_basis"]) {
      if (!(db.prepare(`PRAGMA table_info(${table})`).all() as { name: string }[]).some((column) => column.name === name)) {
        db.exec(`ALTER TABLE ${table} ADD COLUMN ${name} TEXT`);
      }
    }
  }
  const insertPolicy = db.prepare("INSERT OR IGNORE INTO negotiation_policies VALUES (?, ?, ?, ?, ?, ?, ?)");
  insertPolicy.run(negotiationRules.version, "RHS-103072026007", negotiationRules.validFrom,
    "docs/decisions/negotiation-policy.md", negotiationRules.legalText, LEGAL_STATUS, JSON.stringify(negotiationRules));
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

const wholeNumber = (value: string | null) => value !== null && /^\d{1,16}$/.test(value) && Number.isSafeInteger(Number(value))
  ? Number(value) : undefined;

function escape(value: unknown): string {
  return String(value).replace(/[&<>"']/g, (char) => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
  })[char]!);
}

function officerPage(db: DatabaseSync, caseReference: string): string {
  const policy = policyFor(db, caseReference);
  const facts = db.prepare("SELECT * FROM negotiation_case_facts WHERE case_reference = ?").get(caseReference) as Row | undefined;
  const envelope = currentEnvelope(db, caseReference);
  const terms = envelope ? Object.entries(JSON.parse(envelope.terms_json) as Envelope) : [];
  const positions = db.prepare("SELECT number, message, case_version FROM negotiation_positions WHERE case_reference = ? ORDER BY number")
    .all(caseReference) as Row[];
  const attempts = db.prepare("SELECT action, reason, detail, escalation_id FROM negotiation_attempts WHERE case_reference = ? ORDER BY created_at, id")
    .all(caseReference) as Row[];
  const permission = checkNegotiationPermission(db, caseReference);
  const context = recordedRuleFacts(db, caseReference);
  const termOptions = (context?.publishedTerms ?? []).map((term) => `<option>${escape(term)}</option>`).join("");
  const versionField = `<input type="hidden" name="case_version" value="${escape(envelope?.version ?? "")}">`;
  const title = `Negotiation — ${caseReference}`;
  return `<!doctype html><html lang="en"><head><meta charset="utf-8">${BASE_STYLE}<title>${escape(title)}</title></head>
    <body><header>Synthetic procurement workspace — local demonstration only; not a real procurement</header>
    <main><h1>${escape(title)}</h1>
    <p>These rules are a synthetic implementation policy. Negotiation rests on documented assumptions,
      ${escape(LEGAL_BASIS_LABEL)}; qualified legal review is pending (#192). They are not legal advice and do not
      authorise negotiation in a real procurement.</p>
    <h2>System negotiation rules</h2>
    ${policy ? `<p>Version ${escape(policy.policy_version)} from ${escape(policy.policy_source)}, effective ${escape(policy.effective_from)}.
      Decision record: ${escape(policy.decision_record)}. Legal text: <a href="${escape(policy.legal_text)}">${escape(policy.legal_text)}</a>.</p>
      <h3>Procedure rules</h3><ul>${Object.entries(policy.rules.procedures).map(([type, rule]) =>
        `<li>${escape(type)}: ${escape(rule.disposition)} — ${escape(rule.reason)} (${escape(rule.source)})
        Periods: ${escape(rule.periods)}.</li>`).join("")}</ul>
      <p>Minimum requirements, award criteria and final offers are never negotiable. Price has buyer-set bounds, not a law-derived cap.
      Current legal basis: ${escape(negotiationLegalBasis().mode)} (NEGOTIATION_LEGAL_BASIS). Non-synthetic data handling is
      not supported.</p>`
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
      <label>Rule context JSON (procedureStart, contractKind, buyerType, estimatedValueEur, tenderDeadline,
      calendar, buyerRules, publishedTerms, termDefinitions) <textarea name="rule_context" required></textarea></label>
      <button>Record and lock</button></form>`}
    ${facts && !context ? `<p>This restored record lacks the new rule context and stays blocked.</p>
      <form method="post" action="/negotiation/${caseReference}/context"><label>Verified rule context JSON
      <textarea name="rule_context" required></textarea></label><button>Record missing context once</button></form>` : ""}
    <form method="post" action="/negotiation/${caseReference}/envelope"><h3>${envelope ? "Publish a narrowing amendment" : "Publish the negotiation envelope"}</h3>
      <input type="hidden" name="policy_version" value="${escape(policy?.policy_version ?? "")}">
      ${envelope ? `<input type="hidden" name="current_case_version" value="${escape(envelope.version)}">
        <label>Formal amendment reason <input name="reason" required></label>` : ""}
      <label>Published case version <input name="case_version" required></label>
      <label>Term <select name="term">${termOptions}</select></label>
      <label>Current value <input name="baseline" type="number" min="0" required></label>
      <label>Minimum <input name="minimum" type="number" min="0" required></label>
      <label>Maximum <input name="maximum" type="number" min="0" required></label><button>Publish</button></form>
    <form method="post" action="/negotiation/${caseReference}/envelope"><h3>Publish a multi-term envelope</h3>
      <input type="hidden" name="policy_version" value="${escape(policy?.policy_version ?? "")}">
      <label>Case version <input name="case_version" required></label>
      ${envelope ? `<input type="hidden" name="current_case_version" value="${escape(envelope.version)}">
      <label>Amendment reason <input name="reason" required></label>` : ""}
      <label>Terms JSON: object keyed by published term, with baseline, minimum and maximum for each term
      <textarea name="terms" required></textarea></label><button>Publish multi-term envelope</button></form>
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

function parseRuleContext(values: URLSearchParams): Omit<RuleFacts,
  "procedure" | "documentsPublished" | "negotiationAnnounced" | "conditions" | "finalOffersInvited" | "synthetic"> | undefined {
  let data: unknown;
  try { data = JSON.parse(values.get("rule_context") ?? "null"); }
  catch (error) { if (error instanceof SyntaxError) return undefined; throw error; }
  if (!data || typeof data !== "object" || Array.isArray(data)) return undefined;
  const item = data as Record<string, unknown>;
  const permitted = ["procedureStart", "contractKind", "buyerType", "estimatedValueEur", "tenderDeadline",
    "calendar", "buyerRules", "publishedTerms", "termDefinitions"];
  if (Object.keys(item).some((key) => !permitted.includes(key)) ||
      !permitted.every((key) => Object.hasOwn(item, key)) ||
      typeof item.procedureStart !== "string" || typeof item.tenderDeadline !== "string" ||
      !["supplies", "services", "works"].includes(String(item.contractKind)) ||
      !["central", "subcentral"].includes(String(item.buyerType)) ||
      !Number.isSafeInteger(item.estimatedValueEur) || Number(item.estimatedValueEur) < 0) return undefined;
  const context = data as ReturnType<typeof parseRuleContext>;
  if (!context || !context.calendar || typeof context.calendar !== "object" || Array.isArray(context.calendar) ||
      Object.keys(context.calendar).some((key) => !["version", "holidays"].includes(key)) ||
      typeof context.calendar.version !== "string" || !context.calendar.version.trim() ||
      !Array.isArray(context.calendar.holidays) || !context.calendar.holidays.every((date) => typeof date === "string") ||
      !context.buyerRules || typeof context.buyerRules !== "object" || Array.isArray(context.buyerRules) ||
      Object.keys(context.buyerRules).some((key) => !["version", "permitsNegotiation", "allowedTerms", "bounds"].includes(key)) ||
      typeof context.buyerRules.version !== "string" || !context.buyerRules.version.trim() ||
      typeof context.buyerRules.permitsNegotiation !== "boolean" ||
      !Array.isArray(context.buyerRules.allowedTerms) || !context.buyerRules.allowedTerms.every((id) => typeof id === "string") ||
      !Array.isArray(context.publishedTerms) || !context.publishedTerms.every((id) => typeof id === "string") ||
      !context.termDefinitions || typeof context.termDefinitions !== "object" || Array.isArray(context.termDefinitions)) return undefined;
  for (const [id, definition] of Object.entries(context.termDefinitions)) {
    if (!/^[a-z0-9][a-z0-9-]{0,99}$/.test(id) || !definition || typeof definition !== "object" || Array.isArray(definition) ||
        Object.keys(definition).some((key) => !["kind", "unit", "label"].includes(key)) ||
        !["price", "commercial", "minimum-requirement", "award-criterion", "final-offer"].includes(definition.kind) ||
        typeof definition.unit !== "string" || !definition.unit.trim() || definition.unit.length > 40 ||
        typeof definition.label !== "string" || !definition.label.trim() || definition.label.length > 100) return undefined;
  }
  if (Object.hasOwn(context.buyerRules, "bounds")) {
    const bounds = context.buyerRules.bounds;
    if (!bounds || typeof bounds !== "object" || Array.isArray(bounds)) return undefined;
    for (const [id, limits] of Object.entries(bounds)) {
      if (!Object.hasOwn(context.termDefinitions, id) || !limits || typeof limits !== "object" || Array.isArray(limits) ||
          Object.keys(limits).some((key) => !["minimum", "maximum"].includes(key)) ||
          !Number.isSafeInteger(limits.minimum) || !Number.isSafeInteger(limits.maximum) ||
          limits.minimum < 0 || limits.minimum > limits.maximum) return undefined;
    }
  }
  return context;
}

function recordProcedure(db: DatabaseSync, caseReference: string, user: string, values: URLSearchParams) {
  const procedureType = values.get("procedure_type") ?? "";
  const published = values.get("documents_published");
  const reference = values.get("documents_reference")?.trim() ?? "";
  const conditions = values.get("negotiation_conditions")?.trim() ?? "";
  const context = parseRuleContext(values);
  if (!procedureTypes.includes(procedureType) || !["yes", "no"].includes(published ?? "") ||
      !context || reference.length > 200 || conditions.length > 2000 || (published === "yes" && !reference)) {
    return { status: 400, body: { status: "invalid-procedure-record" } };
  }
  if (db.prepare("SELECT 1 FROM negotiation_case_facts WHERE case_reference = ?").get(caseReference)) {
    return { status: 409, body: { status: "conflict", reason: "the procedure record is locked" } };
  }
  const recordedAt = new Date().toISOString();
  db.prepare(`INSERT INTO negotiation_case_facts
    (case_reference, procedure_type, documents_published, documents_reference, negotiation_conditions, recorded_by, recorded_at,
      rule_context_json, context_recorded_by, context_recorded_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
    .run(caseReference, procedureType, Number(published === "yes"), reference, conditions, user, recordedAt,
      JSON.stringify(context), user, recordedAt);
  return { status: 201, body: { status: "recorded", case_id: caseReference, procedure_type: procedureType } };
}

// A case may only narrow its published commercial terms and buyer bounds.
function publishEnvelope(
  db: DatabaseSync, caseReference: string, user: string, values: URLSearchParams, access?: PartitionedEscalationAccess,
) {
  const policy = policyFor(db, caseReference);
  const version = values.get("case_version") ?? "";
  if (!policy || values.get("policy_version") !== policy.policy_version || policy.effective_from > today()) {
    return { status: 400, body: { status: "invalid-or-inapplicable-policy" } };
  }
  if (!/^[A-Z0-9][A-Z0-9-]{2,39}$/.test(version)) {
    return { status: 400, body: { status: "invalid-envelope" } };
  }
  const latest = currentEnvelope(db, caseReference);
  const reason = values.get("reason")?.trim() ?? "";
  if (db.prepare("SELECT 1 FROM negotiation_envelopes WHERE case_reference = ? AND version = ?").get(caseReference, version) ||
      (latest && (values.get("current_case_version") !== latest.version || !reason || reason.length > 500))) {
    return { status: 409, body: { status: "conflict-or-invalid-amendment", case_version: latest?.version ?? null } };
  }
  const facts = recordedRuleFacts(db, caseReference);
  if (!facts) return { status: 409, body: { status: "blocked", reason: "missing rule context" } };
  let bounds: unknown;
  try {
    bounds = values.has("terms") ? JSON.parse(values.get("terms")!)
      : { [values.get("term") ?? ""]: Object.fromEntries(["baseline", "minimum", "maximum"].map((key) => [key, wholeNumber(values.get(key))])) };
  } catch (error) {
    if (error instanceof SyntaxError) return { status: 400, body: { status: "invalid-envelope" } };
    throw error;
  }
  if (!bounds || typeof bounds !== "object" || Array.isArray(bounds)) return { status: 400, body: { status: "invalid-envelope" } };
  const terms: Envelope = {};
  for (const [id, value] of Object.entries(bounds)) {
    if (!value || typeof value !== "object" || Array.isArray(value) ||
        Object.keys(value).some((key) => !["baseline", "minimum", "maximum"].includes(key))) {
      return { status: 400, body: { status: "invalid-envelope" } };
    }
    const limits = value as { baseline: number; minimum: number; maximum: number };
    const definition = Object.hasOwn(facts.termDefinitions, id) ? facts.termDefinitions[id] : undefined;
    terms[id] = { ...limits, kind: definition?.kind ?? "minimum-requirement",
      label: definition?.label ?? id, unit: definition?.unit ?? "" };
  }
  const previous = latest ? JSON.parse(latest.terms_json) as Envelope : undefined;
  const valid = validateEnvelope(facts, terms, previous);
  const blocked = valid.allowed ? "" : valid.reason;
  const basis = { source: policy.policy_source, system_version: policy.policy_version, case_version: latest?.version ?? null };
  if (blocked) {
    const escalationId = blockNegotiation(db, { caseReference, actor: user, action: "publish-negotiation-envelope",
      reason: blocked, detail: `requested envelope version ${version}`, basis, scope: ["case-limit-amendment"] }, access);
    return { status: 409, body: { status: "blocked", reason: blocked, escalation_id: escalationId, case_version: latest?.version ?? null } };
  }
  db.exec("BEGIN IMMEDIATE");
  try {
    db.prepare("UPDATE negotiation_envelopes SET status = 'superseded' WHERE case_reference = ?").run(caseReference);
    db.prepare("INSERT INTO negotiation_envelopes VALUES (?, ?, ?, 'published', ?, ?, ?, ?, ?, ?, ?)")
      .run(caseReference, Number(latest?.version_number ?? 0) + 1, version, policy.policy_version, policy.policy_source,
        policy.effective_from, JSON.stringify(terms), latest ? reason : null,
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

function supplierOrganisationForCase(
  db: DatabaseSync, user: string, reference: string, access?: PartitionedNegotiationAccess,
): string | undefined {
  if (access) return access.principal === user && access.caseReference === reference &&
    access.role === "Supplier.Representative" ? access.supplierOrganisation : undefined;
  const person = supplierIdentity(db, user);
  const member = person && db.prepare("SELECT 1 FROM offer_supplier_memberships WHERE tender_id = ? AND supplier_org = ?")
    .get(reference, person.organisation);
  return person?.kind === "representative" && member && authorization(db, user, reference, "view-case") === "allowed"
    ? person.organisation : undefined;
}

export async function handleNegotiation(
  db: DatabaseSync, req: IncomingMessage, res: ServerResponse, url: URL, user: string,
  access?: PartitionedNegotiationAccess,
): Promise<boolean> {
  const correspondencePath = new RegExp(`^/supplier/cases/${casePattern}/correspondence$`).exec(url.pathname);
  if (correspondencePath) {
    const organisation = supplierOrganisationForCase(db, user, correspondencePath[1], access);
    if (!organisation) {
      json(res, 403, { status: "denied" });
    } else if (req.method !== "GET") {
      json(res, 405, { status: "method-not-allowed" });
    } else {
      json(res, 200, { case_id: correspondencePath[1], ...supplierCorrespondence(db, correspondencePath[1], organisation) });
    }
    return true;
  }
  const tracePath = new RegExp(`^/audit/correspondence/${casePattern}/([a-z0-9-]{1,80})$`).exec(url.pathname);
  if (tracePath) {
    const [, caseReference, supplier] = tracePath;
    if (req.method !== "GET" || !negotiationAuditorAllowed(db, user, caseReference, access)) {
      json(res, 403, { status: "denied" });
    } else {
      if (access && !access.recipientOrganisations) throw new Error("Missing shared negotiation membership snapshot");
      json(res, 200, {
        case_id: caseReference, supplier,
        eligible: access?.recipientOrganisations ? access.recipientOrganisations.includes(supplier) :
          !!db.prepare("SELECT 1 FROM offer_supplier_memberships WHERE tender_id = ? AND supplier_org = ?").get(caseReference, supplier),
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
    const organisation = supplierOrganisationForCase(db, user, supplierPath[1], access);
    if (!organisation) {
      json(res, 403, { status: "denied" });
    } else if (req.method !== "GET") {
      json(res, 405, { status: "method-not-allowed" });
    } else {
      json(res, 200, { messages: messagesFor(db, supplierPath[1], organisation) });
    }
    return true;
  }
  const auditPath = new RegExp(`^/audit/negotiation/${casePattern}$`).exec(url.pathname);
  if (auditPath) {
    if (req.method !== "GET" || !negotiationAuditorAllowed(db, user, auditPath[1], access)) json(res, 403, { status: "denied" });
    else json(res, 200, negotiationEvidence(db, auditPath[1]));
    return true;
  }
  const pagePath = new RegExp(`^/cases/${casePattern}/negotiation$`).exec(url.pathname);
  if (pagePath && req.method === "GET") {
    const allowed = negotiationOfficerAllowed(db, user, pagePath[1], access);
    res.writeHead(allowed ? 200 : 403, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" });
    res.end(allowed ? officerPage(db, pagePath[1]) : "<!doctype html><title>Denied</title><p>Officer access is required.</p>");
    return true;
  }
  const officerPath = new RegExp(`^/negotiation/${casePattern}(?:/(procedure|context|envelope|positions|close))?$`).exec(url.pathname);
  if (!officerPath) return false;
  const [, caseReference, resource] = officerPath;
  if (!negotiationOfficerAllowed(db, user, caseReference, access)) {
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
  } else if (resource === "context") {
    const context = parseRuleContext(values);
    if (!context) {
      json(res, 400, { status: "invalid-rule-context" });
    } else {
      const result = db.prepare(`UPDATE negotiation_case_facts SET rule_context_json = ?,
        context_recorded_by = ?, context_recorded_at = ? WHERE case_reference = ? AND rule_context_json IS NULL`)
        .run(JSON.stringify(context), user, new Date().toISOString(), caseReference);
      json(res, result.changes ? 201 : 409, { status: result.changes ? "recorded" : "context-is-locked-or-procedure-is-missing" });
    }
  } else if (resource === "envelope") {
    const result = publishEnvelope(db, caseReference, user, values, access);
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
        detail: "the request tried to assert or waive legal permission", basis, term, value }, access);
      json(res, 409, { status: "blocked", reason, escalation_id: escalationId, policy_basis: basis });
    } else {
      const result = recordNegotiationPosition(db, { caseReference, term, value, caseVersion: values.get("case_version") ?? "",
        actor: user, approvalBasis: "officer-direct" }, access);
      json(res, result.status, result.body);
    }
  }
  return true;
}
