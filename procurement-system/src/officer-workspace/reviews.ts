import { randomUUID, createHash } from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";
import type { DatabaseSync } from "node:sqlite";

type Row = Record<string, any>;
const caseId = "SYN-REVIEW-001";
const officer = "officer-case-001";
const criteriaVersion = "criteria-review-v1";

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

export function initReviews(db: DatabaseSync): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS review_procedures (
      tender_id TEXT PRIMARY KEY, deadline_at TEXT NOT NULL, criteria_version TEXT NOT NULL,
      criteria_text TEXT NOT NULL, criteria_published_at TEXT NOT NULL, opened_at TEXT, opened_by TEXT
    );
    CREATE TABLE IF NOT EXISTS offer_reviews (
      id INTEGER PRIMARY KEY, review_id TEXT UNIQUE NOT NULL, tender_id TEXT NOT NULL,
      supplier_org TEXT NOT NULL, offer_version TEXT NOT NULL, criteria_version TEXT NOT NULL,
      evidence_refs_json TEXT NOT NULL, assessment_type TEXT NOT NULL, status TEXT NOT NULL,
      reviewer_id TEXT NOT NULL, started_at TEXT NOT NULL, completed_at TEXT, rationale_ref TEXT,
      context_hash TEXT NOT NULL, prior_review_id TEXT, prior_review_status TEXT,
      started_by TEXT NOT NULL, completed_by TEXT
    );
  `);
  const columns = db.prepare("PRAGMA table_info(offer_reviews)").all() as Row[];
  if (!columns.some((column) => column.name === "rejected_result_status")) {
    db.exec("ALTER TABLE offer_reviews ADD COLUMN rejected_result_status TEXT");
  }
  db.prepare(`INSERT OR IGNORE INTO review_procedures VALUES
    (?, '2020-05-01T09:00:00.000Z', ?, 'Synthetic specification and price criteria',
     '2020-04-01T00:00:00.000Z', NULL, NULL)`).run(caseId, criteriaVersion);
  const fixtures = [
    ["org-amber-pine", "offer-A-v1", "SYNTH-CONFIDENTIAL-A-OLD", 0, "evidence-A-v1"],
    ["org-amber-pine", "offer-A-v2", "SYNTH-CONFIDENTIAL-A-CURRENT", 1, "evidence-A-v2"],
    ["org-silver-birch", "offer-B-v1", "SYNTH-CONFIDENTIAL-B-CURRENT", 1, "evidence-B-v1"],
  ] as const;
  for (const [supplier, version, content, current, evidence] of fixtures) {
    db.prepare(`INSERT OR IGNORE INTO offer_versions VALUES (?, ?, ?, ?, 50000, 'accepted', ?)`)
      .run(caseId, supplier, version, content, current);
    const actionId = `fixture-${version}`;
    db.prepare(`INSERT OR IGNORE INTO offer_submissions
      (action_id, tender_id, supplier_org, actor_id, offer_version, signed_version, amount_eur, payload,
      evidence_ids_json, request_hash, status, accepted, signature_mode, secondary_confirmation,
      confirmation_within_timeout, acknowledged, reason, created_at, action_kind)
      VALUES (?, ?, ?, 'synthetic-supplier', ?, ?, 50000, ?, ?, 'fixture', 'accepted', 1,
      'simulated', 'positive-simulated', 1, 1, '', '2020-04-30T00:00:00.000Z', 'submit')`)
      .run(actionId, caseId, supplier, version, version, content, JSON.stringify([evidence]));
    const snapshot = `Synthetic evidence for ${version}`;
    db.prepare("INSERT OR IGNORE INTO offer_submission_evidence VALUES (?, ?, ?, ?)")
      .run(actionId, evidence, snapshot, createHash("sha256").update(snapshot).digest("hex"));
  }
}

function currentOffer(db: DatabaseSync, supplier: string, version: string): Row | undefined {
  return db.prepare(`SELECT * FROM offer_versions WHERE tender_id = ? AND supplier_org = ?
    AND offer_version = ? AND current = 1 AND status = 'accepted'`).get(caseId, supplier, version) as Row | undefined;
}

function evidenceFor(db: DatabaseSync, supplier: string, version: string): Row[] | null {
  const submission = db.prepare(`SELECT action_id, evidence_ids_json, signed_version, payload, amount_eur FROM offer_submissions WHERE tender_id = ?
    AND supplier_org = ? AND offer_version = ? AND accepted = 1 AND action_kind = 'submit'
    ORDER BY created_at DESC, action_id DESC LIMIT 1`).get(caseId, supplier, version) as Row | undefined;
  const offer = currentOffer(db, supplier, version);
  if (!submission || !offer || submission.signed_version !== version ||
    submission.payload !== offer.content || submission.amount_eur !== offer.amount_eur) return null;
  const refs = JSON.parse(String(submission.evidence_ids_json)) as string[];
  const rows = db.prepare(`SELECT evidence_id, content_snapshot, content_sha256 FROM offer_submission_evidence
    WHERE action_id = ? ORDER BY evidence_id`).all(submission.action_id) as Row[];
  return refs.length > 0 && rows.length === refs.length &&
    rows.every((r, i) => r.evidence_id === refs[i] &&
      r.content_sha256 === createHash("sha256").update(String(r.content_snapshot)).digest("hex")) ? rows : null;
}

function contextHash(offer: Row, procedure: Row, evidence: Row[]): string {
  return createHash("sha256").update(JSON.stringify({
    content: offer.content, amount: offer.amount_eur, criteria_version: procedure.criteria_version,
    criteria: procedure.criteria_text, evidence,
  })).digest("hex");
}

function publicReview(row: Row, selectedId?: string): Row {
  return {
    review_id: row.review_id, supplier_organisation: row.supplier_org, offer_version: row.offer_version,
    criteria_version: row.criteria_version, evidence_refs: JSON.parse(row.evidence_refs_json),
    assessment_type: row.assessment_type, status: row.status, reviewer_id: row.reviewer_id,
    reviewer_authority: row.assessment_type === "manual" ? "authorised-procurement-officer" : "synthetic-review",
    started_at: row.started_at, completed_at: row.completed_at, rationale_ref: row.rationale_ref,
    started_by: row.started_by, completed_by: row.completed_by,
    prior_review_id: row.prior_review_id, prior_automated_review_status: row.prior_review_status,
    rejected_result_status: row.rejected_result_status,
    assessment_outcome: row.status === "manual-assessment-completed" ? row.status : null,
    is_current: row.review_id === selectedId,
  };
}

export function reviewState(db: DatabaseSync): Row {
  const procedure = db.prepare("SELECT * FROM review_procedures WHERE tender_id = ?").get(caseId) as Row;
  const offers = db.prepare(`SELECT * FROM offer_versions
    WHERE tender_id = ? AND status = 'accepted' AND current = 1 ORDER BY supplier_org`).all(caseId) as Row[];
  const rows = db.prepare("SELECT * FROM offer_reviews WHERE tender_id = ? ORDER BY id").all(caseId) as Row[];
  const selected = new Set<string>();
  const suppliers = offers.map((offer) => {
    const matching = rows.filter((r) => r.supplier_org === offer.supplier_org &&
      r.offer_version === offer.offer_version && r.criteria_version === procedure.criteria_version &&
      !["pending", "rejected-stale"].includes(r.status));
    const latest = matching.at(-1);
    const evidence = evidenceFor(db, offer.supplier_org, offer.offer_version);
    const valid = !!latest && !!evidence && contextHash(offer, procedure, evidence) === latest.context_hash;
    const chosen = valid && ["completed", "manual-assessment-completed"].includes(latest.status) ? latest : undefined;
    if (chosen) selected.add(chosen.review_id);
    return {
      supplier_organisation: offer.supplier_org, offer_version: offer.offer_version,
      review_status: latest ? (valid ? latest.status : "stale") : "not-reviewed",
      officer_alerted: !!latest && (!valid || ["failed", "uncertain"].includes(latest.status)),
      automatic_exclusion: false, eligibility_decider: "authorised-procurement-officer",
      selected_review: chosen ? publicReview(chosen, chosen.review_id) : null,
      advisory_review: valid && latest ? publicReview(latest) : null,
    };
  });
  return { case_id: caseId, opening_authorized: !!procedure.opened_at, opened_at: procedure.opened_at,
    opened_by: procedure.opened_by, criteria_version: procedure.criteria_version,
    criteria_published_at: procedure.criteria_published_at, published_criteria: procedure.criteria_text, suppliers,
    reviews: rows.map((r) => publicReview(r, selected.has(r.review_id) ? r.review_id : undefined)) };
}

export async function handleReviews(
  db: DatabaseSync, req: IncomingMessage, res: ServerResponse, url: URL, user: string,
): Promise<boolean> {
  const prefix = `/officer/cases/${caseId}/reviews`;
  const audit = url.pathname === `/audit/reviews/${caseId}`;
  if (!audit && url.pathname !== prefix && !url.pathname.startsWith(`${prefix}/`)) return false;
  if ((audit && user !== "auditor-limit-001") || (!audit && user !== officer)) {
    json(res, 403, { status: "denied" }); return true;
  }
  const procedure = db.prepare("SELECT * FROM review_procedures WHERE tender_id = ?").get(caseId) as Row;
  if (req.method === "POST" && url.pathname === `${prefix}/open`) {
    const now = new Date().toISOString();
    if (procedure.opened_at || now < procedure.deadline_at || now < procedure.criteria_published_at) {
      json(res, 409, { status: "opening-not-permitted" }); return true;
    }
    db.prepare("UPDATE review_procedures SET opened_at = ?, opened_by = ? WHERE tender_id = ?")
      .run(now, user, caseId);
    json(res, 201, { status: "opened", opened_at: now }); return true;
  }
  if (!procedure.opened_at) { json(res, 409, { status: "sealed" }); return true; }
  if (req.method === "GET" && (audit || url.pathname === prefix)) {
    json(res, 200, reviewState(db)); return true;
  }
  if (req.method !== "POST" || audit) { json(res, 405, { status: "method-not-allowed" }); return true; }
  const values = await form(req);
  const now = new Date().toISOString();
  if (url.pathname === `${prefix}/start` || url.pathname === `${prefix}/manual`) {
    const supplier = values.get("supplier_organisation") ?? "";
    const version = values.get("offer_version") ?? "";
    const offer = currentOffer(db, supplier, version);
    const evidence = offer && evidenceFor(db, supplier, version);
    if (!offer || !evidence) { json(res, 409, { status: "current-offer-or-evidence-unavailable" }); return true; }
    const previous = db.prepare(`SELECT * FROM offer_reviews WHERE tender_id = ? AND supplier_org = ?
      AND offer_version = ? AND criteria_version = ? ORDER BY id DESC`).all(caseId, supplier, version, procedure.criteria_version) as Row[];
    if (previous.some((r) => r.assessment_type === "manual")) {
      json(res, 409, { status: "manual-assessment-final" }); return true;
    }
    const manual = url.pathname.endsWith("/manual");
    const refs = evidence.map((r) => String(r.evidence_id));
    const rationale = values.get("rationale_ref")?.trim() ?? "";
    const suppliedRefs = [...new Set((values.get("evidence_refs") ?? "").split(",").map((r) => r.trim()).filter(Boolean))].sort();
    const latest = previous.find((r) => !["pending", "rejected-stale"].includes(r.status));
    if (manual && (!latest || !["failed", "uncertain"].includes(latest.status) ||
      !rationale || JSON.stringify(suppliedRefs) !== JSON.stringify(refs))) {
      json(res, 409, { status: "manual-assessment-not-permitted" }); return true;
    }
    const id = randomUUID();
    db.prepare(`INSERT INTO offer_reviews (review_id, tender_id, supplier_org, offer_version, criteria_version,
      evidence_refs_json, assessment_type, status, reviewer_id, started_at, completed_at, rationale_ref, context_hash,
      prior_review_id, prior_review_status, started_by, completed_by)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(id, caseId, supplier, version, procedure.criteria_version,
      JSON.stringify(refs), manual ? "manual" : "automated", manual ? "manual-assessment-completed" : "pending",
      manual ? user : "synthetic-review-agent", now, manual ? now : null, manual ? rationale : null,
      contextHash(offer, procedure, evidence), manual ? latest?.review_id ?? null : null, manual ? latest?.status ?? null : null,
      user, manual ? user : null);
    json(res, 201, manual ? { review_id: id, status: "manual-assessment-completed" } : {
      review_id: id, supplier_organisation: supplier, offer_version: version,
      offer_content: offer.content, criteria_version: procedure.criteria_version, criteria: procedure.criteria_text,
      evidence_refs: refs, evidence: evidence.map((r) => ({ evidence_id: r.evidence_id, content: r.content_snapshot })),
    });
    return true;
  }
  const completion = new RegExp(`^${prefix}/([0-9a-f-]+)/complete$`).exec(url.pathname);
  if (completion) {
    const review = db.prepare("SELECT * FROM offer_reviews WHERE review_id = ? AND tender_id = ?")
      .get(completion[1], caseId) as Row | undefined;
    const status = values.get("status");
    if (!review || review.status !== "pending" || !["completed", "failed", "uncertain"].includes(status ?? "")) {
      json(res, 409, { status: "invalid-review-completion" }); return true;
    }
    const later = db.prepare(`SELECT 1 FROM offer_reviews WHERE tender_id = ? AND supplier_org = ?
      AND offer_version = ? AND criteria_version = ? AND id > ? AND status NOT IN ('pending', 'rejected-stale') LIMIT 1`)
      .get(caseId, review.supplier_org, review.offer_version, review.criteria_version, review.id);
    const manual = db.prepare(`SELECT 1 FROM offer_reviews WHERE tender_id = ? AND supplier_org = ?
      AND offer_version = ? AND criteria_version = ? AND assessment_type = 'manual' LIMIT 1`)
      .get(caseId, review.supplier_org, review.offer_version, review.criteria_version);
    const officerAssessment = db.prepare(`SELECT 1 FROM award_assessments
      WHERE supplier_org = ? AND offer_version = ? AND review_cutoff >= ? LIMIT 1`)
      .get(review.supplier_org, review.offer_version, review.id);
    const offer = currentOffer(db, review.supplier_org, review.offer_version);
    const evidence = evidenceFor(db, review.supplier_org, review.offer_version);
    const stale = !offer || !evidence || review.criteria_version !== procedure.criteria_version ||
      !!later || !!manual || !!officerAssessment || contextHash(offer, procedure, evidence) !== review.context_hash;
    db.prepare("UPDATE offer_reviews SET status = ?, completed_at = ?, completed_by = ?, rejected_result_status = ? WHERE review_id = ?")
      .run(stale ? "rejected-stale" : status, now, user, stale ? status : null, review.review_id);
    json(res, stale ? 409 : 201, { review_id: review.review_id, status: stale ? "rejected-stale" : status });
    return true;
  }
  json(res, 404, { status: "not-found" }); return true;
}
