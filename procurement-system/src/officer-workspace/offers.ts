import { createHash } from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";
import type { DatabaseSync } from "node:sqlite";
import { authorization, gatewayMember, supplierIdentity, xroadAuthorization } from "./access.ts";
import { REVIEW_TENDERS, reviewTender } from "./review-tenders.ts";

type Row = Record<string, any>;

const tenders = [
  { id: "SYN-LIMIT-001", deadline: "2099-12-31T23:59:59.000Z", organisations: ["org-amber-pine", "org-silver-birch"] },
  { id: "SYN-LIMIT-002", deadline: "2099-12-31T23:59:59.000Z", organisations: ["org-amber-pine", "org-silver-birch"] },
  { id: "SYN-VARIANTS-001", deadline: "2099-12-31T23:59:59.000Z", organisations: ["org-amber-pine"] },
  { id: "SYN-REVIEW-001", deadline: "2020-05-01T09:00:00.000Z", organisations: ["org-amber-pine", "org-silver-birch"] },
];

const initialVersions = [
  {
    tender: "SYN-LIMIT-001", organisation: "org-amber-pine", version: "offer-A-v1",
    content: "SYNTHETIC-CONFIDENTIAL-OFFER-A-7f31c4", amount: 50000, status: "draft",
  },
  {
    tender: "SYN-LIMIT-001", organisation: "org-amber-pine", version: "offer-A-v2",
    content: "SYNTHETIC-OFFER-A-V2", amount: 51000, status: "draft",
  },
  {
    tender: "SYN-LIMIT-001", organisation: "org-amber-pine", version: "offer-A-match-v1",
    content: "MATCH001-SUPPLIER-A-OFFER-9C21", amount: 50500, status: "draft",
  },
  {
    tender: "SYN-LIMIT-001", organisation: "org-silver-birch", version: "offer-B-v1",
    content: "SYNTHETIC-CONFIDENTIAL-OFFER-B-2a90d6", amount: 51000, status: "accepted",
  },
  {
    tender: "SYN-LIMIT-002", organisation: "org-amber-pine", version: "offer-C-v1",
    content: "SYNTHETIC-CONFIDENTIAL-OFFER-C-5c8e12", amount: 52000, status: "accepted",
  },
  {
    tender: "SYN-LIMIT-002", organisation: "org-amber-pine", version: "offer-C-v2",
    content: "SYNTHETIC-CONFIDENTIAL-OFFER-C-REV2-1d6b73", amount: 53000, status: "draft",
  },
  {
    tender: "SYN-LIMIT-002", organisation: "org-amber-pine", version: "offer-C-v3",
    content: "SYNTHETIC-CONFIDENTIAL-OFFER-C-RESUBMIT-6b9f82", amount: 54000, status: "draft",
  },
  {
    tender: "SYN-LIMIT-002", organisation: "org-silver-birch", version: "offer-D-v1",
    content: "SYNTHETIC-CONFIDENTIAL-OFFER-D-b49f20", amount: 54000, status: "accepted",
  },
];

const evidenceFixtures = [
  ["SYN-LIMIT-001", "org-amber-pine", "offer-A-v1", "evidence-A-v1-spec", "Synthetic A specification evidence", 1],
  ["SYN-LIMIT-001", "org-amber-pine", "offer-A-v1", "evidence-A-v1-price", "Synthetic A price evidence", 1],
  ["SYN-LIMIT-001", "org-amber-pine", "offer-A-v2", "evidence-A-v2-spec", "Synthetic A revised evidence", 1],
  ["SYN-LIMIT-001", "org-amber-pine", "offer-A-match-v1", "evidence-A-match-spec", "Synthetic matched-journey specification", 1],
  ["SYN-LIMIT-001", "org-amber-pine", "offer-A-match-v1", "evidence-A-match-price", "Synthetic matched-journey price", 1],
  ["SYN-LIMIT-001", "org-silver-birch", "offer-B-v1", "evidence-B-v1-spec", "Synthetic B specification evidence", 1],
  ["SYN-LIMIT-001", "org-silver-birch", "offer-B-v1", "evidence-B-v1-price", "Synthetic B price evidence", 1],
  ["SYN-LIMIT-002", "org-amber-pine", "offer-C-v2", "evidence-C-v2-spec", "Synthetic C specification evidence", 1],
  ["SYN-LIMIT-002", "org-amber-pine", "offer-C-v2", "evidence-C-v2-price", "Synthetic C price evidence", 1],
  ["SYN-LIMIT-002", "org-amber-pine", "offer-C-v2", "evidence-C-v2-inaccessible", "Synthetic inaccessible C evidence", 0],
  ["SYN-LIMIT-002", "org-amber-pine", "offer-C-v3", "evidence-C-v3-spec", "Synthetic C resubmission specification", 1],
  ["SYN-LIMIT-002", "org-amber-pine", "offer-C-v3", "evidence-C-v3-price", "Synthetic C resubmission price", 1],
  ["SYN-LIMIT-002", "org-silver-birch", "offer-D-v1", "evidence-D-v1-spec", "Synthetic D specification evidence", 1],
  ["SYN-LIMIT-002", "org-silver-birch", "offer-D-v1", "evidence-D-v1-price", "Synthetic D price evidence", 1],
] as const;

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

function attemptResponse(attempt: Row): Record<string, unknown> {
  const unproven = process.env.WORKSPACE_STORAGE === "azure-sql-checkpoint" && !!attempt.acknowledged;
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

function supplierEvidence(db: DatabaseSync, caseId: string, organisation: string): Record<string, unknown> {
  const offers = db.prepare(`SELECT offer_version, content, amount_eur, status, current
    FROM offer_versions WHERE tender_id = ? AND supplier_org = ? ORDER BY offer_version`)
    .all(caseId, organisation) as Row[];
  const attempts = db.prepare(`SELECT action_id, offer_version, signed_version, status, accepted, signature_mode,
    secondary_confirmation, confirmation_within_timeout, acknowledged, case_limits_version, case_policy_version, created_at, action_kind
    FROM offer_submissions WHERE tender_id = ? AND supplier_org = ? ORDER BY created_at, action_id`)
    .all(caseId, organisation) as Row[];
  return {
    case_id: caseId,
    supplier_organisation: organisation,
    readiness: caseId === "SYN-VARIANTS-001" ? "unsupported-offer-variants-stop-and-escalate-before-proceeding" : "ready",
    offers: offers.map((offer) => ({ ...offer, current: !!offer.current })),
    submissions: attempts.map(attemptResponse),
  };
}

function auditorFor(caseId: string): string {
  return caseId === "SYN-LIMIT-001" ? "auditor-limit-001" : "auditor-limit-002";
}

function protectedEvidence(db: DatabaseSync, attempt: Row): Record<string, unknown> {
  const references = JSON.parse(String(attempt.evidence_ids_json)) as string[];
  const rows = db.prepare(`SELECT evidence_id, content_snapshot, content_sha256 FROM offer_submission_evidence
    WHERE action_id = ? ORDER BY evidence_id`).all(attempt.action_id) as Row[];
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
    CREATE TABLE IF NOT EXISTS offer_submissions (
      action_id TEXT PRIMARY KEY, tender_id TEXT NOT NULL, supplier_org TEXT NOT NULL, actor_id TEXT NOT NULL,
      offer_version TEXT NOT NULL, signed_version TEXT NOT NULL, amount_eur INTEGER NOT NULL, payload TEXT NOT NULL,
      evidence_ids_json TEXT NOT NULL, request_hash TEXT NOT NULL, status TEXT NOT NULL, accepted INTEGER NOT NULL,
      signature_mode TEXT NOT NULL, secondary_confirmation TEXT NOT NULL, confirmation_within_timeout INTEGER NOT NULL,
      acknowledged INTEGER NOT NULL, reason TEXT NOT NULL, created_at TEXT NOT NULL,
      case_limits_version TEXT, case_policy_version TEXT
    );
    CREATE TABLE IF NOT EXISTS offer_submission_evidence (
      action_id TEXT NOT NULL REFERENCES offer_submissions(action_id), evidence_id TEXT NOT NULL,
      content_snapshot TEXT NOT NULL, content_sha256 TEXT NOT NULL,
      PRIMARY KEY (action_id, evidence_id)
    );
    CREATE TABLE IF NOT EXISTS offer_action_conflicts (
      id INTEGER PRIMARY KEY, action_id TEXT NOT NULL, tender_id TEXT NOT NULL, supplier_org TEXT NOT NULL,
      actor_id TEXT NOT NULL, reason TEXT NOT NULL, created_at TEXT NOT NULL
    );
  `);
  const columns = db.prepare("PRAGMA table_info(offer_submissions)").all() as Row[];
  if (!columns.some((column) => column.name === "action_kind")) {
    db.exec("ALTER TABLE offer_submissions ADD COLUMN action_kind TEXT NOT NULL DEFAULT 'submit'");
  }
  const tender = db.prepare("INSERT OR IGNORE INTO offer_tenders VALUES (?, ?, 1)");
  const membership = db.prepare("INSERT OR IGNORE INTO offer_supplier_memberships VALUES (?, ?)");
  for (const fixture of tenders) {
    tender.run(fixture.id, fixture.deadline);
    for (const organisation of fixture.organisations) membership.run(fixture.id, organisation);
  }
  const procedure = db.prepare("INSERT OR IGNORE INTO offer_procedure VALUES (?, ?, ?)");
  procedure.run("SYN-LIMIT-001", 0, 0);
  procedure.run("SYN-LIMIT-002", 0, 1);
  procedure.run("SYN-VARIANTS-001", 1, 0);
  const version = db.prepare(`INSERT OR IGNORE INTO offer_versions
    (tender_id, supplier_org, offer_version, content, amount_eur, status, current)
    VALUES (?, ?, ?, ?, ?, ?, ?)`);
  for (const fixture of initialVersions) version.run(
    fixture.tender, fixture.organisation, fixture.version, fixture.content, fixture.amount, fixture.status,
    Number(fixture.status === "accepted"),
  );
  const evidence = db.prepare("INSERT OR IGNORE INTO offer_evidence VALUES (?, ?, ?, ?, ?, ?)");
  for (const [tenderId, organisation, offerVersion, evidenceId, content, available] of evidenceFixtures) {
    evidence.run(evidenceId, tenderId, organisation, offerVersion, content, available);
  }
}

export async function handleOffers(
  db: DatabaseSync, req: IncomingMessage, res: ServerResponse, url: URL, user: string,
): Promise<boolean> {
  if (req.method === "GET" && url.pathname === "/officer/cases/SYN-VARIANTS-001/offer-readiness") {
    if (user !== "officer-case-001") json(res, 403, { status: "denied" });
    else json(res, 200, { status: "unsupported-offer-variants-stop-and-escalate-before-proceeding" });
    return true;
  }
  // A representative's own offers across every review tender they are assigned to, never another supplier's.
  if (req.method === "GET" && url.pathname === "/supplier/tenders/offers") {
    const person = supplierIdentity(db, user);
    if (person?.kind !== "representative") { json(res, 403, { status: "denied" }); return true; }
    json(res, 200, { supplier_organisation: person.organisation, tenders: REVIEW_TENDERS
      .filter((tender) => authorization(db, user, tender.id, "view-case") === "allowed")
      .map((tender) => supplierEvidence(db, tender.id, person.organisation)) });
    return true;
  }
  const anySupplierPath = /^\/supplier\/cases\/([A-Za-z0-9-]+)\/offers$/.exec(url.pathname);
  const supplierPath = anySupplierPath && (/^SYN-LIMIT-00[12]$/.test(anySupplierPath[1]) || reviewTender(anySupplierPath[1])) ? anySupplierPath : null;
  if (req.method === "GET" && supplierPath) {
    const caseId = supplierPath[1];
    const person = supplierIdentity(db, user);
    if (person?.kind !== "representative" || authorization(db, user, caseId, "view-case") !== "allowed") {
      json(res, 403, { status: "denied" });
      return true;
    }
    json(res, 200, supplierEvidence(db, caseId, person.organisation));
    return true;
  }

  const auditPath = /^\/audit\/offers\/(SYN-LIMIT-00[12])$/.exec(url.pathname);
  if (req.method === "GET" && auditPath) {
    const caseId = auditPath[1];
    if (user !== auditorFor(caseId)) {
      json(res, 403, { status: "denied" });
      return true;
    }
    const attempts = db.prepare("SELECT * FROM offer_submissions WHERE tender_id = ? ORDER BY created_at, action_id")
      .all(caseId) as Row[];
    json(res, 200, {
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
        protected_evidence: attempt.action_kind === "withdraw" ? { availability: "not-applicable" } : protectedEvidence(db, attempt),
      })),
    });
    return true;
  }

  const anyGatewayPath = /^\/gateway\/(?:v1\/)?cases\/([A-Za-z0-9-]+)\/offers$/.exec(url.pathname);
  const gatewayPath = anyGatewayPath && (/^(SYN-LIMIT-00[12]|SYN-VARIANTS-001)$/.test(anyGatewayPath[1]) || reviewTender(anyGatewayPath[1])) ? anyGatewayPath : null;
  if (!gatewayPath && !(supplierPath && req.method === "POST")) return false;
  const caseId = (gatewayPath ?? supplierPath)![1];
  const memberHeader = req.headers["x-mock-xroad-token"];
  const person = supplierPath ? supplierIdentity(db, user) : undefined;
  const member = supplierPath ? (person?.kind === "representative" ? person.organisation : undefined) :
    typeof memberHeader === "string" ? gatewayMember(memberHeader) : undefined;
  if (req.method === "GET") {
    if (!member || !xroadAuthorization(db, user, caseId, member)) {
      json(res, 403, { status: "denied" });
      return true;
    }
    json(res, 200, supplierEvidence(db, caseId, member));
    return true;
  }
  if (req.method !== "POST") {
    json(res, 405, { status: "method-not-allowed" });
    return true;
  }
  if (!member || (supplierPath
    ? authorization(db, user, caseId, "submit-offer") !== "allowed"
    : !xroadAuthorization(db, user, caseId, member, "submit-offer"))) {
    json(res, 403, { status: "denied" });
    return true;
  }
  const values = await form(req);
  const confirmation = req.headers["x-synthetic-secondary-confirmation"];
  const result = recordOfferAction(db, caseId, member, user, values, typeof confirmation === "string" ? confirmation : "");
  json(res, result.status, result.body);
  return true;
}

export type OfferActionResult = { status: number; body: Record<string, unknown> };

/**
 * The single supplier offer lifecycle shared by every permitted surface. Callers must already have checked the
 * actor's current authority. `confirmationMode` is the simulated secondary-confirmation result ("positive",
 * "late" or anything else for missing); it is never proof of an actual geo-secondary receipt.
 */
export function recordOfferAction(
  db: DatabaseSync, caseId: string, member: string, user: string, values: URLSearchParams, confirmationMode: string,
): OfferActionResult {
  const procedure = db.prepare("SELECT * FROM offer_procedure WHERE tender_id = ?").get(caseId) as Row | undefined;
  if (procedure?.requires_variants) {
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
  const previous = db.prepare("SELECT * FROM offer_submissions WHERE action_id = ?").get(actionId) as Row | undefined;
  if (previous) {
    if (previous.tender_id !== caseId || previous.supplier_org !== member || previous.request_hash !== requestHash) {
      db.prepare(`INSERT INTO offer_action_conflicts (action_id, tender_id, supplier_org, actor_id, reason, created_at)
        VALUES (?, ?, ?, ?, 'action-id-conflict', ?)`).run(actionId, caseId, member, user, new Date().toISOString());
      return { status: 409, body: { status: "action-id-conflict" } };
    }
    if (process.env.WORKSPACE_STORAGE === "azure-sql-checkpoint" && previous.acknowledged) {
      return { status: 503, body: attemptResponse(previous) };
    }
    return { status: 200, body: attemptResponse(previous) };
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
  let blocked: string | undefined;
  if (!tender || now > new Date(String(tender.deadline_at))) blocked = "submission-window-closed";
  else if (!version) blocked = "offer-version-unavailable";
  else if (action === "withdraw" && !version.current) blocked = "offer-version-not-current";
  else if (action === "withdraw") { /* No offer content or price is changed by withdrawal. */ }
  else if (!current && withdrawn && !procedure?.resubmission_permitted) blocked = "resubmission-not-permitted";
  else if (version.status === "accepted" || version.status === "withdrawn") blocked = "offer-version-already-used";
  else if (signedVersion !== offerVersion) blocked = "signed-version-mismatch";
  else if (amount !== Number(version.amount_eur) || payload !== String(version.content)) blocked = "signed-version-content-mismatch";
  else if (!evidenceValid) blocked = "required-evidence-missing-or-inaccessible";
  else if (limit?.status !== "published" || amount > maximum) blocked = "case-limit-not-satisfied";

  const confirmationRequired = process.env.WORKSPACE_STORAGE === "azure-sql-checkpoint" || !!tender?.secondary_confirmation_required;
  // Configuration and healthy replication links are not transaction-specific secondary receipts.
  if (process.env.WORKSPACE_STORAGE === "azure-sql-checkpoint") confirmationMode = "missing";
  const confirmationStatus = !confirmationRequired ? "not-required" :
    confirmationMode === "positive" ? "positive-simulated" :
      confirmationMode === "late" ? "late-positive-simulated" : "missing";
  const timedOut = !blocked && confirmationRequired && confirmationMode !== "positive";
  const status = blocked ? "blocked" : timedOut ? "retryable-failure" : "accepted";
  const accepted = status === "accepted";
  const createdAt = now.toISOString();
  const attempt = {
    action_id: actionId, tender_id: caseId, supplier_org: member, actor_id: user, action_kind: action,
    offer_version: offerVersion, signed_version: signedVersion, amount_eur: amount, payload,
    evidence_ids_json: JSON.stringify(evidenceIds), request_hash: requestHash, status, accepted: Number(accepted),
    signature_mode: action === "withdraw" ? "not-applicable" : "simulated", secondary_confirmation: blocked ? "not-requested" : confirmationStatus,
    confirmation_within_timeout: Number(accepted && (!confirmationRequired || confirmationMode === "positive")),
    acknowledged: Number(accepted), reason: blocked ?? (timedOut ? "secondary-confirmation-not-within-timeout" : ""),
    created_at: createdAt,
  };
  db.exec("BEGIN");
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
    if (accepted && action === "withdraw") {
      db.prepare(`UPDATE offer_versions SET current = 0, status = 'withdrawn'
        WHERE tender_id = ? AND supplier_org = ? AND offer_version = ?`).run(caseId, member, offerVersion);
    } else if (accepted) {
      const snapshot = db.prepare(`SELECT evidence_id, content FROM offer_evidence
        WHERE tender_id = ? AND supplier_org = ? AND offer_version = ? AND evidence_id IN (${evidenceIds.map(() => "?").join(",")})`)
        .all(caseId, member, offerVersion, ...evidenceIds) as Row[];
      const protect = db.prepare(`INSERT INTO offer_submission_evidence
        (action_id, evidence_id, content_snapshot, content_sha256) VALUES (?, ?, ?, ?)`);
      for (const item of snapshot) protect.run(actionId, item.evidence_id, item.content, digest(String(item.content)));
      db.prepare("UPDATE offer_versions SET current = 0 WHERE tender_id = ? AND supplier_org = ?").run(caseId, member);
      db.prepare(`INSERT INTO offer_versions
        (tender_id, supplier_org, offer_version, content, amount_eur, status, current)
        VALUES (?, ?, ?, ?, ?, 'accepted', 1)
        ON CONFLICT(tender_id, supplier_org, offer_version) DO UPDATE SET content=excluded.content,
          amount_eur=excluded.amount_eur, status='accepted', current=1`)
        .run(caseId, member, offerVersion, payload, amount);
    }
    db.exec("COMMIT");
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
  return { status: accepted ? 201 : 200, body: attemptResponse(attempt) };
}
