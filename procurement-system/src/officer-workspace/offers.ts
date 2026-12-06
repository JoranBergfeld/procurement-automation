import { createHash } from "node:crypto";
import { offerReadiness, recordOfferReplay } from "./supplier-observations.ts";
import type { IncomingMessage, ServerResponse } from "node:http";
import type { DatabaseSync } from "node:sqlite";
import {
  activeAssignment, authorization, gatewayMember, partitionedSupplierIdentity, recordScopedOfferView, supplierIdentity,
  xroadAuthorization, type PartitionedSupplierAccess,
} from "./access.ts";
import { assignedEntraCaseRole } from "../identity/accounts.ts";
import { deferUntilSecondaryConfirmation, releaseAfterSecondaryConfirmation, type ConfirmationHold } from "../storage/http.ts";
import { durableSqlStorage, type SecondaryConfirmation } from "../storage/workspace.ts";

type Row = Record<string, any>;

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

function digest(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}

const MAX_EXERCISE_HOLD_MS = 120_000;

export type OfferConfirmationPolicy =
  | { kind: "simulated" }
  | { kind: "geo-secondary"; timeoutMs: number; graceMs: number }
  | { kind: "single-region" }
  | { kind: "unavailable" };

const GEO_CONFIRMED = "positive-geo-secondary";
const SINGLE_REGION = "not-applicable-single-region";
const PENDING = "pending-confirmation";

/**
 * How a supplier offer action is confirmed. Local SQLite keeps the labelled simulation. Durable checkpoint
 * storage acknowledges only under an explicitly declared deployment mode; anything else fails closed.
 */
export function offerConfirmationPolicy(env: NodeJS.ProcessEnv = process.env): OfferConfirmationPolicy {
  if (!durableSqlStorage(env)) return { kind: "simulated" };
  const positive = (value: string | undefined, fallback: number) => {
    const parsed = Number(value ?? fallback);
    return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
  };
  if (env.OFFER_CONFIRMATION_MODE === "geo-secondary") {
    return {
      kind: "geo-secondary",
      timeoutMs: positive(env.OFFER_CONFIRMATION_TIMEOUT_MS, 30_000),
      graceMs: positive(env.OFFER_CONFIRMATION_RESOLUTION_GRACE_MS, 15_000),
    };
  }
  if (env.OFFER_CONFIRMATION_MODE === "single-region-primary-commit") return { kind: "single-region" };
  return { kind: "unavailable" };
}

function attemptResponse(attempt: Row): Record<string, unknown> {
  // An acknowledgement carried into durable storage is honoured only with an actual receipt or the declared single-region mode.
  const unproven = durableSqlStorage() && !!attempt.acknowledged &&
    ![GEO_CONFIRMED, SINGLE_REGION].includes(String(attempt.secondary_confirmation));
  return {
    action_id: attempt.action_id,
    status: unproven ? "secondary-evidence-unavailable" : attempt.status,
    accepted: !unproven && !!attempt.accepted,
    offer_version: attempt.offer_version,
    signed_version: attempt.signed_version,
    signature_mode: attempt.signature_mode,
    secondary_confirmation: unproven ? "unproven" : attempt.secondary_confirmation,
    confirmation_within_timeout: !unproven && !!attempt.confirmation_within_timeout,
    acknowledged: !unproven && !!attempt.acknowledged,
    ...(attempt.action_kind === "withdraw" ? { action: "withdraw" } : {}),
  };
}

// `viewer` is the identity looking at the offers. Each view is recorded with the organisations whose offers were
// returned, never their content, so the organisation's scoped access export shows what the tenant check let through.
function supplierEvidence(
  db: DatabaseSync, caseId: string, organisation: string, viewer: string, access?: PartitionedSupplierAccess,
): Record<string, unknown> {
  const offers = db.prepare(`SELECT supplier_org, offer_version, content, amount_eur, status, current
    FROM offer_versions WHERE tender_id = ? AND supplier_org = ? ORDER BY offer_version`)
    .all(caseId, organisation) as Row[];
  recordScopedOfferView(db, access, viewer, organisation, caseId, "allowed",
    `offers-of:${[...new Set(offers.map((offer) => String(offer.supplier_org)))].sort().join(",") || "none"}`);
  const attempts = db.prepare(`SELECT action_id, offer_version, signed_version, status, accepted, signature_mode,
    secondary_confirmation, confirmation_within_timeout, acknowledged, case_limits_version, case_policy_version, created_at, action_kind
    FROM offer_submissions WHERE tender_id = ? AND supplier_org = ? ORDER BY created_at, action_id`)
    .all(caseId, organisation) as Row[];
  return {
    case_id: caseId,
    supplier_organisation: organisation,
    readiness: offerReadiness(db, caseId),
    offers: offers.map(({ supplier_org: _owner, ...offer }) => ({ ...offer, current: !!offer.current })),
    submissions: attempts.map(attemptResponse),
  };
}

export function caseSupplierEvidence(
  db: DatabaseSync, caseId: string, access: PartitionedSupplierAccess,
): Record<string, unknown> | undefined {
  const person = partitionedSupplierIdentity(access, access.principal, caseId);
  if (!person) throw new Error("Missing authorized supplier case scope");
  if (!db.prepare("SELECT 1 FROM offer_tenders WHERE tender_id = ?").get(caseId)) return undefined;
  return supplierEvidence(db, caseId, person.organisation, access.principal, access);
}

function offerPermission(
  db: DatabaseSync, user: string, caseId: string, action: "audit-offers" | "view-deadline-snapshot" | "view-offer-readiness",
  access?: PartitionedSupplierAccess,
): boolean {
  if (access) {
    if (access.principal !== user || access.caseReference !== caseId) return false;
    return action === "audit-offers" ? access.role === "Procurement.Auditor"
      : action === "view-offer-readiness" ? access.role === "Procurement.Officer"
        : access.role === "Procurement.Officer" || access.role === "Procurement.Auditor";
  }
  const officer = assignedEntraCaseRole(db, user, caseId, "Procurement.Officer");
  if (officer !== undefined) {
    const auditor = assignedEntraCaseRole(db, user, caseId, "Procurement.Auditor");
    return action === "audit-offers" ? auditor === true
      : action === "view-offer-readiness" ? officer : officer || auditor === true;
  }
  const kind = supplierIdentity(db, user)?.kind;
  return (action === "audit-offers" ? kind === "auditor" : action === "view-offer-readiness"
    ? kind === "officer" : kind === "officer" || kind === "auditor") && activeAssignment(db, user, caseId, action);
}

function protectedEvidence(db: DatabaseSync, attempt: Row): Record<string, unknown> {
  const references = JSON.parse(String(attempt.evidence_ids_json)) as string[];
  const rows = db.prepare(`SELECT evidence_id, content_snapshot, content_sha256 FROM offer_submission_evidence
    WHERE tender_id = ? AND action_id = ? ORDER BY evidence_id`).all(attempt.tender_id, attempt.action_id) as Row[];
  const items = rows.map((row) => ({
    evidence_id: row.evidence_id,
    sha256: row.content_sha256,
    content: row.content_snapshot,
  }));
  const integrity = items.length === references.length &&
    items.every((item, index) => item.evidence_id === references[index] &&
      item.sha256 === digest(String(rows[index].content_snapshot)));
  return {
    availability: integrity ? "accessible" : "incomplete",
    integrity: integrity ? "verified" : "unverified",
    scope: "case-authorised",
    items,
  };
}

const offerSubmissionColumns = [
  "action_id", "tender_id", "supplier_org", "actor_id", "offer_version", "signed_version", "amount_eur", "payload",
  "evidence_ids_json", "request_hash", "status", "accepted", "signature_mode", "secondary_confirmation",
  "confirmation_within_timeout", "acknowledged", "reason", "created_at", "case_limits_version", "case_policy_version", "action_kind",
];

function offerSubmissionsTable(name: string): string {
  return `CREATE TABLE IF NOT EXISTS ${name} (
    action_id TEXT NOT NULL, tender_id TEXT NOT NULL, supplier_org TEXT NOT NULL, actor_id TEXT NOT NULL,
    offer_version TEXT NOT NULL, signed_version TEXT NOT NULL, amount_eur INTEGER NOT NULL, payload TEXT NOT NULL,
    evidence_ids_json TEXT NOT NULL, request_hash TEXT NOT NULL, status TEXT NOT NULL, accepted INTEGER NOT NULL,
    signature_mode TEXT NOT NULL, secondary_confirmation TEXT NOT NULL, confirmation_within_timeout INTEGER NOT NULL,
    acknowledged INTEGER NOT NULL, reason TEXT NOT NULL, created_at TEXT NOT NULL,
    case_limits_version TEXT, case_policy_version TEXT, action_kind TEXT NOT NULL DEFAULT 'submit',
    PRIMARY KEY (tender_id, action_id)
  )`;
}

function offerEvidenceTable(name: string, submissions: string): string {
  return `CREATE TABLE IF NOT EXISTS ${name} (
    action_id TEXT NOT NULL, evidence_id TEXT NOT NULL, content_snapshot TEXT NOT NULL, content_sha256 TEXT NOT NULL,
    tender_id TEXT NOT NULL, PRIMARY KEY (tender_id, action_id, evidence_id),
    FOREIGN KEY (tender_id, action_id) REFERENCES ${submissions}(tender_id, action_id)
  )`;
}

function offerConfirmationsTable(name: string, submissions: string): string {
  return `CREATE TABLE IF NOT EXISTS ${name} (
    action_id TEXT NOT NULL, confirmation_json TEXT NOT NULL, resolved_at TEXT NOT NULL, tender_id TEXT NOT NULL,
    PRIMARY KEY (tender_id, action_id),
    FOREIGN KEY (tender_id, action_id) REFERENCES ${submissions}(tender_id, action_id)
  )`;
}

function migrateOfferActions(db: DatabaseSync, columns: Row[]): void {
  if (columns.length !== offerSubmissionColumns.length ||
    columns.some((column, index) => column.name !== offerSubmissionColumns[index])) {
    throw new Error("Cannot migrate offer actions with an unrecognized schema");
  }
  const missingParent = (table: string) => db.prepare(`SELECT 1 FROM ${table} child
    LEFT JOIN offer_submissions parent ON parent.action_id = child.action_id
    WHERE parent.action_id IS NULL LIMIT 1`).get();
  if (missingParent("offer_submission_evidence") || missingParent("offer_confirmations")) {
    throw new Error("Cannot migrate orphaned offer evidence or confirmations");
  }
  const objects = db.prepare(`SELECT sql FROM sqlite_master WHERE tbl_name IN
    ('offer_submissions', 'offer_submission_evidence', 'offer_confirmations') AND type IN ('index', 'trigger')
    AND sql IS NOT NULL ORDER BY type, name`).all() as { sql: string }[];
  db.exec("SAVEPOINT case_scoped_offer_actions");
  try {
    db.exec(`${offerSubmissionsTable("offer_submissions_scoped")};
      INSERT INTO offer_submissions_scoped (${offerSubmissionColumns.join(", ")})
      SELECT ${offerSubmissionColumns.join(", ")} FROM offer_submissions;
      ${offerEvidenceTable("offer_submission_evidence_scoped", "offer_submissions_scoped")};
      INSERT INTO offer_submission_evidence_scoped (action_id, evidence_id, content_snapshot, content_sha256, tender_id)
      SELECT e.action_id, e.evidence_id, e.content_snapshot, e.content_sha256, s.tender_id
      FROM offer_submission_evidence e JOIN offer_submissions s ON s.action_id = e.action_id;
      ${offerConfirmationsTable("offer_confirmations_scoped", "offer_submissions_scoped")};
      INSERT INTO offer_confirmations_scoped (action_id, confirmation_json, resolved_at, tender_id)
      SELECT c.action_id, c.confirmation_json, c.resolved_at, s.tender_id
      FROM offer_confirmations c JOIN offer_submissions s ON s.action_id = c.action_id;
      DROP TABLE offer_submission_evidence;
      DROP TABLE offer_confirmations;
      DROP TABLE offer_submissions;
      ALTER TABLE offer_submissions_scoped RENAME TO offer_submissions;
      ALTER TABLE offer_submission_evidence_scoped RENAME TO offer_submission_evidence;
      ALTER TABLE offer_confirmations_scoped RENAME TO offer_confirmations;`);
    for (const object of objects) db.exec(object.sql);
    db.exec("RELEASE case_scoped_offer_actions");
  } catch (error) {
    db.exec("ROLLBACK TO case_scoped_offer_actions; RELEASE case_scoped_offer_actions");
    throw error;
  }
}

export function initOffers(db: DatabaseSync): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS offer_supplier_memberships (
      tender_id TEXT NOT NULL, supplier_org TEXT NOT NULL,
      PRIMARY KEY (tender_id, supplier_org)
    );
    CREATE TABLE IF NOT EXISTS offer_procedure (
      tender_id TEXT PRIMARY KEY, requires_variants INTEGER NOT NULL, resubmission_permitted INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS offer_tenders (
      tender_id TEXT PRIMARY KEY, deadline_at TEXT NOT NULL, secondary_confirmation_required INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS offer_versions (
      tender_id TEXT NOT NULL, supplier_org TEXT NOT NULL, offer_version TEXT NOT NULL, content TEXT NOT NULL,
      amount_eur INTEGER NOT NULL, status TEXT NOT NULL, current INTEGER NOT NULL DEFAULT 0,
      PRIMARY KEY (tender_id, supplier_org, offer_version)
    );
    CREATE TABLE IF NOT EXISTS offer_evidence (
      evidence_id TEXT PRIMARY KEY, tender_id TEXT NOT NULL, supplier_org TEXT NOT NULL, offer_version TEXT NOT NULL,
      content TEXT NOT NULL, available INTEGER NOT NULL
    );
    ${offerSubmissionsTable("offer_submissions")};
    CREATE TABLE IF NOT EXISTS offer_action_conflicts (
      id INTEGER PRIMARY KEY, action_id TEXT NOT NULL, tender_id TEXT NOT NULL, supplier_org TEXT NOT NULL,
      actor_id TEXT NOT NULL, reason TEXT NOT NULL, created_at TEXT NOT NULL
    );
  `);
  let columns = db.prepare("PRAGMA table_info(offer_submissions)").all() as Row[];
  if (!columns.some((column) => column.name === "action_kind")) {
    db.exec("ALTER TABLE offer_submissions ADD COLUMN action_kind TEXT NOT NULL DEFAULT 'submit'");
    columns = db.prepare("PRAGMA table_info(offer_submissions)").all() as Row[];
  }
  const actionKey = columns.find((column) => column.name === "action_id")?.pk;
  const tenderKey = columns.find((column) => column.name === "tender_id")?.pk;
  if (actionKey === 1 && tenderKey === 0) {
    db.exec(`CREATE TABLE IF NOT EXISTS offer_submission_evidence (
      action_id TEXT NOT NULL REFERENCES offer_submissions(action_id), evidence_id TEXT NOT NULL,
      content_snapshot TEXT NOT NULL, content_sha256 TEXT NOT NULL, PRIMARY KEY (action_id, evidence_id)
    );
    CREATE TABLE IF NOT EXISTS offer_confirmations (
      action_id TEXT PRIMARY KEY REFERENCES offer_submissions(action_id), confirmation_json TEXT NOT NULL, resolved_at TEXT NOT NULL
    )`);
    migrateOfferActions(db, columns);
  } else if (actionKey !== 2 || tenderKey !== 1) {
    throw new Error("Cannot initialize offer actions with an unrecognized primary key");
  }
  db.exec(`${offerEvidenceTable("offer_submission_evidence", "offer_submissions")};
  ${offerConfirmationsTable("offer_confirmations", "offer_submissions")};
  CREATE TABLE IF NOT EXISTS offer_action_replays (
    id INTEGER PRIMARY KEY, action_id TEXT NOT NULL, tender_id TEXT NOT NULL, status TEXT NOT NULL, accepted INTEGER NOT NULL, created_at TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS offer_exercise_schedule (
    id INTEGER PRIMARY KEY, tender_id TEXT NOT NULL, hold_ms INTEGER NOT NULL, deadline_after_commit_ms INTEGER,
    snapshot_after_commit_ms INTEGER, set_by TEXT NOT NULL, set_at TEXT NOT NULL, consumed_by_action TEXT, consumed_at TEXT
  );
  CREATE TABLE IF NOT EXISTS offer_exercise_tenders (
    tender_id TEXT PRIMARY KEY
  );
  CREATE TABLE IF NOT EXISTS offer_exercise_assignments (
    tender_id TEXT NOT NULL, identity TEXT NOT NULL, status TEXT NOT NULL,
    PRIMARY KEY (tender_id, identity)
  );
  CREATE TABLE IF NOT EXISTS offer_snapshot_evaluations (
    id INTEGER PRIMARY KEY, tender_id TEXT NOT NULL, trigger TEXT NOT NULL, as_of TEXT NOT NULL, deadline_at TEXT,
    snapshot_final INTEGER NOT NULL, reason TEXT, pending_json TEXT NOT NULL
  )`);
}

// A simulated receipt is shown under its own name, never where a geo-secondary receipt would be read.
function receiptFields(attempt: Row): Record<string, unknown> {
  if (!attempt.confirmation_json) return {};
  const receipt = JSON.parse(String(attempt.confirmation_json)) as Record<string, unknown>;
  return { [receipt.simulated === true ? "simulated_confirmation" : "confirmation"]: receipt, resolved_at: attempt.resolved_at };
}

/** The case-scoped audit view of every offer action, its confirmation receipt and its protected evidence. */
export function offerAudit(db: DatabaseSync, caseId: string): Record<string, unknown> {
  const attempts = db.prepare(`SELECT s.*, c.confirmation_json, c.resolved_at FROM offer_submissions s
    LEFT JOIN offer_confirmations c ON c.tender_id = s.tender_id AND c.action_id = s.action_id
    WHERE s.tender_id = ? ORDER BY s.created_at, s.action_id`)
    .all(caseId) as Row[];
  const replays = db.prepare("SELECT action_id, status, accepted, created_at FROM offer_action_replays WHERE tender_id = ? ORDER BY id").all(caseId) as Row[];
  const schedule = db.prepare(`SELECT hold_ms, deadline_after_commit_ms, snapshot_after_commit_ms, set_by, set_at, consumed_by_action, consumed_at
    FROM offer_exercise_schedule WHERE tender_id = ? ORDER BY id`).all(caseId) as Row[];
  const evaluations = db.prepare("SELECT * FROM offer_snapshot_evaluations WHERE tender_id = ? ORDER BY id").all(caseId) as Row[];
  return {
    case_id: caseId,
    offers: (db.prepare(`SELECT supplier_org AS supplier_organisation, offer_version, status, current
      FROM offer_versions WHERE tender_id = ? ORDER BY supplier_org, offer_version`).all(caseId) as Row[])
      .map((offer) => ({ ...offer, current: !!offer.current })),
    conflicts: db.prepare(`SELECT action_id, supplier_org AS supplier_organisation, actor_id, reason, created_at
      FROM offer_action_conflicts WHERE tender_id = ? ORDER BY id`).all(caseId),
    submissions: attempts.map((attempt) => ({
      ...attemptResponse(attempt),
      supplier_organisation: attempt.supplier_org,
      actor_id: attempt.actor_id,
      signature_legal_effect: "none",
      amount_eur: attempt.amount_eur,
      case_limits_version: attempt.case_limits_version,
      case_policy_version: attempt.case_policy_version,
      reason: attempt.reason,
      created_at: attempt.created_at,
      ...receiptFields(attempt),
      ...(replays.some((replay) => replay.action_id === attempt.action_id) ? {
        replays: replays.filter((replay) => replay.action_id === attempt.action_id)
          .map((replay) => ({ at: replay.created_at, status: replay.status, accepted: !!replay.accepted })),
      } : {}),
      protected_evidence: attempt.action_kind === "withdraw" || attempt.status === PENDING
        ? { availability: "not-applicable" } : protectedEvidence(db, attempt),
    })),
    ...(offerConfirmationPolicy().kind === "simulated" ? {} : { deadline_snapshot: deadlineSnapshot(db, caseId) }),
    ...(schedule.length ? { exercise_schedule: schedule } : {}),
    ...(evaluations.length ? { deadline_snapshot_history: evaluations.map((entry) => ({
      trigger: entry.trigger, as_of: entry.as_of, deadline_at: entry.deadline_at, snapshot_final: !!entry.snapshot_final,
      reason: entry.reason, pending_actions: JSON.parse(String(entry.pending_json)),
    })) } : {}),
  };
}

export async function handleOffers(
  db: DatabaseSync, req: IncomingMessage, res: ServerResponse, url: URL, user: string, access?: PartitionedSupplierAccess,
): Promise<boolean> {
  const configured = (pattern: RegExp): RegExpExecArray | null => {
    const match = pattern.exec(url.pathname);
    return match && db.prepare("SELECT 1 FROM offer_tenders WHERE tender_id = ?").get(match[1]) ? match : null;
  };
  const readinessPath = configured(/^\/officer\/cases\/([A-Za-z0-9-]+)\/offer-readiness$/);
  if (req.method === "GET" && readinessPath) {
    if (!offerPermission(db, user, readinessPath[1], "view-offer-readiness", access)) json(res, 403, { status: "denied" });
    else json(res, 200, { status: offerReadiness(db, readinessPath[1]) });
    return true;
  }
  settleExpiredOfferActions(db);
  if (url.pathname === "/synthetic/offer-exercise-schedule") {
    if (!db.prepare("SELECT 1 FROM offer_exercise_assignments WHERE identity = ? AND status = 'active'").get(user)) {
      json(res, 403, { status: "denied" }); return true;
    }
    if (req.method !== "POST") { json(res, 405, { status: "method-not-allowed" }); return true; }
    const values = await form(req);
    const tenderId = values.get("tender") ?? "";
    const number = (name: string) => values.has(name) && values.get(name) !== "" ? Number(values.get(name)) : null;
    const hold = number("hold_ms") ?? 0, deadlineAfter = number("deadline_after_commit_ms"), snapshotAfter = number("snapshot_after_commit_ms");
    const bounded = (value: number | null) => value === null || (Number.isSafeInteger(value) && value >= 0 && value <= MAX_EXERCISE_HOLD_MS);
    if (!db.prepare("SELECT 1 FROM offer_exercise_tenders WHERE tender_id = ?").get(tenderId) ||
        !bounded(hold) || !bounded(deadlineAfter) || !bounded(snapshotAfter)) {
      json(res, 400, { status: "invalid-schedule" }); return true;
    }
    if (!db.prepare(`SELECT 1 FROM offer_exercise_assignments
      WHERE tender_id = ? AND identity = ? AND status = 'active'`).get(tenderId, user)) {
      json(res, 403, { status: "denied" }); return true;
    }
    db.prepare(`INSERT INTO offer_exercise_schedule (tender_id, hold_ms, deadline_after_commit_ms, snapshot_after_commit_ms, set_by, set_at)
      VALUES (?, ?, ?, ?, ?, ?)`).run(tenderId, hold, deadlineAfter, snapshotAfter, user, new Date().toISOString());
    json(res, 201, { status: "scheduled", tender: tenderId, applies_to: "next-offer-action", hold_ms: hold,
      deadline_after_commit_ms: deadlineAfter, snapshot_after_commit_ms: snapshotAfter });
    return true;
  }
  // A representative's own offers across their assigned tenders, never another supplier's.
  if (req.method === "GET" && url.pathname === "/supplier/tenders/offers") {
    const person = supplierIdentity(db, user);
    if (person?.kind !== "representative") { json(res, 403, { status: "denied" }); return true; }
    const tenders = db.prepare("SELECT tender_id FROM offer_tenders ORDER BY tender_id").all() as { tender_id: string }[];
    json(res, 200, { supplier_organisation: person.organisation, tenders: tenders
      .filter((tender) => authorization(db, user, tender.tender_id, "view-case") === "allowed")
      .map((tender) => supplierEvidence(db, tender.tender_id, person.organisation, user)) });
    return true;
  }
  const supplierPath = configured(/^\/supplier\/cases\/([A-Za-z0-9-]+)\/offers$/);
  if (req.method === "GET" && supplierPath) {
    const caseId = supplierPath[1];
    const person = access ? partitionedSupplierIdentity(access, user, caseId) : supplierIdentity(db, user);
    const allowed = access ? person ? "allowed" : "no-current-assignment" : authorization(db, user, caseId, "view-case");
    if (person?.kind !== "representative" || allowed !== "allowed") {
      if (person?.kind === "representative") recordScopedOfferView(db, access, user, person.organisation, caseId, "denied", allowed);
      json(res, 403, { status: "denied" });
      return true;
    }
    json(res, 200, supplierEvidence(db, caseId, person.organisation, user, access));
    return true;
  }

  const auditPath = configured(/^\/audit\/offers\/([A-Za-z0-9-]+)$/);
  if (req.method === "GET" && auditPath) {
    const caseId = auditPath[1];
    if (!offerPermission(db, user, caseId, "audit-offers", access)) {
      json(res, 403, { status: "denied" });
      return true;
    }
    json(res, 200, offerAudit(db, caseId));
    return true;
  }
  const snapshotPath = configured(/^\/officer\/cases\/([A-Za-z0-9-]+)\/deadline-snapshot$/);
  if (req.method === "GET" && snapshotPath) {
    // The responsible officer, or the case's read-only auditor, who sees the same sealed projection.
    if (!offerPermission(db, user, snapshotPath[1], "view-deadline-snapshot", access)) json(res, 403, { status: "denied" });
    else json(res, 200, deadlineSnapshot(db, snapshotPath[1]));
    return true;
  }

  const gatewayPath = configured(/^\/gateway\/(?:v1\/)?cases\/([A-Za-z0-9-]+)\/offers$/);
  if (!gatewayPath && !(supplierPath && req.method === "POST")) return false;
  const caseId = (gatewayPath ?? supplierPath)![1];
  const memberHeader = req.headers["x-mock-xroad-token"];
  const person = supplierPath ? access ? partitionedSupplierIdentity(access, user, caseId) : supplierIdentity(db, user) : undefined;
  const member = supplierPath ? (person?.kind === "representative" ? person.organisation : undefined) :
    typeof memberHeader === "string" ? gatewayMember(memberHeader) : undefined;
  if (req.method === "GET") {
    if (!member || !xroadAuthorization(db, user, caseId, member)) {
      json(res, 403, { status: "denied" });
      return true;
    }
    json(res, 200, supplierEvidence(db, caseId, member, user));
    return true;
  }
  if (req.method !== "POST") {
    json(res, 405, { status: "method-not-allowed" });
    return true;
  }
  if (!member || (supplierPath
    ? access ? !person : authorization(db, user, caseId, "submit-offer") !== "allowed"
    : !xroadAuthorization(db, user, caseId, member, "submit-offer"))) {
    json(res, 403, { status: "denied" });
    return true;
  }
  const values = await form(req);
  const confirmation = req.headers["x-synthetic-secondary-confirmation"];
  completeOfferAction(db, res, recordOfferAction(db, caseId, member, user, values, typeof confirmation === "string" ? confirmation : ""),
    (response, result) => json(response, result.status, result.body));
  return true;
}

/**
 * Sends the outcome of `recordOfferAction` on any supplier surface. A pending action is resolved only after the
 * geo-secondary is asked to confirm its commit, and an acceptance is released only once the secondary also holds
 * the recorded outcome. Without that durable boundary the action fails closed.
 */
export function completeOfferAction(
  db: DatabaseSync, res: ServerResponse, result: OfferActionResult,
  respond: (response: ServerResponse, result: OfferActionResult) => void,
): void {
  const policy = offerConfirmationPolicy();
  if (policy.kind !== "geo-secondary") return respond(res, result);
  const release = (response: ServerResponse, outcome: OfferActionResult) => {
    const withheld = { action_id: outcome.body.action_id, status: "acknowledgement-withheld", accepted: false, acknowledged: false,
      reason: "secondary-does-not-yet-hold-the-recorded-outcome", replay: "same-action-id" };
    if (outcome.body.accepted === true && !releaseAfterSecondaryConfirmation(response, policy.timeoutMs, withheld)) {
      return respond(response, { status: 503, body: withheld });
    }
    respond(response, outcome);
  };
  const pending = result.pendingAction;
  if (!pending) return release(res, result);
  const deferred = deferUntilSecondaryConfirmation(res, policy.timeoutMs,
    (later, confirmation, response) => release(response, resolveOfferAction(later, pending.caseId, pending.actionId, confirmation)), result.hold);
  if (!deferred) {
    release(res, resolveOfferAction(db, pending.caseId, pending.actionId, {
      confirmed: false, method: "none", checkpoint_version: null, checkpoint_sha256: null, primary_committed_at: null,
      primary_server: null, secondary_server: null, secondary_version: null, secondary_observed_at: null, confirmed_at: null,
      elapsed_ms: 0, timeout_ms: policy.timeoutMs, failure: "geo-secondary-confirmation-unavailable",
    }));
  }
}

function applyAcceptedAction(db: DatabaseSync, attempt: Row): void {
  const { action_id: actionId, tender_id: caseId, supplier_org: member, offer_version: offerVersion } = attempt;
  if (attempt.action_kind === "withdraw") {
    db.prepare(`UPDATE offer_versions SET current = 0, status = 'withdrawn'
      WHERE tender_id = ? AND supplier_org = ? AND offer_version = ?`).run(caseId, member, offerVersion);
    return;
  }
  const evidenceIds = JSON.parse(String(attempt.evidence_ids_json)) as string[];
  const snapshot = db.prepare(`SELECT evidence_id, content FROM offer_evidence
    WHERE tender_id = ? AND supplier_org = ? AND offer_version = ? AND evidence_id IN (${evidenceIds.map(() => "?").join(",")})`)
    .all(caseId, member, offerVersion, ...evidenceIds) as Row[];
  const protect = db.prepare(`INSERT INTO offer_submission_evidence
    (action_id, evidence_id, content_snapshot, content_sha256, tender_id) VALUES (?, ?, ?, ?, ?)`);
  for (const item of snapshot) protect.run(actionId, item.evidence_id, item.content, digest(String(item.content)), caseId);
  db.prepare("UPDATE offer_versions SET current = 0 WHERE tender_id = ? AND supplier_org = ?").run(caseId, member);
  db.prepare(`INSERT INTO offer_versions
    (tender_id, supplier_org, offer_version, content, amount_eur, status, current)
    VALUES (?, ?, ?, ?, ?, 'accepted', 1)
    ON CONFLICT(tender_id, supplier_org, offer_version) DO UPDATE SET content=excluded.content,
      amount_eur=excluded.amount_eur, status='accepted', current=1`)
    .run(caseId, member, offerVersion, attempt.payload, attempt.amount_eur);
}

/**
 * A pending action left without an outcome (an interrupted request, or a failover that carried only the action)
 * was never acknowledged, so once its timeout and resolution grace have passed it is a failed attempt.
 */
export function settleExpiredOfferActions(db: DatabaseSync, now: Date = new Date()): void {
  const policy = offerConfirmationPolicy();
  if (policy.kind !== "geo-secondary") return;
  const cutoff = new Date(now.getTime() - policy.timeoutMs - policy.graceMs).toISOString();
  const expired = db.prepare(`SELECT tender_id, action_id FROM offer_submissions WHERE status = '${PENDING}' AND created_at < ?`).all(cutoff) as Row[];
  for (const { tender_id: caseId, action_id: actionId } of expired) {
    db.prepare(`UPDATE offer_submissions SET status = 'retryable-failure', reason = 'secondary-confirmation-not-within-timeout',
      secondary_confirmation = 'unresolved-at-timeout' WHERE tender_id = ? AND action_id = ?`).run(caseId, actionId);
    db.prepare("INSERT OR REPLACE INTO offer_confirmations (action_id, confirmation_json, resolved_at, tender_id) VALUES (?, ?, ?, ?)")
      .run(actionId, JSON.stringify({ confirmed: false, failure: "no-outcome-recorded-within-timeout", timeout_ms: policy.timeoutMs }),
        now.toISOString(), caseId);
  }
}

/** Decides a pending action from what the geo-secondary was observed to hold for its commit. */
export function resolveOfferAction(db: DatabaseSync, caseId: string, actionId: string, confirmation: SecondaryConfirmation): OfferActionResult {
  const attempt = db.prepare("SELECT * FROM offer_submissions WHERE tender_id = ? AND action_id = ?").get(caseId, actionId) as Row | undefined;
  if (!attempt) throw new Error("Unknown offer action");
  if (attempt.status !== PENDING) return { status: 200, body: attemptResponse(attempt) };
  const tender = db.prepare("SELECT deadline_at FROM offer_tenders WHERE tender_id = ?").get(attempt.tender_id) as Row | undefined;
  // The primary's own commit time decides timeliness; a commit that landed after the deadline is not a pre-deadline action.
  const late = !!confirmation.primary_committed_at && !!tender &&
    new Date(confirmation.primary_committed_at) > new Date(String(tender.deadline_at));
  const outcome = !confirmation.confirmed
    ? { status: "retryable-failure", reason: "secondary-confirmation-not-within-timeout", label: "not-confirmed-within-timeout" }
    : late ? { status: "blocked", reason: "submission-window-closed", label: GEO_CONFIRMED }
      : { status: "accepted", reason: "", label: GEO_CONFIRMED };
  const accepted = Number(outcome.status === "accepted");
  db.exec("BEGIN");
  try {
    db.prepare(`UPDATE offer_submissions SET status = ?, accepted = ?, acknowledged = ?, secondary_confirmation = ?,
      confirmation_within_timeout = ?, reason = ? WHERE tender_id = ? AND action_id = ?`)
      .run(outcome.status, accepted, accepted, outcome.label, Number(confirmation.confirmed), outcome.reason, caseId, actionId);
    db.prepare("INSERT OR REPLACE INTO offer_confirmations (action_id, confirmation_json, resolved_at, tender_id) VALUES (?, ?, ?, ?)")
      .run(actionId, JSON.stringify(confirmation), new Date().toISOString(), caseId);
    if (accepted) applyAcceptedAction(db, attempt);
    db.exec("COMMIT");
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
  const resolved = db.prepare("SELECT * FROM offer_submissions WHERE tender_id = ? AND action_id = ?").get(caseId, actionId) as Row;
  return { status: accepted ? 201 : 200, body: attemptResponse(resolved) };
}

export function hasPendingOfferActions(db: DatabaseSync, caseId: string): boolean {
  settleExpiredOfferActions(db);
  return !!db.prepare(`SELECT 1 FROM offer_submissions WHERE tender_id = ? AND status = '${PENDING}' LIMIT 1`).get(caseId);
}

/**
 * The offers that count at the deadline. It is not final before the deadline or while any committed action still
 * awaits its geo-secondary outcome; offer content stays sealed.
 */
export function deadlineSnapshot(db: DatabaseSync, caseId: string, now: Date = new Date()): Record<string, unknown> {
  settleExpiredOfferActions(db, now);
  const tender = db.prepare("SELECT deadline_at FROM offer_tenders WHERE tender_id = ?").get(caseId) as Row | undefined;
  const pending = db.prepare(`SELECT action_id, supplier_org AS supplier_organisation, created_at FROM offer_submissions
    WHERE tender_id = ? AND status = '${PENDING}' ORDER BY created_at, action_id`).all(caseId) as Row[];
  const passed = !!tender && now >= new Date(String(tender.deadline_at));
  const final = passed && pending.length === 0;
  const offers = final ? (db.prepare(`SELECT v.supplier_org AS supplier_organisation, v.offer_version,
      (SELECT s.action_id FROM offer_submissions s WHERE s.tender_id = v.tender_id AND s.supplier_org = v.supplier_org
        AND s.offer_version = v.offer_version AND s.accepted = 1 AND s.action_kind = 'submit'
        ORDER BY s.created_at DESC, s.action_id DESC LIMIT 1) AS supplier_action_id
    FROM offer_versions v WHERE v.tender_id = ? AND v.status = 'accepted' AND v.current = 1
    ORDER BY v.supplier_org`).all(caseId) as Row[]).map((offer) => ({ ...offer, timely: true })) : [];
  return {
    case_id: caseId, deadline_at: tender?.deadline_at ?? null, as_of: now.toISOString(), snapshot_final: final,
    reason: final ? null : !passed ? "deadline-not-reached" : "pending-offer-confirmations",
    pending_actions: pending.map((action) => ({ action_id: action.action_id, supplier_organisation: action.supplier_organisation })),
    offers,
  };
}

export type OfferActionResult = { status: number; body: Record<string, unknown>;
  pendingAction?: { caseId: string; actionId: string }; hold?: ConfirmationHold };

export function recordSnapshotEvaluation(db: DatabaseSync, caseId: string, trigger: string): void {
  const snapshot = deadlineSnapshot(db, caseId);
  db.prepare(`INSERT INTO offer_snapshot_evaluations (tender_id, trigger, as_of, deadline_at, snapshot_final, reason, pending_json)
    VALUES (?, ?, ?, ?, ?, ?, ?)`).run(caseId, trigger, String(snapshot.as_of), snapshot.deadline_at as string | null,
    Number(snapshot.snapshot_final), snapshot.reason as string | null, JSON.stringify(snapshot.pending_actions));
}

/**
 * The single supplier offer lifecycle shared by every permitted surface. Callers must already have checked the
 * actor's current authority and must send the result through `completeOfferAction`. `confirmationMode` is the
 * simulated secondary-confirmation result ("positive", "late" or anything else for missing) used only by local
 * SQLite; it is never proof of an actual geo-secondary receipt and is ignored by durable storage.
 */
export function recordOfferAction(
  db: DatabaseSync, caseId: string, member: string, user: string, values: URLSearchParams, confirmationMode: string,
  signatureMode: "simulated" | "jws-ed25519" = "simulated",
): OfferActionResult {
  settleExpiredOfferActions(db);
  const procedure = db.prepare("SELECT * FROM offer_procedure WHERE tender_id = ?").get(caseId) as Row | undefined;
  if (!procedure) {
    return { status: 409, body: { status: "procedure-configuration-unavailable" } };
  }
  if (procedure.requires_variants) {
    return { status: 409, body: { status: "unsupported-offer-variants-stop-and-escalate-before-proceeding" } };
  }
  const actionId = values.get("action_id")?.trim() ?? "";
  const action = values.get("action") ?? "submit";
  const offerVersion = values.get("offer_version")?.trim() ?? "";
  const signedVersion = action === "withdraw" ? "" : values.get("signed_version")?.trim() ?? "";
  const evidenceIds = [...new Set((values.get("evidence_ids") ?? "").split(",").map((id) => id.trim()).filter(Boolean))].sort();
  const amount = Number(values.get("amount_eur"));
  const payload = values.get("confidential_content") ?? "";
  if (!/^[A-Za-z0-9][A-Za-z0-9-]{2,100}$/.test(actionId) || !offerVersion ||
      !["submit", "withdraw"].includes(action) || (action === "submit" &&
      (!signedVersion || !Number.isSafeInteger(amount) || amount <= 0 || !payload)) ||
      (action === "withdraw" && (values.has("signed_version") || values.has("amount_eur") ||
        values.has("evidence_ids") || values.has("confidential_content")))) {
    return { status: 400, body: { status: "invalid-submission" } };
  }
  const requestHash = digest(JSON.stringify({ caseId, member, offerVersion, signedVersion, evidenceIds, amount, payload,
    ...(action === "withdraw" ? { action } : {}) }));
  const previous = db.prepare("SELECT * FROM offer_submissions WHERE tender_id = ? AND action_id = ?").get(caseId, actionId) as Row | undefined;
  if (previous) {
    if (previous.supplier_org === member && previous.request_hash === requestHash) recordOfferReplay(db, previous, user);
    if (previous.supplier_org !== member || previous.request_hash !== requestHash) {
      db.prepare(`INSERT INTO offer_action_conflicts (action_id, tender_id, supplier_org, actor_id, reason, created_at)
        VALUES (?, ?, ?, ?, 'action-id-conflict', ?)`).run(actionId, caseId, member, user, new Date().toISOString());
      return { status: 409, body: { status: "action-id-conflict" } };
    }
    const replay = attemptResponse(previous);
    db.prepare("INSERT INTO offer_action_replays (action_id, tender_id, status, accepted, created_at) VALUES (?, ?, ?, ?, ?)")
      .run(actionId, caseId, String(replay.status), Number(!!replay.accepted), new Date().toISOString());
    return { status: previous.acknowledged && !replay.acknowledged ? 503 : 200, body: replay };
  }

  const now = new Date();
  const tender = db.prepare("SELECT * FROM offer_tenders WHERE tender_id = ?").get(caseId) as Row | undefined;
  const version = db.prepare(`SELECT * FROM offer_versions
    WHERE tender_id = ? AND supplier_org = ? AND offer_version = ?`).get(caseId, member, offerVersion) as Row | undefined;
  const withdrawn = db.prepare(`SELECT 1 FROM offer_submissions
    WHERE tender_id = ? AND supplier_org = ? AND action_kind = 'withdraw' AND accepted = 1 LIMIT 1`).get(caseId, member);
  const current = db.prepare(`SELECT 1 FROM offer_versions
    WHERE tender_id = ? AND supplier_org = ? AND current = 1`).get(caseId, member);
  const requiredEvidence = version
    ? db.prepare(`SELECT evidence_id, available FROM offer_evidence WHERE tender_id = ? AND supplier_org = ?
      AND offer_version = ?`).all(caseId, member, offerVersion) as Row[]
    : [];
  const requiredIds = requiredEvidence.filter((item) => item.available).map((item) => String(item.evidence_id)).sort();
  const supplied = db.prepare(`SELECT evidence_id, available FROM offer_evidence
    WHERE tender_id = ? AND supplier_org = ? AND offer_version = ? AND evidence_id IN (${evidenceIds.length ? evidenceIds.map(() => "?").join(",") : "NULL"})`)
    .all(caseId, member, offerVersion, ...evidenceIds) as Row[];
  const evidenceValid = requiredIds.length > 0 &&
    requiredIds.every((id) => evidenceIds.includes(id)) &&
    supplied.length === evidenceIds.length && supplied.every((item) => !!item.available);
  const limit = db.prepare(`SELECT status, limits_json, version, policy_version FROM case_limit_versions
    WHERE case_reference = ? ORDER BY version_number DESC LIMIT 1`).get(caseId) as Row | undefined;
  const maximum = limit ? Number((JSON.parse(String(limit.limits_json)) as { maximum_total_value_eur: number }).maximum_total_value_eur) : 0;
  const policy = offerConfirmationPolicy();
  let blocked: string | undefined;
  if (!tender || now > new Date(String(tender.deadline_at))) blocked = "submission-window-closed";
  // One supplier's actions on a tender are decided in commit order, so a second waits for the first outcome.
  else if (db.prepare(`SELECT 1 FROM offer_submissions WHERE tender_id = ? AND supplier_org = ? AND status = '${PENDING}' LIMIT 1`)
    .get(caseId, member)) blocked = "prior-action-pending-confirmation";
  else if (!version) blocked = "offer-version-unavailable";
  else if (action === "withdraw" && !version.current) blocked = "offer-version-not-current";
  else if (action === "withdraw") { /* No offer content or price is changed by withdrawal. */ }
  else if (!current && withdrawn && !procedure?.resubmission_permitted) blocked = "resubmission-not-permitted";
  else if (version.status === "accepted" || version.status === "withdrawn") blocked = "offer-version-already-used";
  else if (signedVersion !== offerVersion) blocked = "signed-version-mismatch";
  else if (amount !== Number(version.amount_eur) || payload !== String(version.content)) blocked = "signed-version-content-mismatch";
  else if (!evidenceValid) blocked = "required-evidence-missing-or-inaccessible";
  else if (limit?.status !== "published" || amount > maximum) blocked = "case-limit-not-satisfied";

  const confirmationRequired = policy.kind !== "simulated" || !!tender?.secondary_confirmation_required;
  // Configuration and healthy replication links are not transaction-specific secondary receipts.
  if (policy.kind !== "simulated") confirmationMode = "missing";
  const scheduled = blocked ? undefined : db.prepare(`SELECT * FROM offer_exercise_schedule
    WHERE tender_id = ? AND consumed_by_action IS NULL ORDER BY id LIMIT 1`).get(caseId) as Row | undefined;
  const timeoutMs = policy.kind === "geo-secondary" ? policy.timeoutMs : 30_000;
  // In the local simulation an exercise hold past the timeout is the labelled late confirmation.
  if (scheduled && policy.kind === "simulated" && Number(scheduled.hold_ms) >= timeoutMs && confirmationMode === "positive") confirmationMode = "late";
  const awaitsSecondary = !blocked && policy.kind === "geo-secondary";
  const singleRegion = !blocked && policy.kind === "single-region";
  const confirmationStatus = awaitsSecondary ? "pending" : singleRegion ? SINGLE_REGION :
    !confirmationRequired ? "not-required" :
      confirmationMode === "positive" ? "positive-simulated" :
        confirmationMode === "late" ? "late-positive-simulated" : "missing";
  const timedOut = !blocked && !awaitsSecondary && !singleRegion && confirmationRequired && confirmationMode !== "positive";
  const status = blocked ? "blocked" : awaitsSecondary ? PENDING : timedOut ? "retryable-failure" : "accepted";
  const accepted = status === "accepted";
  const createdAt = now.toISOString();
  // The labelled local simulation keeps a receipt of its own: when its simulated confirmation was applied and when
  // the outcome was recorded. It is marked simulated and names no server or checkpoint, so it cannot pass for a
  // geo-secondary receipt.
  const simulatedLabel = policy.kind === "simulated" && !blocked && confirmationRequired ? confirmationStatus : null;
  const simulatedConfirmedAt = simulatedLabel === "positive-simulated" ? new Date().toISOString() : null;
  const attempt = {
    action_id: actionId, tender_id: caseId, supplier_org: member, actor_id: user, action_kind: action,
    offer_version: offerVersion, signed_version: signedVersion, amount_eur: amount, payload,
    evidence_ids_json: JSON.stringify(evidenceIds), request_hash: requestHash, status, accepted: Number(accepted),
    signature_mode: action === "withdraw" && signatureMode === "simulated" ? "not-applicable" : signatureMode,
    secondary_confirmation: blocked ? "not-requested" : confirmationStatus,
    confirmation_within_timeout: Number(accepted && !singleRegion && (!confirmationRequired || confirmationMode === "positive")),
    acknowledged: Number(accepted), reason: blocked ?? (timedOut ? "secondary-confirmation-not-within-timeout" : ""),
    created_at: createdAt,
  };
  db.exec("SAVEPOINT offer_action");
  try {
    db.prepare(`INSERT INTO offer_submissions
      (action_id, tender_id, supplier_org, actor_id, offer_version, signed_version, amount_eur, payload,
        evidence_ids_json, request_hash, status, accepted, signature_mode, secondary_confirmation,
        confirmation_within_timeout,       acknowledged, reason, created_at, case_limits_version, case_policy_version, action_kind)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
      .run(
        attempt.action_id, attempt.tender_id, attempt.supplier_org, attempt.actor_id, attempt.offer_version,
        attempt.signed_version, attempt.amount_eur, attempt.payload, attempt.evidence_ids_json, attempt.request_hash,
        attempt.status, attempt.accepted, attempt.signature_mode, attempt.secondary_confirmation,
        attempt.confirmation_within_timeout, attempt.acknowledged, attempt.reason, attempt.created_at,
        limit?.version ?? null, limit?.policy_version ?? null, action,
      );
    if (accepted) applyAcceptedAction(db, attempt);
    if (simulatedLabel) {
      const recordedAt = new Date().toISOString();
      db.prepare("INSERT INTO offer_confirmations (action_id, confirmation_json, resolved_at, tender_id) VALUES (?, ?, ?, ?)").run(actionId, JSON.stringify({
        simulated: true, method: "labelled-local-simulation", label: simulatedLabel, confirmed: simulatedConfirmedAt !== null,
        confirmed_at: simulatedConfirmedAt, checkpoint_version: null, checkpoint_sha256: null, primary_committed_at: null,
        primary_server: null, secondary_server: null, secondary_version: null, timeout_ms: timeoutMs,
        failure: simulatedConfirmedAt ? null : simulatedLabel === "late-positive-simulated"
          ? "simulated-confirmation-after-timeout" : "no-simulated-confirmation",
        // A late simulated confirmation is applied only after the timeout failure has been recorded.
        ...(simulatedLabel === "late-positive-simulated"
          ? { late_confirmation: { simulated: true, confirmed: true, confirmed_at: new Date().toISOString() } } : {}),
      }), recordedAt, caseId);
    }
    if (scheduled) {
      db.prepare("UPDATE offer_exercise_schedule SET consumed_by_action = ?, consumed_at = ? WHERE id = ?").run(actionId, createdAt, scheduled.id);
      // The simulation resolves at once, so its deadline falls straight after the commit; a real fence is held past it.
      if (scheduled.deadline_after_commit_ms !== null) {
        db.prepare("UPDATE offer_tenders SET deadline_at = ? WHERE tender_id = ?").run(
          new Date(now.getTime() + (awaitsSecondary ? Number(scheduled.deadline_after_commit_ms) : 1)).toISOString(), caseId);
      }
    }
    db.exec("RELEASE offer_action");
  } catch (error) {
    db.exec("ROLLBACK TO offer_action; RELEASE offer_action");
    throw error;
  }
  return {
    status: accepted ? 201 : 200, body: attemptResponse(attempt),
    ...(awaitsSecondary ? { pendingAction: { caseId, actionId } } : {}),
    ...(awaitsSecondary && scheduled ? { hold: {
      holdMs: Number(scheduled.hold_ms),
      during: scheduled.snapshot_after_commit_ms === null ? [] : [{
        afterMs: Number(scheduled.snapshot_after_commit_ms),
        run: (later: DatabaseSync) => recordSnapshotEvaluation(later, caseId, "exercise-schedule-checkpoint"),
      }],
    } } : {}),
  };
}
