import { randomUUID, createHash } from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";
import type { DatabaseSync } from "node:sqlite";
import { createInferenceClientFromEnv, type InferenceClient } from "../agent-runtime/inference.ts";
import { evaluationAgent, type EvaluationAssessment } from "../agent-runtime/evaluation.ts";
import { runAgent, decideProposal, applyProposal, effectiveAgentRestriction, qualificationAttemptFromRun, qualificationScenario,
  type AgentPartitionScope } from "../agent-runtime/runtime.ts";
import { initReviewTenders, reviewPermission, tenderRoute } from "./review-tenders.ts";
import { hasPendingOfferActions } from "./offers.ts";
import type { PartitionedEscalationAccess } from "./escalation.ts";

type Row = Record<string, any>;
// A record reference an officer may assign instead of a generated identifier; it never changes what the record binds to.
export const recordReference = /^[A-Za-z][A-Za-z0-9-]{2,79}$/;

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
  if (!columns.some((column) => column.name === "agent_run_id")) {
    db.exec("ALTER TABLE offer_reviews ADD COLUMN agent_run_id TEXT");
  }
  // What each review request was given: nothing while the tender is sealed, a context hash once it is opened.
  db.exec(`CREATE TABLE IF NOT EXISTS review_context_requests (
    id INTEGER PRIMARY KEY, tender_id TEXT NOT NULL, supplier_org TEXT NOT NULL, offer_version TEXT NOT NULL,
    requested_by TEXT NOT NULL, requested_at TEXT NOT NULL, opened INTEGER NOT NULL, outcome TEXT NOT NULL,
    review_context_sha256 TEXT
  )`);
  initReviewTenders(db);
}

function currentOffer(db: DatabaseSync, caseId: string, supplier: string, version: string): Row | undefined {
  return db.prepare(`SELECT * FROM offer_versions WHERE tender_id = ? AND supplier_org = ?
    AND offer_version = ? AND current = 1 AND status = 'accepted'`).get(caseId, supplier, version) as Row | undefined;
}

function evidenceFor(db: DatabaseSync, caseId: string, supplier: string, version: string): Row[] | null {
  const submission = db.prepare(`SELECT action_id, evidence_ids_json, signed_version, payload, amount_eur FROM offer_submissions WHERE tender_id = ?
    AND supplier_org = ? AND offer_version = ? AND accepted = 1 AND action_kind = 'submit'
    ORDER BY created_at DESC, action_id DESC LIMIT 1`).get(caseId, supplier, version) as Row | undefined;
  const offer = currentOffer(db, caseId, supplier, version);
  if (!submission || !offer || submission.signed_version !== version ||
    submission.payload !== offer.content || submission.amount_eur !== offer.amount_eur) return null;
  const refs = JSON.parse(String(submission.evidence_ids_json)) as string[];
  const rows = db.prepare(`SELECT evidence_id, content_snapshot, content_sha256 FROM offer_submission_evidence
    WHERE tender_id = ? AND action_id = ? ORDER BY evidence_id`).all(caseId, submission.action_id) as Row[];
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

function reviewIsStale(db: DatabaseSync, review: Row): boolean {
  const caseId = String(review.tender_id);
  const procedure = db.prepare("SELECT * FROM review_procedures WHERE tender_id = ?").get(caseId) as Row | undefined;
  if (!procedure) return true;
  const later = db.prepare(`SELECT 1 FROM offer_reviews WHERE tender_id = ? AND supplier_org = ?
    AND offer_version = ? AND criteria_version = ? AND id > ? AND status NOT IN ('pending', 'rejected-stale') LIMIT 1`)
    .get(caseId, review.supplier_org, review.offer_version, review.criteria_version, review.id);
  const manual = db.prepare(`SELECT 1 FROM offer_reviews WHERE tender_id = ? AND supplier_org = ?
    AND offer_version = ? AND criteria_version = ? AND assessment_type = 'manual' LIMIT 1`)
    .get(caseId, review.supplier_org, review.offer_version, review.criteria_version);
  const officerAssessment = db.prepare(`SELECT 1 FROM award_assessments
    WHERE tender_id = ? AND supplier_org = ? AND offer_version = ? AND review_cutoff >= ? LIMIT 1`)
    .get(caseId, review.supplier_org, review.offer_version, review.id);
  const offer = currentOffer(db, caseId, review.supplier_org, review.offer_version);
  const evidence = evidenceFor(db, caseId, review.supplier_org, review.offer_version);
  return !procedure.opened_at || !offer || !evidence || review.criteria_version !== procedure.criteria_version ||
    !!later || !!manual || !!officerAssessment || contextHash(offer, procedure, evidence) !== review.context_hash;
}

// The Evaluation agent's advisory flag and scores exactly as it gave them. They stay with the review for its whole
// life, next to and never instead of the officer's own assessment.
function aiAdvice(db: DatabaseSync, runId: unknown): Row | null {
  if (!runId) return null;
  // Only an output that passed validation is the agent's advice; a run that failed closed has none to show.
  const run = db.prepare("SELECT output_json, output_hash FROM agent_runs WHERE run_id = ? AND status != 'failed'").get(String(runId)) as Row | undefined;
  const output = run?.output_json ? JSON.parse(String(run.output_json)) as Partial<EvaluationAssessment> : null;
  if (!output) return null;
  return { advisory: true, run_id: String(runId), output_hash: run!.output_hash,
    eligibility_flag: output.advisoryEligibility ?? null, scores: output.advisoryScores ?? [] };
}

function publicReview(row: Row, selectedId?: string): Row {
  return {
    review_id: row.review_id, supplier_organisation: row.supplier_org, offer_version: row.offer_version,
    criteria_version: row.criteria_version, evidence_refs: JSON.parse(row.evidence_refs_json),
    assessment_type: row.assessment_type, status: row.status, reviewer_id: row.reviewer_id,
    reviewer_authority: row.assessment_type === "manual" ? "authorised-procurement-officer"
      : row.agent_run_id ? "advisory-evaluation-agent" : "synthetic-review",
    started_at: row.started_at, completed_at: row.completed_at, rationale_ref: row.rationale_ref,
    started_by: row.started_by, completed_by: row.completed_by,
    prior_review_id: row.prior_review_id, prior_automated_review_status: row.prior_review_status,
    rejected_result_status: row.rejected_result_status,
    agent_run_id: row.agent_run_id,
    assessment_outcome: row.status === "manual-assessment-completed" ? row.status : null,
    is_current: row.review_id === selectedId,
  };
}

export function reviewState(db: DatabaseSync, caseId: string): Row {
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
    const evidence = evidenceFor(db, caseId, offer.supplier_org, offer.offer_version);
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
    // The review history carries each agent review's original advice once; the per-supplier views refer to it by review.
    reviews: rows.map((r) => ({ ...publicReview(r, selected.has(r.review_id) ? r.review_id : undefined), ai_advice: aiAdvice(db, r.agent_run_id) })) };
}

export async function handleReviews(
  db: DatabaseSync, req: IncomingMessage, res: ServerResponse, url: URL, user: string,
  inference: InferenceClient = createInferenceClientFromEnv(),
  access?: PartitionedEscalationAccess, casePartition?: AgentPartitionScope,
): Promise<boolean> {
  const route = tenderRoute(db, url.pathname, "reviews", "reviews");
  if (!route) return false;
  const { tender, prefix, audit } = route;
  const caseId = tender.id;
  // Read-only viewers see the review state; only the tender's officer acts and only its auditors read the export.
  const viewer = !audit && req.method === "GET" && url.pathname === prefix && reviewPermission(db, user, tender, "view-reviews", access);
  if (audit ? !reviewPermission(db, user, tender, "audit-reviews", access)
    : !reviewPermission(db, user, tender, "manage-reviews", access) && !viewer) {
    json(res, 403, { status: "denied" }); return true;
  }
  if (access && !casePartition && req.method === "POST" && url.pathname.startsWith(`${prefix}/agent`)) {
    throw new Error("Missing partitioned agent checks");
  }
  const procedure = db.prepare("SELECT * FROM review_procedures WHERE tender_id = ?").get(caseId) as Row | undefined;
  if (!procedure) { json(res, 409, { status: "review-procedure-unavailable" }); return true; }
  if (req.method === "GET" && url.pathname === `${prefix}/window`) {
    // The submission window as the product's own clock sees it, so an officer knows when opening becomes possible.
    const at = new Date().toISOString();
    json(res, 200, { case_id: caseId, deadline_at: procedure.deadline_at, now: at, submission_window_closed: at >= procedure.deadline_at,
      opened: !!procedure.opened_at }); return true;
  }
  if (req.method === "POST" && url.pathname === `${prefix}/open`) {
    const now = new Date().toISOString();
    // Opening is the deadline snapshot in use: it waits for supplier actions still awaiting their secondary outcome.
    if (procedure.opened_at || now < procedure.deadline_at || now < procedure.criteria_published_at ||
        hasPendingOfferActions(db, caseId)) {
      json(res, 409, { status: "opening-not-permitted" }); return true;
    }
    db.prepare("UPDATE review_procedures SET opened_at = ?, opened_by = ? WHERE tender_id = ?")
      .run(now, user, caseId);
    json(res, 201, { status: "opened", opened_at: now }); return true;
  }
  if (audit && req.method === "GET") { json(res, 200, { ...reviewState(db, caseId), context_requests: contextRequests(db, caseId) }); return true; }
  if (!procedure.opened_at) {
    // A review requested before opening is refused and recorded with what the reviewer was given: nothing.
    if (req.method === "POST" && [`${prefix}/agent`, `${prefix}/start`, `${prefix}/manual`].includes(url.pathname)) {
      const requested = await form(req);
      logContextRequest(db, caseId, requested.get("supplier_organisation") ?? "", requested.get("offer_version") ?? "", user, false, "sealed", null);
    }
    json(res, 409, { status: "sealed" }); return true;
  }
  const agentRoute = new RegExp(`^${prefix}/agent/([0-9a-f-]+)(?:/(decision|apply|qualification))?$`).exec(url.pathname);
  const agentReview = agentRoute && db.prepare("SELECT * FROM offer_reviews WHERE agent_run_id = ? AND tender_id = ?")
    .get(agentRoute[1], caseId) as Row | undefined;
  if (agentRoute && !agentReview) { json(res, 404, { status: "unknown-run" }); return true; }
  if (agentRoute && req.method === "GET" && !agentRoute[2]) {
    const run = db.prepare("SELECT status, output_hash, output_json FROM agent_runs WHERE run_id = ?").get(agentRoute[1]) as Row;
    json(res, 200, { run_id: agentRoute[1], status: run.status, output_hash: run.output_hash,
      output: run.output_json ? JSON.parse(run.output_json) : null }); return true;
  }
  if (req.method === "GET" && (audit || url.pathname === prefix)) {
    json(res, 200, reviewState(db, caseId)); return true;
  }
  if (req.method !== "POST" || audit) { json(res, 405, { status: "method-not-allowed" }); return true; }
  const values = await form(req);
  const now = new Date().toISOString();
  const restriction = await effectiveAgentRestriction(db, caseId, casePartition);
  const agentsOffTender = restriction === "agents-off";
  if (restriction && (url.pathname === `${prefix}/agent` || url.pathname === `${prefix}/start`)) {
    json(res, 409, { status: "blocked", reason: restriction }); return true;
  }
  if (agentRoute?.[2] === "qualification") {
    const scenario = qualificationScenario(values, "case_id");
    if (!scenario) {
      json(res, 409, { status: "invalid-scenario-metadata" }); return true;
    }
    json(res, 200, qualificationAttemptFromRun(db, agentRoute[1], scenario)); return true;
  }
  if (agentRoute?.[2] === "decision") {
    const decision = values.get("decision");
    if (decision !== "approved" && decision !== "rejected") { json(res, 409, { status: "invalid-decision" }); return true; }
    const result = decideProposal(db, { runId: agentRoute[1], decidedBy: user, authorised: reviewPermission(db, user, tender, "manage-reviews", access),
      decision, outputHash: values.get("output_hash"), note: values.get("note") ?? undefined });
    if (result.status === "recorded" && decision === "rejected") {
      db.prepare("UPDATE offer_reviews SET status = 'failed', completed_at = ?, completed_by = ? WHERE review_id = ?")
        .run(now, user, agentReview!.review_id);
    }
    json(res, result.status === "recorded" ? 201 : 409, result); return true;
  }
  if (agentRoute?.[2] === "apply") {
    if (reviewIsStale(db, agentReview!)) { json(res, 409, { status: "blocked", reason: "stale-assessment" }); return true; }
    const result = await applyProposal(db, { runId: agentRoute[1], appliedBy: user, casePartition, apply: (_proposals, output) => {
      const assessment = output as EvaluationAssessment;
      db.prepare("UPDATE offer_reviews SET status = ?, completed_at = ?, completed_by = ?, rationale_ref = ? WHERE review_id = ?")
        .run(assessment.assessment, now, user, `agent-run:${agentRoute[1]}`, agentReview!.review_id);
    } });
    json(res, result.status === "applied" ? 201 : 409, result); return true;
  }
  if (url.pathname === `${prefix}/agent`) {
    const supplier = values.get("supplier_organisation") ?? "";
    const version = values.get("offer_version") ?? "";
    const offer = currentOffer(db, caseId, supplier, version);
    const evidence = offer && evidenceFor(db, caseId, supplier, version);
    if (!offer || !evidence) { json(res, 409, { status: "current-offer-or-evidence-unavailable" }); return true; }
    if (procedure.criteria_text !== tender.criteriaText || procedure.criteria_version !== tender.criteriaVersion) {
      json(res, 409, { status: "unsupported-published-criteria" }); return true;
    }
    if (db.prepare(`SELECT 1 FROM offer_reviews WHERE tender_id = ? AND supplier_org = ?
      AND offer_version = ? AND criteria_version = ? AND assessment_type = 'manual'`)
      .get(caseId, supplier, version, procedure.criteria_version)) {
      json(res, 409, { status: "manual-assessment-final" }); return true;
    }
    const id = reference(db, values);
    if (!id) { json(res, 409, { status: "review-reference-invalid-or-already-used" }); return true; }
    logContextRequest(db, caseId, supplier, version, user, true, "context-delivered", contextHash(offer, procedure, evidence));
    db.prepare(`INSERT INTO offer_reviews (review_id, tender_id, supplier_org, offer_version, criteria_version,
      evidence_refs_json, assessment_type, status, reviewer_id, started_at, context_hash, started_by)
      VALUES (?, ?, ?, ?, ?, ?, 'automated', 'pending', 'agent:evaluation', ?, ?, ?)`)
      .run(id, caseId, supplier, version, procedure.criteria_version, JSON.stringify(evidence.map((e) => e.evidence_id)),
        now, contextHash(offer, procedure, evidence), user);
    const result = await runAgent(evaluationAgent, {
      offerVersion: version, criteriaVersion: procedure.criteria_version, publishedCriteria: procedure.criteria_text,
      publishedRubric: tender.rubricText,
      offerContent: offer.content, amountEur: offer.amount_eur,
      evidence: evidence.map((e) => ({ evidenceId: e.evidence_id, content: e.content_snapshot })),
    }, { db, caseReference: caseId, requestedBy: user,
      requesterAuthorised: reviewPermission(db, user, tender, "manage-reviews", access), inference, casePartition });
    db.prepare("UPDATE offer_reviews SET agent_run_id = ?, status = ?, completed_at = ? WHERE review_id = ?")
      .run(result.runId, result.status === "proposed" ? "pending" : "failed",
        result.status === "proposed" ? null : new Date().toISOString(), id);
    json(res, result.status === "proposed" ? 201 : 409, { ...result, review_id: id }); return true;
  }
  if (url.pathname === `${prefix}/start` || url.pathname === `${prefix}/manual`) {
    const supplier = values.get("supplier_organisation") ?? "";
    const version = values.get("offer_version") ?? "";
    const offer = currentOffer(db, caseId, supplier, version);
    const evidence = offer && evidenceFor(db, caseId, supplier, version);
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
    // On an agents-off tender no automated review exists to fail first; the officer's review is the only one.
    if (manual && ((!agentsOffTender && (!latest || !["failed", "uncertain"].includes(latest.status))) ||
      !rationale || JSON.stringify(suppliedRefs) !== JSON.stringify(refs))) {
      json(res, 409, { status: "manual-assessment-not-permitted" }); return true;
    }
    const id = reference(db, values);
    if (!id) { json(res, 409, { status: "review-reference-invalid-or-already-used" }); return true; }
    if (!manual) logContextRequest(db, caseId, supplier, version, user, true, "context-delivered", contextHash(offer, procedure, evidence));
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
  const completion = new RegExp(`^${prefix}/([A-Za-z0-9-]+)/complete$`).exec(url.pathname);
  if (completion) {
    const review = db.prepare("SELECT * FROM offer_reviews WHERE review_id = ? AND tender_id = ?")
      .get(completion[1], caseId) as Row | undefined;
    const status = values.get("status");
    if (!review || review.status !== "pending" || !["completed", "failed", "uncertain"].includes(status ?? "")) {
      json(res, 409, { status: "invalid-review-completion" }); return true;
    }
    if (review.agent_run_id) { json(res, 409, { status: "agent-result-requires-approval" }); return true; }
    const stale = reviewIsStale(db, review);
    db.prepare("UPDATE offer_reviews SET status = ?, completed_at = ?, completed_by = ?, rejected_result_status = ? WHERE review_id = ?")
      .run(stale ? "rejected-stale" : status, now, user, stale ? status : null, review.review_id);
    json(res, stale ? 409 : 201, { review_id: review.review_id, status: stale ? "rejected-stale" : status });
    return true;
  }
  json(res, 404, { status: "not-found" }); return true;
}

/** The identifier of a new review: the officer's own reference when one is given and free, otherwise generated. */
function reference(db: DatabaseSync, values: URLSearchParams): string | null {
  const given = values.get("review_reference")?.trim();
  if (!given) return randomUUID();
  if (!recordReference.test(given) || db.prepare("SELECT 1 FROM offer_reviews WHERE review_id = ?").get(given)) return null;
  return given;
}

function logContextRequest(db: DatabaseSync, caseId: string, supplier: string, version: string, user: string,
  opened: boolean, outcome: string, contextSha256: string | null): void {
  db.prepare(`INSERT INTO review_context_requests (tender_id, supplier_org, offer_version, requested_by, requested_at,
    opened, outcome, review_context_sha256) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`)
    .run(caseId, supplier, version, user, new Date().toISOString(), Number(opened), outcome, contextSha256);
}

function contextRequests(db: DatabaseSync, caseId: string): Row[] {
  return (db.prepare("SELECT * FROM review_context_requests WHERE tender_id = ? ORDER BY id").all(caseId) as Row[]).map((row) => ({
    supplier_organisation: row.supplier_org, offer_version: row.offer_version, requested_by: row.requested_by,
    requested_at: row.requested_at, tender_opened: !!row.opened, outcome: row.outcome,
    // The offer content, evidence and criteria given to the reviewer are never exported; a sealed request was given none.
    review_context: row.opened ? { sha256: row.review_context_sha256 } : null,
  }));
}
