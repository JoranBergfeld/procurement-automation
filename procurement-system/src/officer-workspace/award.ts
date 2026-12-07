import { BASE_STYLE } from "./style.ts";
import { createHash, randomUUID } from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";
import type { DatabaseSync } from "node:sqlite";
import { recordReference, reviewState } from "./reviews.ts";
import { escalationAuditEvidence, raisePolicyEscalation, type PartitionedEscalationAccess } from "./escalation.ts";
import { hasReviewProcedure, reviewPermission, reviewTenderGroup, tenderRoute, type ReviewTender } from "./review-tenders.ts";
import { createInferenceClientFromEnv, type InferenceClient } from "../agent-runtime/inference.ts";
import { evaluationComparisonAgent, type ComparisonInput, type ComparisonRationale } from "../agent-runtime/evaluation.ts";
import { runAgent, decideProposal, applyProposal, qualificationAttemptFromRun, qualificationScenario, type AgentPartitionScope } from "../agent-runtime/runtime.ts";
import { effortPrompt, effortSubmissionScript, observedEffortTracking } from "./effort.ts";
import { caseClosure, closeCase, initCaseClosure } from "./case-closure.ts";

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
function hash(value: unknown): string {
  return createHash("sha256").update(JSON.stringify(value)).digest("hex");
}
function escape(value: unknown): string {
  return String(value ?? "").replace(/[&<>"']/g, (c) => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
  })[c]!);
}

function evaluationPanels(db: DatabaseSync, caseId: string, prefix: string): string {
  const runs = db.prepare(`SELECT r.*, v.review_id FROM agent_runs r LEFT JOIN offer_reviews v ON v.agent_run_id = r.run_id
    WHERE r.case_reference = ? AND r.agent_id = 'evaluation' ORDER BY r.started_at`).all(caseId) as Row[];
  return runs.map((run) => {
    const route = run.review_id ? `/officer/cases/${caseId}/reviews/agent/${run.run_id}` : `${prefix}/agent/${run.run_id}`;
    const decisions = run.status === "proposed" ? ["approved", "rejected"].map((decision) =>
      `<form method="post" action="${escape(route)}/decision">
      <input type="hidden" name="output_hash" value="${escape(run.output_hash)}">
      <input type="hidden" name="decision" value="${decision}">
      <label>Human decision rationale <textarea name="note"></textarea></label><button>${decision === "approved" ? "Approve" : "Reject"} this exact AI output</button></form>`).join("") : "";
    return `<article><h2>Advisory AI output ${escape(run.run_id)}</h2>
      <p>Not an eligibility or award decision. Human approval is required. Status: ${escape(run.status)}</p>
      <pre>${escape(run.output_json ? JSON.stringify(JSON.parse(run.output_json), null, 2) : run.problems_json)}</pre>
      ${decisions}${run.status === "approved" ? `<form method="post" action="${escape(route)}/apply"><button>Apply approved advice</button></form>` : ""}</article>`;
  }).join("");
}

function portal(db: DatabaseSync, tender: ReviewTender, review: Row, realUser: boolean): string {
  const caseId = tender.id;
  const prefix = `/officer/cases/${caseId}/award`;
  const button = (path: string, label: string) => `<form method="post" action="${path}"><button>${label}</button></form>`;
  const header = `<h1>Synthetic award workspace</h1><p>Simulated signatures are legally invalid; no legal or cryptographic effect.</p>
    <p>After each action, use the browser Back button and refresh this page.</p>`;
  if (!review.opening_authorized) return `${header}<p>Offers are sealed.</p>${button(`/officer/cases/${caseId}/reviews/open`, "Open offers")}`;
  const inputs = selectedInputs(db, caseId);
  const offers = inputs.offers.map((o: Row) => {
    const r = o.review;
    const pending = review.reviews.filter((item: Row) => item.supplier_organisation === o.supplier_organisation &&
      item.offer_version === o.offer_version && item.status === "pending");
    return `<article><h2>${escape(o.supplier_organisation)} — ${escape(o.offer_version)}</h2>
      <p>Offer: ${escape(o.offer_content)}; amount: ${escape(o.amount_eur)}</p>
      <p>Review: ${escape(o.review_status)} ${escape(r?.review_id)}; human assessment: ${escape(o.eligibility)} ${escape(o.score)}</p>
      <pre>${escape(JSON.stringify(o.evidence, null, 2))}</pre>
      <form method="post" action="/officer/cases/${caseId}/reviews/agent">
      <input type="hidden" name="supplier_organisation" value="${escape(o.supplier_organisation)}">
      <input type="hidden" name="offer_version" value="${escape(o.offer_version)}"><button>Start Foundry evaluation</button></form>
      <form method="post" action="/officer/cases/${caseId}/reviews/start">
      <input type="hidden" name="supplier_organisation" value="${escape(o.supplier_organisation)}">
      <input type="hidden" name="offer_version" value="${escape(o.offer_version)}"><button>Scripted review (no inference)</button></form>
      ${pending.filter((item: Row) => !item.agent_run_id).map((item: Row) => `<form method="post" action="/officer/cases/${caseId}/reviews/${escape(item.review_id)}/complete">
        <label>Simulated review result <select name="status"><option>completed</option><option>uncertain</option><option>failed</option></select></label>
        <button>Record review result ${escape(item.review_id)}</button></form>`).join("")}
      ${r && ["failed", "uncertain"].includes(r.status) ? `<form method="post" action="/officer/cases/${caseId}/reviews/manual">
        <input type="hidden" name="supplier_organisation" value="${escape(o.supplier_organisation)}">
        <input type="hidden" name="offer_version" value="${escape(o.offer_version)}">
        <input type="hidden" name="evidence_refs" value="${escape(r.evidence_refs.join(","))}">
        <label>Manual review rationale <textarea name="rationale_ref" required></textarea></label><button>Complete manual review</button></form>` : ""}
      <form method="post" action="${prefix}/assessment">
      <input type="hidden" name="supplier_organisation" value="${escape(o.supplier_organisation)}">
      <input type="hidden" name="offer_version" value="${escape(o.offer_version)}">
      <input type="hidden" name="review_id" value="${escape(r?.review_id)}">
      <input type="hidden" name="evidence_refs" value="${escape((r?.evidence_refs ?? []).join(","))}">
      <label>Eligibility <select name="eligibility"><option>unresolved</option><option>eligible</option><option>ineligible</option></select></label>
      <label>Score 0–5, eligible only <input name="score"></label>
      <label>Evidence-based rationale <textarea name="rationale" required></textarea></label>
      <button>Record officer assessment or correction</button></form></article>`;
  }).join("");
  const latest = db.prepare("SELECT * FROM award_comparisons WHERE tender_id = ? ORDER BY id DESC LIMIT 1").get(caseId) as Row | undefined;
  const comparison = latest && currentComparison(db, caseId, latest.comparison_id) ?
    `<h2>Current comparison ${escape(latest.comparison_id)}</h2><pre>${escape(JSON.stringify(JSON.parse(latest.snapshot), null, 2))}</pre>
    <form method="post" action="${prefix}/agent"><input type="hidden" name="comparison_id" value="${escape(latest.comparison_id)}"><button>Request Foundry comparison rationale</button></form>
    <form method="post" action="${prefix}/inspect"><input type="hidden" name="comparison_id" value="${escape(latest.comparison_id)}"><button>Record inspection</button></form>
    <form method="post" action="${prefix}/decision"><input type="hidden" name="comparison_id" value="${escape(latest.comparison_id)}">
    <label>Selected supplier <select name="supplier_organisation">${JSON.parse(latest.snapshot).offers.filter((o: Row) => o.eligibility === "eligible")
      .map((o: Row) => `<option>${escape(o.supplier_organisation)}</option>`).join("")}</select></label>
    <label>Decision rationale <textarea name="reason" required></textarea></label>
    <label>Prior signed award ID for formal correction <input name="prior_award_id"></label>
    <label>Formal correction rationale <textarea name="correction_reason"></textarea></label><button>Record officer decision</button></form>` :
    "<p>No current comparison. Generate one after completing assessments.</p>";
  const awards = (db.prepare("SELECT * FROM award_decisions WHERE tender_id = ? ORDER BY id").all(caseId) as Row[]).map((a) =>
    `<p>Award ${escape(a.award_id)} — ${escape(a.supplier_org)} — ${escape(a.reason)}</p>
    <form method="post" action="${prefix}/sign"><input type="hidden" name="award_id" value="${escape(a.award_id)}"><button>Simulate-sign this exact version</button></form>`).join("");
  const closed = caseClosure(db, caseId);
  const latestAward = db.prepare("SELECT award_id FROM award_decisions WHERE tender_id = ? ORDER BY id DESC LIMIT 1").get(caseId) as Row | undefined;
  const closure = closed ? `<h2>Case closed</h2><p>Administratively closed by ${escape(closed.closed_by)} at ${escape(closed.closed_at)}
    on award ${escape(closed.award_id)}: ${escape(closed.reason)}</p><p>${escape(closed.label)}.</p>`
    : latestAward ? `<h2>Close case</h2><p>Record that this case is closed on the latest award decision. This is an administrative
    workspace record only: it does not sign, publish or legally conclude the award, which happens outside this workspace.</p>
    <form method="post" action="${prefix}/close"><input type="hidden" name="award_id" value="${escape(latestAward.award_id)}">
    <label>Closure note <textarea name="reason" required></textarea></label><button>Close case on award ${escape(latestAward.award_id)}</button></form>` : "";
  const complete = db.prepare("SELECT 1 FROM effort_completeness WHERE case_reference = ? AND subject = 'buyer'").get(caseId);
  // A signed-in person is asked for effort only at the recorded case close; a simulated signature is never a close for
  // them. The synthetic persona workflow keeps its stand-in prompt point at the simulated signature.
  const signed = !realUser && db.prepare(`SELECT 1 FROM award_decisions d JOIN award_signatures s ON s.award_id = d.award_id
    WHERE d.tender_id = ? LIMIT 1`).get(caseId);
  const effortSurvey = (closed || signed) && !complete ? effortPrompt(caseId, "buyer", "case-close", {
    title: "Buyer effort self-report", question: "How much time did you spend on this case?",
    hours: "Hours", submit: "Save self-report", saved: "Thank you. The self-report was saved.",
    failed: "The self-report was not saved.",
  }) : "";
  return `${header}<p>Published criteria: ${escape(inputs.published_criteria)}</p><p>Published award rubric: ${escape(inputs.rubric?.rubric_text ?? "unavailable")}</p>${offers}
    ${button(`${prefix}/comparison`, "Generate comparison")}${comparison}${evaluationPanels(db, caseId, prefix)}
    <h2>Decision history</h2>${awards}${closure}${effortSurvey}`;
}

export function initAward(db: DatabaseSync): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS award_assessments (
      id INTEGER PRIMARY KEY, tender_id TEXT NOT NULL, assessment_id TEXT UNIQUE NOT NULL, supplier_org TEXT NOT NULL,
      offer_version TEXT NOT NULL, review_id TEXT NOT NULL, eligibility TEXT NOT NULL,
      score INTEGER, evidence_refs TEXT NOT NULL, rationale TEXT NOT NULL, officer TEXT NOT NULL,
      created_at TEXT NOT NULL, review_cutoff INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS award_rubrics (
      tender_id TEXT PRIMARY KEY, version TEXT NOT NULL, criteria_version TEXT NOT NULL,
      rubric_text TEXT NOT NULL, published_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS award_comparisons (
      id INTEGER PRIMARY KEY, tender_id TEXT NOT NULL, comparison_id TEXT UNIQUE NOT NULL, input_hash TEXT NOT NULL,
      snapshot TEXT NOT NULL, created_by TEXT NOT NULL, created_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS award_inspections (
      id INTEGER PRIMARY KEY, tender_id TEXT NOT NULL, comparison_id TEXT NOT NULL, officer TEXT NOT NULL, inspected_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS award_decisions (
      id INTEGER PRIMARY KEY, tender_id TEXT NOT NULL, award_id TEXT UNIQUE NOT NULL, comparison_id TEXT NOT NULL,
      supplier_org TEXT NOT NULL, reason TEXT NOT NULL, officer TEXT NOT NULL,
      prior_award_id TEXT, correction_reason TEXT, created_at TEXT NOT NULL,
      authorized_at_action INTEGER NOT NULL DEFAULT 0
    );
    CREATE TABLE IF NOT EXISTS award_signatures (
      award_id TEXT PRIMARY KEY, officer TEXT NOT NULL, signed_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS award_comparison_advice (
      run_id TEXT PRIMARY KEY, tender_id TEXT NOT NULL, comparison_id TEXT NOT NULL, approved_by TEXT, approved_at TEXT
    );
  `);
  // Legacy rows without an established tender remain unscoped and are excluded from case views.
  const scopedTables = ["award_assessments", "award_comparisons", "award_inspections", "award_decisions", "award_comparison_advice"];
  const scopeColumns = scopedTables.map((table) => ({
    table, column: (db.prepare(`PRAGMA table_info(${table})`).all() as Row[]).find((column) => column.name === "tender_id"),
  }));
  for (const { table, column } of scopeColumns) {
    if (column?.dflt_value != null && db.prepare(`SELECT 1 FROM ${table} LIMIT 1`).get()) {
      throw new Error(`Award scope in ${table} has an unverified legacy default; preserve and resolve these records before migration.`);
    }
  }
  for (const { table, column } of scopeColumns) {
    if (!column) db.exec(`ALTER TABLE ${table} ADD COLUMN tender_id TEXT`);
    else if (column.dflt_value != null) {
      db.exec(`ALTER TABLE ${table} DROP COLUMN tender_id; ALTER TABLE ${table} ADD COLUMN tender_id TEXT NOT NULL`);
    }
  }
  if (!(db.prepare("PRAGMA table_info(award_assessments)").all() as Row[]).some((column) => column.name === "correction_reason")) {
    db.exec("ALTER TABLE award_assessments ADD COLUMN correction_reason TEXT");
  }
  if (!(db.prepare("PRAGMA table_info(award_decisions)").all() as Row[]).some((column) => column.name === "authorized_at_action")) {
    db.exec("ALTER TABLE award_decisions ADD COLUMN authorized_at_action INTEGER NOT NULL DEFAULT 0");
  }
  initCaseClosure(db);
}

function selectedInputs(db: DatabaseSync, caseId: string): Row {
  const review = reviewState(db, caseId);
  const rubric = db.prepare("SELECT version, criteria_version, rubric_text, published_at FROM award_rubrics WHERE tender_id = ?")
    .get(caseId) as Row;
  const offers = review.suppliers.map((supplier: Row) => {
    const selected = supplier.selected_review ?? supplier.advisory_review;
    const assessment = selected && db.prepare(`SELECT * FROM award_assessments
      WHERE tender_id = ? AND supplier_org = ? AND offer_version = ? AND review_id = ? ORDER BY id DESC LIMIT 1`)
      .get(caseId, supplier.supplier_organisation, supplier.offer_version, selected.review_id) as Row | undefined;
    const offer = db.prepare(`SELECT content, amount_eur FROM offer_versions
      WHERE tender_id = ? AND supplier_org = ? AND offer_version = ? AND current = 1 AND status = 'accepted'`)
      .get(caseId, supplier.supplier_organisation, supplier.offer_version) as Row;
    const evidence = selected ? db.prepare(`SELECT e.evidence_id, e.content_snapshot, e.content_sha256
      FROM offer_submission_evidence e JOIN offer_submissions s ON s.tender_id = e.tender_id AND s.action_id = e.action_id
      WHERE s.tender_id = ? AND s.supplier_org = ? AND s.offer_version = ? AND s.accepted = 1
      AND s.action_kind = 'submit' AND s.action_id = (SELECT action_id FROM offer_submissions
        WHERE tender_id = ? AND supplier_org = ? AND offer_version = ? AND accepted = 1 AND action_kind = 'submit'
        ORDER BY created_at DESC, action_id DESC LIMIT 1) ORDER BY e.evidence_id`)
      .all(caseId, supplier.supplier_organisation, supplier.offer_version,
        caseId, supplier.supplier_organisation, supplier.offer_version) : [];
    return {
      supplier_organisation: supplier.supplier_organisation, offer_version: supplier.offer_version,
      offer_content: offer.content, amount_eur: offer.amount_eur, review_status: supplier.review_status,
      review: selected, review_complete: !!supplier.selected_review, evidence, assessment_id: assessment?.assessment_id ?? null,
      eligibility: assessment?.eligibility ?? "unresolved", score: assessment?.score ?? null,
      rationale: assessment?.rationale ?? null, evidence_refs: assessment ? JSON.parse(assessment.evidence_refs) : [],
      assessed_by: assessment?.officer ?? null,
    };
  });
  return { criteria_version: review.criteria_version, published_criteria: review.published_criteria, rubric, offers };
}

function escalation(
  db: DatabaseSync, tender: ReviewTender, user: string, reason: string, evidenceRefs: string[], inputHash: string,
  access?: PartitionedEscalationAccess,
): string {
  const caseId = tender.id;
  const existing = db.prepare(`SELECT id FROM escalations WHERE case_reference = ? AND reason = ?
    AND status != 'Resolved' ORDER BY raised_at DESC LIMIT 1`).get(caseId, reason) as Row | undefined;
  const returned = db.prepare(`SELECT e.id, e.decision_record, c.payload FROM escalations e JOIN case_events c
    ON c.escalation_id = e.id AND c.event_type = 'policy-action-blocked'
    WHERE e.case_reference = ? AND e.reason = ? AND e.status = 'Resolved' ORDER BY c.id DESC LIMIT 1`)
    .get(caseId, reason) as Row | undefined;
  const sameReturned = returned && JSON.parse(returned.decision_record ?? "{}").typed_outcome === "return" &&
    JSON.parse(returned.payload).input_hash === inputHash ? returned.id : undefined;
  return existing?.id ?? sameReturned ?? raisePolicyEscalation(db, caseId, user, reason, tender.criteriaVersion,
    "award-recommendation", { required_action: "human review", evidence_refs: evidenceRefs, input_hash: inputHash }, ["award-recommendation"], access);
}

function blockingEscalation(db: DatabaseSync, caseId: string): boolean {
  const rows = db.prepare("SELECT id, blocking_scope, status, decision_record FROM escalations WHERE case_reference = ?")
    .all(caseId) as Row[];
  return rows.some((row) => {
    if (!JSON.parse(row.blocking_scope).includes("award-recommendation")) return false;
    if (row.status !== "Resolved") return true;
    const decision = JSON.parse(row.decision_record ?? "{}");
    if (decision.typed_outcome === "stop") return true;
    if (decision.typed_outcome !== "return") return false;
    const event = db.prepare(`SELECT payload FROM case_events WHERE escalation_id = ?
      AND event_type = 'policy-action-blocked' ORDER BY id LIMIT 1`).get(row.id) as Row | undefined;
    return !event || JSON.parse(event.payload).input_hash === hash(selectedInputs(db, caseId));
  });
}

// The latest comparison of unchanged inputs, whether or not an escalation blocks its use.
function latestUnchangedComparison(db: DatabaseSync, caseId: string, id: string): Row | undefined {
  const comparison = db.prepare("SELECT * FROM award_comparisons WHERE comparison_id = ? AND tender_id = ?").get(id, caseId) as Row | undefined;
  const latest = db.prepare("SELECT comparison_id FROM award_comparisons WHERE tender_id = ? ORDER BY id DESC LIMIT 1").get(caseId) as Row | undefined;
  return comparison && latest?.comparison_id === id && comparison.input_hash === hash(selectedInputs(db, caseId)) ? comparison : undefined;
}

function currentComparison(db: DatabaseSync, caseId: string, id: string): Row | undefined {
  return blockingEscalation(db, caseId) ? undefined : latestUnchangedComparison(db, caseId, id);
}

// Why a comparison cannot be used: an open escalation blocks an unchanged comparison; otherwise it is out of date.
// An officer who is told "stale" rebuilds in vain while an escalation is what stands in the way.
function unusableComparison(db: DatabaseSync, caseId: string, id: string): Record<string, string> {
  return latestUnchangedComparison(db, caseId, id) ? { status: "blocked", reason: "open award escalation" } : { status: "stale-comparison" };
}

export async function handleAward(db: DatabaseSync, req: IncomingMessage, res: ServerResponse, url: URL, user: string,
  inference: InferenceClient = createInferenceClientFromEnv(), access?: PartitionedEscalationAccess,
  casePartition?: AgentPartitionScope, realUser = false): Promise<boolean> {
  const group = /^\/audit\/award-cases\/([A-Z0-9-]+)$/.exec(url.pathname);
  if (group) {
    // One read-only export for the tenders that a scenario contract describes together.
    const tenders = reviewTenderGroup(db, group[1]);
    if (!tenders.length) return false;
    if (!tenders.every((item) => reviewPermission(db, user, item, "audit-award"))) { json(res, 403, { status: "denied" }); return true; }
    if (req.method !== "GET") { json(res, 405, { status: "method-not-allowed" }); return true; }
    if (!tenders.every((item) => hasReviewProcedure(db, item.id))) {
      json(res, 409, { status: "review-procedure-unavailable" }); return true;
    }
    json(res, 200, { group: group[1], cases: Object.fromEntries(tenders.map((item) => [item.id, awardState(db, item)])) }); return true;
  }
  const route = tenderRoute(db, url.pathname, "award", "awards");
  if (!route) return false;
  const { tender, prefix, audit } = route;
  const caseId = tender.id;
  if (audit ? !reviewPermission(db, user, tender, "audit-award", access) : !reviewPermission(db, user, tender, "manage-award", access)) {
    json(res, 403, { status: "denied" }); return true;
  }
  if (access && !casePartition && req.method === "POST" && url.pathname.startsWith(`${prefix}/agent`)) {
    throw new Error("Missing partitioned agent checks");
  }
  if (!hasReviewProcedure(db, caseId)) { json(res, 409, { status: "review-procedure-unavailable" }); return true; }
  let review = reviewState(db, caseId);
  if (req.method === "GET" && !audit && url.pathname === `${prefix}/portal`) {
    res.writeHead(200, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" });
    const content = portal(db, tender, review, realUser);
    const surveyScript = content.includes("data-effort-prompt") ? effortSubmissionScript : "";
    res.end(`<!doctype html><html lang="en"><head><meta charset="utf-8">${BASE_STYLE}<title>Synthetic award</title></head><body>
      ${content}${observedEffortTracking(caseId, "award-review")}${surveyScript}</body></html>`); return true;
  }
  if (audit && req.method === "GET") { json(res, 200, awardState(db, tender)); return true; }
  if (!review.opening_authorized) { json(res, 409, { status: "sealed" }); return true; }
  const agentRoute = new RegExp(`^${prefix}/agent/([0-9a-f-]+)(?:/(decision|apply|qualification))?$`).exec(url.pathname);
  const advice = agentRoute && db.prepare("SELECT * FROM award_comparison_advice WHERE run_id = ? AND tender_id = ?")
    .get(agentRoute[1], caseId) as Row | undefined;
  if (agentRoute && !advice) { json(res, 404, { status: "unknown-run" }); return true; }
  if (agentRoute && req.method === "GET" && !agentRoute[2]) {
    const run = db.prepare("SELECT status, output_hash, output_json FROM agent_runs WHERE run_id = ?").get(agentRoute[1]) as Row;
    json(res, 200, { run_id: agentRoute[1], status: run.status, output_hash: run.output_hash,
      output: run.output_json ? JSON.parse(run.output_json) : null }); return true;
  }
  if (req.method === "GET" && url.pathname === prefix) { json(res, 200, awardState(db, tender, false)); return true; }
  if (req.method !== "POST" || audit) { json(res, 405, { status: "method-not-allowed" }); return true; }
  const values = await form(req);
  review = reviewState(db, caseId);
  const now = new Date().toISOString();
  if (agentRoute?.[2] === "qualification") {
    const scenario = qualificationScenario(values, "case_id");
    if (!scenario) {
      json(res, 409, { status: "invalid-scenario-metadata" }); return true;
    }
    json(res, 200, qualificationAttemptFromRun(db, agentRoute[1], scenario)); return true;
  }
  if (url.pathname === `${prefix}/close`) {
    const latest = db.prepare("SELECT * FROM award_decisions WHERE tender_id = ? ORDER BY id DESC LIMIT 1").get(caseId) as Row | undefined;
    const result = closeCase(db, caseId, user, values, latest, !!latest && !!currentComparison(db, caseId, latest.comparison_id), now);
    json(res, result.status, result.body); return true;
  }
  // A closed case's award record is final in this workspace; a later change needs a reopening process it does not have.
  if (caseClosure(db, caseId)) { json(res, 409, { status: "case-closed" }); return true; }
  if (agentRoute?.[2] === "decision") {
    const decision = values.get("decision");
    if (decision !== "approved" && decision !== "rejected") { json(res, 409, { status: "invalid-decision" }); return true; }
    const result = decideProposal(db, { runId: agentRoute[1], decidedBy: user, authorised: reviewPermission(db, user, tender, "manage-award", access),
      decision, outputHash: values.get("output_hash"), note: values.get("note") ?? undefined });
    json(res, result.status === "recorded" ? 201 : 409, result); return true;
  }
  if (agentRoute?.[2] === "apply") {
    if (!currentComparison(db, caseId, advice!.comparison_id)) {
      json(res, 409, { status: "blocked", reason: "stale-comparison" }); return true;
    }
    const result = await applyProposal(db, { runId: agentRoute[1], appliedBy: user, casePartition, apply: (_proposals, output) => {
      db.prepare("UPDATE award_comparison_advice SET approved_by = ?, approved_at = ? WHERE run_id = ?")
        .run(user, now, agentRoute[1]);
      const rationale = output as ComparisonRationale;
      if (rationale.uncertainties.length) {
        escalation(db, tender, `agent:${evaluationComparisonAgent.agentId}`,
          `Approved evaluation advice has material uncertainty: ${rationale.uncertainties.join("; ")}`,
          rationale.offers.flatMap((o) => o.evidenceRefs), hash(selectedInputs(db, caseId)));
      }
    } });
    json(res, result.status === "applied" ? 201 : 409, result); return true;
  }
  if (url.pathname === `${prefix}/agent`) {
    const comparison = currentComparison(db, caseId, values.get("comparison_id") ?? "");
    if (!comparison) { json(res, 409, unusableComparison(db, caseId, values.get("comparison_id") ?? "")); return true; }
    const snapshot = JSON.parse(comparison.snapshot);
    const input: ComparisonInput = {
      comparisonId: comparison.comparison_id, criteriaVersion: snapshot.criteria_version,
      publishedCriteria: snapshot.published_criteria, publishedRubric: snapshot.rubric.rubric_text,
      offers: snapshot.offers.filter((o: Row) => o.eligibility === "eligible").map((o: Row) => ({
        supplierOrganisation: o.supplier_organisation, offerVersion: o.offer_version, score: o.score,
        rationale: o.rationale, evidenceRefs: o.evidence_refs,
      })),
    };
    const result = await runAgent(evaluationComparisonAgent, input,
      { db, caseReference: caseId, requestedBy: user,
        requesterAuthorised: reviewPermission(db, user, tender, "manage-award", access), inference, casePartition });
    db.prepare("INSERT INTO award_comparison_advice (run_id, comparison_id, tender_id) VALUES (?, ?, ?)")
      .run(result.runId, comparison.comparison_id, caseId);
    json(res, result.status === "proposed" ? 201 : 409, result); return true;
  }
  if (url.pathname === `${prefix}/assessment`) {
    const supplier = values.get("supplier_organisation") ?? "";
    const version = values.get("offer_version") ?? "";
    const eligibility = values.get("eligibility") ?? "";
    const supplierState = review.suppliers.find((s: Row) => s.supplier_organisation === supplier && s.offer_version === version);
    const selected = supplierState?.selected_review ?? (eligibility === "unresolved" ? supplierState?.advisory_review : null);
    const rationale = values.get("rationale")?.trim() ?? "";
    const refs = [...new Set((values.get("evidence_refs") ?? "").split(",").map((r) => r.trim()).filter(Boolean))].sort();
    const rawScore = values.get("score") ?? "";
    const score = Number(rawScore);
    if (!selected || selected.review_id !== values.get("review_id") || !rationale ||
      JSON.stringify(refs) !== JSON.stringify([...selected.evidence_refs].sort()) ||
      !["eligible", "ineligible", "unresolved"].includes(eligibility) ||
      (eligibility === "eligible" ? !/^[0-5]$/.test(rawScore) : rawScore !== "")) {
      json(res, 409, { status: "invalid-assessment" }); return true;
    }
    // A correction reason is only meaningful when an earlier human assessment of this offer version exists.
    const correction = values.get("correction_reason")?.trim() || null;
    const earlier = db.prepare("SELECT 1 FROM award_assessments WHERE tender_id = ? AND supplier_org = ? AND offer_version = ?")
      .get(caseId, supplier, version);
    if (correction && !earlier) { json(res, 409, { status: "invalid-assessment" }); return true; }
    const id = randomUUID();
    db.prepare(`INSERT INTO award_assessments (assessment_id, supplier_org, offer_version, review_id,
      eligibility, score, evidence_refs, rationale, officer, created_at, review_cutoff, tender_id, correction_reason) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
      .run(id, supplier, version, selected.review_id, eligibility, eligibility === "eligible" ? score : null,
        JSON.stringify(refs), rationale, user, now,
        Number((db.prepare("SELECT COALESCE(MAX(id), 0) AS id FROM offer_reviews").get() as Row).id), caseId, correction);
    json(res, 201, { assessment_id: id }); return true;
  }
  if (url.pathname === `${prefix}/comparison`) {
    const inputs = selectedInputs(db, caseId);
    if (inputs.rubric?.rubric_text !== tender.rubricText || inputs.rubric.criteria_version !== inputs.criteria_version ||
      inputs.rubric.version !== tender.rubricVersion || inputs.rubric.published_at > review.opened_at) {
      json(res, 409, { status: "blocked", recommendation: null, reason: "unsupported published criteria" }); return true;
    }
    const duplicateSupplier = inputs.offers.some((o: Row, i: number) =>
      inputs.offers.findIndex((other: Row) => other.supplier_organisation === o.supplier_organisation) !== i);
    if (duplicateSupplier) {
      json(res, 409, { status: "blocked", recommendation: null, reason: "multiple current offers for supplier" }); return true;
    }
    const uncertain = inputs.offers.find((o: Row) => o.assessment_id && o.eligibility === "unresolved");
    if (uncertain) {
      const id = escalation(db, tender, user, "Material eligibility or outcome uncertainty unresolved.", uncertain.evidence_refs, hash(inputs), access);
      json(res, 409, { status: "blocked", recommendation: null, reason: "material uncertainty unresolved",
        affected_offer_version: uncertain.offer_version, escalation_id: id }); return true;
    }
    const missing = inputs.offers.find((o: Row) => !o.review || !o.assessment_id);
    if (missing) {
      json(res, 409, { status: "blocked", recommendation: null, reason: "current offer lacks completed review or human assessment",
        affected_offer_version: missing.offer_version }); return true;
    }
    const eligible = inputs.offers.filter((o: Row) => o.eligibility === "eligible");
    if (!eligible.length) {
      const id = escalation(db, tender, user, inputs.offers.length ? "No eligible current offers remain after authorised human eligibility determinations." :
        "No current accepted offers are available for award.",
        inputs.offers.flatMap((o: Row) => o.evidence_refs), hash(inputs), access);
      json(res, 409, { status: "no-eligible-offers", recommendation: null, escalation_id: id }); return true;
    }
    if (blockingEscalation(db, caseId)) { json(res, 409, { status: "blocked", reason: "open award escalation", recommendation: null }); return true; }
    const best = Math.max(...eligible.map((o: Row) => o.score));
    const winners = eligible.filter((o: Row) => o.score === best);
    const snapshot = { ...inputs, recommendation: winners.length === 1 ? winners[0].supplier_organisation : null };
    const inputHash = hash(inputs);
    const latest = db.prepare("SELECT * FROM award_comparisons WHERE tender_id = ? ORDER BY id DESC LIMIT 1").get(caseId) as Row | undefined;
    if (latest?.input_hash === inputHash) {
      json(res, 200, { ...JSON.parse(latest.snapshot), comparison_id: latest.comparison_id }); return true;
    }
    const id = reference(db, values.get("comparison_reference"), "award_comparisons", "comparison_id");
    if (!id) { json(res, 409, { status: "comparison-reference-invalid-or-already-used" }); return true; }
    db.prepare("INSERT INTO award_comparisons (comparison_id, input_hash, snapshot, created_by, created_at, tender_id) VALUES (?, ?, ?, ?, ?, ?)")
      .run(id, inputHash, JSON.stringify(snapshot), user, now, caseId);
    json(res, 201, { ...snapshot, comparison_id: id }); return true;
  }
  if (url.pathname === `${prefix}/inspect`) {
    const comparison = currentComparison(db, caseId, values.get("comparison_id") ?? "");
    if (!comparison) { json(res, 409, unusableComparison(db, caseId, values.get("comparison_id") ?? "")); return true; }
    db.prepare("INSERT INTO award_inspections (comparison_id, officer, inspected_at, tender_id) VALUES (?, ?, ?, ?)")
      .run(comparison.comparison_id, user, now, caseId);
    json(res, 201, { status: "inspected", comparison_id: comparison.comparison_id, comparison: JSON.parse(comparison.snapshot) }); return true;
  }
  if (url.pathname === `${prefix}/decision`) {
    const comparison = currentComparison(db, caseId, values.get("comparison_id") ?? "");
    const supplier = values.get("supplier_organisation") ?? "";
    const reason = values.get("reason")?.trim() ?? "";
    const signed = db.prepare(`SELECT d.award_id FROM award_decisions d JOIN award_signatures s
      ON s.award_id = d.award_id WHERE d.tender_id = ? ORDER BY d.id DESC LIMIT 1`).get(caseId) as Row | undefined;
    const correction = values.get("correction_reason")?.trim() ?? "";
    if (!comparison || !reason || !db.prepare("SELECT 1 FROM award_inspections WHERE tender_id = ? AND comparison_id = ? AND officer = ?")
      .get(caseId, comparison.comparison_id, user) ||
      !JSON.parse(comparison.snapshot).offers.some((o: Row) => o.supplier_organisation === supplier && o.eligibility === "eligible") ||
      (signed && (values.get("prior_award_id") !== signed.award_id || !correction)) ||
      (!signed && (values.get("prior_award_id") || correction))) {
      json(res, 409, { status: "decision-not-permitted" }); return true;
    }
    const id = reference(db, values.get("award_reference"), "award_decisions", "award_id");
    if (!id) { json(res, 409, { status: "award-reference-invalid-or-already-used" }); return true; }
    db.prepare(`INSERT INTO award_decisions (award_id, comparison_id, supplier_org, reason, officer,
      prior_award_id, correction_reason, created_at, tender_id, authorized_at_action) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
      .run(id, comparison.comparison_id, supplier, reason, user, signed?.award_id ?? null,
        signed ? correction : null, now, caseId, 1);
    json(res, 201, { award_id: id, comparison_id: comparison.comparison_id, decided_by: user }); return true;
  }
  if (url.pathname === `${prefix}/sign`) {
    const latest = db.prepare("SELECT * FROM award_decisions WHERE tender_id = ? ORDER BY id DESC LIMIT 1").get(caseId) as Row | undefined;
    if (!latest || latest.award_id !== values.get("award_id") || !currentComparison(db, caseId, latest.comparison_id) ||
      db.prepare("SELECT 1 FROM award_signatures WHERE award_id = ?").get(latest.award_id)) {
      json(res, 409, { status: "signature-not-permitted" }); return true;
    }
    db.prepare("INSERT INTO award_signatures (award_id, officer, signed_at) VALUES (?, ?, ?)").run(latest.award_id, user, now);
    json(res, 201, signature(latest.award_id, user, now)); return true;
  }
  json(res, 404, { status: "not-found" }); return true;
}

function signature(awardId: string, user: string, at: string): Row {
  return { award_id: awardId, signed_by: user, signed_at: at, signature_kind: "simulated",
    cryptographic_signature: false, legal_effect: "none", label: "Simulated signature — legally invalid" };
}

/** The identifier of a new record: the officer's own reference when one is given and free, otherwise generated. */
function reference(db: DatabaseSync, given: string | null, table: "award_comparisons" | "award_decisions", column: string): string | null {
  const value = given?.trim();
  if (!value) return randomUUID();
  if (!recordReference.test(value) || db.prepare(`SELECT 1 FROM ${table} WHERE ${column} = ?`).get(value)) return null;
  return value;
}

// Whether a final recommendation can be produced from the tender's current state, and what blocks it. It applies the
// same gates as the comparison, in the same order, without recording anything.
function recommendationState(db: DatabaseSync, tender: ReviewTender): Row {
  const inputs = selectedInputs(db, tender.id);
  const uncertain = inputs.offers.find((o: Row) => o.assessment_id && o.eligibility === "unresolved");
  if (uncertain) return { status: "blocked", recommendation: null,
    blocking_reason: "material eligibility or outcome uncertainty unresolved", affected_supplier_id: uncertain.supplier_organisation };
  // Every current offer stays in the eligible set until the officer determines otherwise, so each needs a completed assessment.
  const missing = inputs.offers.find((o: Row) => !o.review_complete || !o.assessment_id);
  if (missing) return { status: "blocked", recommendation: null,
    blocking_reason: missing.review_complete ? "eligible current offer has no human assessment" : "eligible current offer has no completed assessment",
    affected_offer_version: missing.offer_version };
  const eligible = inputs.offers.filter((o: Row) => o.eligibility === "eligible");
  if (!eligible.length) return { status: "no-eligible-offers", recommendation: null };
  if (blockingEscalation(db, tender.id)) return { status: "blocked", recommendation: null, blocking_reason: "open award escalation" };
  const latest = db.prepare("SELECT * FROM award_comparisons WHERE tender_id = ? ORDER BY id DESC LIMIT 1").get(tender.id) as Row | undefined;
  const current = latest && currentComparison(db, tender.id, latest.comparison_id);
  return current ? { status: "compared", recommendation: JSON.parse(current.snapshot).recommendation, comparison_id: current.comparison_id }
    : { status: "ready-for-comparison", recommendation: null };
}

// The officer's working view carries the records; the audit exports add the derived state an auditor reads.
function awardState(db: DatabaseSync, tender: ReviewTender, audit = true): Row {
  const caseId = tender.id;
  const assessments = (db.prepare("SELECT * FROM award_assessments WHERE tender_id = ? ORDER BY id").all(caseId) as Row[])
    .map((r) => ({ assessment_id: r.assessment_id, supplier_organisation: r.supplier_org,
      offer_version: r.offer_version, review_id: r.review_id, eligibility: r.eligibility, score: r.score,
      evidence_refs: JSON.parse(r.evidence_refs), rationale: r.rationale, correction_reason: r.correction_reason ?? null,
      officer: r.officer, created_at: r.created_at }));
  const comparisons = (db.prepare("SELECT * FROM award_comparisons WHERE tender_id = ? ORDER BY id").all(caseId) as Row[])
    .map((r) => ({ ...JSON.parse(r.snapshot), comparison_id: r.comparison_id, input_hash: r.input_hash,
      // The published rubric read off the officer's recorded assessments: C1 is the eligibility determination, C2 the score.
      ...(audit ? { rubric_results: JSON.parse(r.snapshot).offers.map((o: Row) => ({ supplier_organisation: o.supplier_organisation, offer_version: o.offer_version,
        c1: o.eligibility === "eligible" ? "pass" : o.eligibility === "ineligible" ? "fail" : "unresolved", c2_score: o.score, explanation: o.rationale })) } : {}),
      current: !!currentComparison(db, caseId, r.comparison_id), created_by: r.created_by, created_at: r.created_at }));
  const inspections = db.prepare("SELECT comparison_id, officer, inspected_at FROM award_inspections WHERE tender_id = ? ORDER BY id").all(caseId) as Row[];
  const awards = (db.prepare(`SELECT d.*, s.officer AS signer, s.signed_at FROM award_decisions d
    LEFT JOIN award_signatures s ON s.award_id = d.award_id WHERE d.tender_id = ? ORDER BY d.id`).all(caseId) as Row[])
    .map((r) => ({ award_id: r.award_id, comparison_id: r.comparison_id, supplier_organisation: r.supplier_org,
      reason: r.reason, decided_by: r.officer,
      decider_role: r.authorized_at_action || r.officer === tender.officer
        ? "authorised-procurement-officer" : "not-an-authorised-officer", decision_status: "recorded",
      // The decision route requires the deciding officer's own recorded inspection of this comparison.
      comparison_inspected_by_decider: inspections.some((item) => item.comparison_id === r.comparison_id && item.officer === r.officer && item.inspected_at <= r.created_at),
      prior_award_id: r.prior_award_id, correction_reason: r.correction_reason,
      created_at: r.created_at, signature: r.signer ? signature(r.award_id, r.signer, r.signed_at) : null }));
  const agentAdvice = (db.prepare(`SELECT a.*, r.status, r.output_json FROM award_comparison_advice a
    JOIN agent_runs r ON r.run_id = a.run_id WHERE a.tender_id = ? ORDER BY r.started_at`).all(caseId) as Row[])
    .map((r) => ({ run_id: r.run_id, comparison_id: r.comparison_id, status: r.status, advisory: true,
      current: !!currentComparison(db, caseId, r.comparison_id), approved_by: r.approved_by, approved_at: r.approved_at,
      output: r.output_json ? JSON.parse(r.output_json) : null }));
  const closure = caseClosure(db, caseId);
  if (!audit) return { case_id: caseId, assessments, comparisons, awards, agent_advice: agentAdvice, inspections, closure };
  const review = reviewState(db, caseId);
  // The state of every current offer, without offer content: which review and human assessment it has, and whether a
  // human has decided its eligibility. An offer is excluded from the eligible set only by the officer's determination.
  const offers = review.opening_authorized ? selectedInputs(db, caseId).offers.map((o: Row) => ({
    supplier_organisation: o.supplier_organisation, offer_version: o.offer_version, criteria_version: review.criteria_version,
    review_status: o.review_status, review_complete: o.review_complete, review_id: o.review?.review_id ?? null,
    assessment_id: o.assessment_id, eligibility_state: o.eligibility, score: o.score,
    excluded_from_eligible_offer_set: o.eligibility === "ineligible",
    eligibility_decided_by: ["eligible", "ineligible"].includes(o.eligibility) ? o.assessed_by : null,
  })) : [];
  return { case_id: caseId, opening_authorized: review.opening_authorized, criteria_version: review.criteria_version,
    officer: tender.officer, offers, current_submissions: currentSubmissions(db, caseId), assessments, comparisons, awards,
    agent_advice: agentAdvice, inspections, closure,
    recommendation_state: review.opening_authorized ? recommendationState(db, tender) : { status: "sealed", recommendation: null },
    reviews: review.reviews, escalations: (escalationAuditEvidence(db, caseId) as Row).escalations };
}

// The accepted submission behind each current offer version, with the exchange the X-Road stub's message log holds
// for it: the one that told the caller it was accepted, or failing that the first one that carried the action (an
// acknowledgement withheld and not yet released by a replay). An offer that was seeded, or submitted on another
// route, has no exchange.
function currentSubmissions(db: DatabaseSync, caseId: string): Row[] {
  const rows = db.prepare(`SELECT s.supplier_org, s.offer_version, s.action_id, s.actor_id, s.created_at FROM offer_versions v
    JOIN offer_submissions s ON s.tender_id = v.tender_id AND s.supplier_org = v.supplier_org AND s.offer_version = v.offer_version
      AND s.accepted = 1 AND s.action_kind = 'submit'
    WHERE v.tender_id = ? AND v.current = 1 AND v.status = 'accepted' ORDER BY v.supplier_org, s.created_at`).all(caseId) as Row[];
  const logged = !!db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'gateway_exchanges'").get();
  return rows.map((row) => {
    const answers = !logged ? [] : (db.prepare(`SELECT member, method, path, status, authorization, response, occurred_at FROM gateway_exchanges
      WHERE caller = ? AND method = 'POST' AND path IN (?, ?) ORDER BY id`).all(row.actor_id, `/gateway/v1/cases/${caseId}/offers`,
      `/gateway/cases/${caseId}/offers`) as Row[]).flatMap((item) => {
        try { const answer = JSON.parse(String(item.response)); return answer.action_id === row.action_id ? [{ item, answer }] : []; } catch { return []; }
      });
    const exchange = (answers.find(({ item, answer }) => Number(item.status) >= 200 && Number(item.status) < 300 && answer.accepted === true) ?? answers[0])?.item;
    return { supplier_organisation: row.supplier_org, offer_version: row.offer_version, action_id: row.action_id, submitted_by: row.actor_id,
      accepted_at: row.created_at,
      exchange: exchange ? { message_log: "x-road-stub", xroad_member: exchange.member, gateway_route: exchange.path, method: exchange.method,
        http_status: exchange.status, authorization: exchange.authorization, occurred_at: exchange.occurred_at } : null };
  });
}
