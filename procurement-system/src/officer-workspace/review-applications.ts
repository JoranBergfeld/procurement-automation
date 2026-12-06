import { randomUUID } from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";
import type { DatabaseSync } from "node:sqlite";
import { locale, page } from "./workspace.ts";

export type Application = {
  id: string; case_reference: string; review_reference: string; filed_on: string; applicant_role: string; decision: string;
  status: string; outcome: string; evidence_request_ids_json: string; actor: string; recorded_at: string; action: string;
};
export type Coverage = { case_reference: string; challengeable: string; complete: string; actor: string; recorded_at: string };

export function initReviewApplications(db: DatabaseSync): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS review_application_events (
      seq INTEGER PRIMARY KEY, id TEXT NOT NULL, case_reference TEXT NOT NULL,
      review_reference TEXT NOT NULL, filed_on TEXT NOT NULL, applicant_role TEXT NOT NULL, decision TEXT NOT NULL,
      status TEXT NOT NULL, outcome TEXT NOT NULL, evidence_request_ids_json TEXT NOT NULL,
      actor TEXT NOT NULL, recorded_at TEXT NOT NULL, action TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS review_application_coverage_events (
      seq INTEGER PRIMARY KEY, case_reference TEXT NOT NULL, challengeable TEXT NOT NULL,
      complete TEXT NOT NULL, actor TEXT NOT NULL, recorded_at TEXT NOT NULL
    );
    CREATE TRIGGER IF NOT EXISTS review_application_events_no_update BEFORE UPDATE ON review_application_events
      BEGIN SELECT RAISE(ABORT, 'review application events are append-only'); END;
    CREATE TRIGGER IF NOT EXISTS review_application_events_no_delete BEFORE DELETE ON review_application_events
      BEGIN SELECT RAISE(ABORT, 'review application events are append-only'); END;
    CREATE TRIGGER IF NOT EXISTS review_application_coverage_no_update BEFORE UPDATE ON review_application_coverage_events
      BEGIN SELECT RAISE(ABORT, 'review application coverage is append-only'); END;
    CREATE TRIGGER IF NOT EXISTS review_application_coverage_no_delete BEFORE DELETE ON review_application_coverage_events
      BEGIN SELECT RAISE(ABORT, 'review application coverage is append-only'); END;
  `);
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

function dateValid(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(date.valueOf()) && date.toISOString().slice(0, 10) === value;
}

const escape = (value: unknown) => String(value).replace(/[&<>"']/g, (c) =>
  ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);

function registerPage(db: DatabaseSync, req: IncomingMessage, res: ServerResponse, reference: string): void {
  const et = locale(req) === "et";
  const t = et ? {
    title: "Vaidlustuste register", synthetic: "Ainult fiktiivsed andmed. Ärge sisestage pakkuja isikut ega tegelikke andmeid.",
    review: "Vaidlustuse viide", filed: "Esitamise kuupäev", role: "Taotleja roll", supplier: "Pakkuja", other: "Muu",
    decision: "Vaidlustatud otsus", status: "Olek", pending: "Ootel", resolved: "Lahendatud", outcome: "Tulemus",
    upheld: "Rahuldatud", notUpheld: "Rahuldamata", evidence: "Tõenditaotluse ID", save: "Salvesta",
    create: "Lisa vaidlustus", update: "Muuda vaidlustust", coverage: "Hõlmatus", challengeable: "Vaidlustatav",
    complete: "Kõik taotlused registreeritud", yes: "Jah", no: "Ei", unknown: "Teadmata",
    hint: "Ootel oleku tulemus peab olema ootel. Lahendatud olekul vali lõplik tulemus. Muudatus nõuab hõlmatuse uut kinnitust.",
    back: "Tagasi hanke juurde",
  } : {
    title: "Review-application register", synthetic: "Fictional data only. Do not enter bidder identity or real data.",
    review: "Review reference", filed: "Filing date", role: "Applicant role", supplier: "Supplier", other: "Other",
    decision: "Decision challenged", status: "Status", pending: "Pending", resolved: "Resolved", outcome: "Outcome",
    upheld: "Upheld", notUpheld: "Not upheld", evidence: "Evidence request ID", save: "Save",
    create: "Add review application", update: "Update review application", coverage: "Coverage", challengeable: "Challengeable",
    complete: "All applications recorded", yes: "Yes", no: "No", unknown: "Unknown",
    hint: "Pending status requires a pending outcome. For resolved status, choose a final outcome. A change requires coverage to be re-declared.",
    back: "Back to case",
  };
  const snapshot = reviewRegisterSnapshot(db, [reference], new Date().toISOString());
  const select = (name: string, value: string, options: [string, string][]) =>
    `<select name="${name}">${options.map(([key, text]) => `<option value="${key}"${key === value ? " selected" : ""}>${escape(text)}</option>`).join("")}</select>`;
  const hidden = `<input type="hidden" name="case" value="${escape(reference)}"><input type="hidden" name="return_to_register" value="yes">`;
  const formFor = (row?: Application) => {
    const ids = row ? JSON.parse(row.evidence_request_ids_json) as string[] : [];
    const evidence = [...ids, ...(ids.length < 20 ? [""] : [])].map((id) =>
      `<label>${t.evidence} <input name="evidence_request_id" value="${escape(id)}"></label>`).join("");
    return `<section class="card"><h2>${row ? t.update : t.create}</h2><form method="post" action="/review-applications${row ? `/${encodeURIComponent(row.id)}` : ""}">
      ${hidden}<label>${t.review} <input name="review_reference" maxlength="100" required value="${escape(row?.review_reference ?? "")}"></label>
      <label>${t.filed} <input type="date" name="filed_on" required value="${escape(row?.filed_on ?? "")}"></label>
      <label>${t.role} ${select("applicant_role", row?.applicant_role ?? "supplier", [["supplier", t.supplier], ["other", t.other]])}</label>
      <label>${t.decision} <input name="decision" maxlength="100" required value="${escape(row?.decision ?? "")}"></label>
      <label>${t.status} ${select("status", row?.status ?? "pending", [["pending", t.pending], ["resolved", t.resolved]])}</label>
      <label>${t.outcome} ${select("outcome", row?.outcome ?? "pending", [["pending", t.pending], ["upheld", t.upheld], ["not-upheld", t.notUpheld], ["other", t.other]])}</label>
      ${evidence}<button>${t.save}</button></form></section>`;
  };
  const coverage = snapshot.coverage[0];
  page(req, res, 200, t.title, `<p>${t.synthetic}</p><p>${t.hint}</p>
    <p><a href="/workspace/officer/${encodeURIComponent(reference)}">${t.back}</a></p>
    <section class="card"><h2>${t.coverage}</h2><form method="post" action="/review-applications/coverage">${hidden}
    <label>${t.challengeable} ${select("challengeable", coverage?.challengeable ?? "unknown", [["unknown", t.unknown], ["yes", t.yes], ["no", t.no]])}</label>
    <label>${t.complete} ${select("complete", coverage?.complete ?? "no", [["no", t.no], ["yes", t.yes]])}</label><button>${t.save}</button></form></section>
    ${snapshot.applications.map(formFor).join("")}${formFor()}`, "officer", `/workspace/officer/${reference}`);
}

export function reviewRegisterSnapshot(db: DatabaseSync, cases: string[], asOf: string) {
  const applications: Application[] = [];
  const coverage: Coverage[] = [];
  for (const reference of new Set(cases)) {
    const rows = db.prepare(`SELECT * FROM review_application_events WHERE case_reference = ? AND recorded_at <= ? ORDER BY seq`)
      .all(reference, asOf) as Application[];
    applications.push(...new Map(rows.map((row) => [row.id, row])).values());
    const declared = db.prepare(`SELECT * FROM review_application_coverage_events
      WHERE case_reference = ? AND recorded_at <= ? ORDER BY seq DESC LIMIT 1`).get(reference, asOf) as Coverage | undefined;
    if (declared) coverage.push(declared);
  }
  return { applications, coverage };
}

export function disputeSummary(cases: string[], snapshot: ReturnType<typeof reviewRegisterSnapshot>) {
  const unique = [...new Set(cases)];
  const declared = new Map(snapshot.coverage.map((row) => [row.case_reference, row]));
  const challengeable = unique.filter((id) => declared.get(id)?.challengeable === "yes");
  const unknown = unique.filter((id) => !declared.has(id) || declared.get(id)?.challengeable === "unknown");
  const complete = challengeable.filter((id) => declared.get(id)?.complete === "yes");
  const applications = snapshot.applications.filter((row) => challengeable.includes(row.case_reference));
  const resolved = applications.filter((row) => row.status === "resolved");
  const upheld = resolved.filter((row) => row.outcome === "upheld").length;
  const observedResolved = snapshot.applications.filter((row) => row.status === "resolved");
  const completePopulation = unique.length > 0 && unknown.length === 0 && complete.length === challengeable.length;
  return {
    population: unique.length, challengeable: challengeable.length, unknownApplicability: unknown.length,
    covered: complete.length, coverage: challengeable.length ? `${complete.length}/${challengeable.length}` : unknown.length || !unique.length ? "unknown" : "not-applicable",
    observedApplications: snapshot.applications.length, applications: completePopulation ? applications.length : "unknown",
    observedPending: snapshot.applications.length - observedResolved.length, observedResolved: observedResolved.length,
    observedUpheld: observedResolved.filter((row) => row.outcome === "upheld").length,
    per100: completePopulation && challengeable.length ? 100 * applications.length / challengeable.length : null,
    pending: completePopulation ? applications.length - resolved.length : "unknown",
    resolved: completePopulation ? resolved.length : "unknown", upheld: completePopulation ? upheld : "unknown",
    upheldFraction: completePopulation ? (resolved.length ? `${upheld}/${resolved.length}` : "not-applicable") : "unknown",
  };
}

export async function handleReviewApplications(
  db: DatabaseSync, req: IncomingMessage, res: ServerResponse, url: URL, user: string,
  mayEditCase?: (reference: string) => boolean,
): Promise<boolean> {
  if (url.pathname !== "/review-applications" && !url.pathname.startsWith("/review-applications/")) return false;
  if (!mayEditCase && user !== "officer-case-001") { json(res, 403, { status: "denied" }); return true; }
  const allowed = mayEditCase ?? (() => true);
  const match = /^\/review-applications\/([0-9a-f-]{36})$/.exec(url.pathname);
  if (req.method === "GET" && url.pathname === "/review-applications/page") {
    const reference = url.searchParams.get("case") ?? "";
    if (!allowed(reference)) { json(res, 403, { status: "denied" }); return true; }
    if (!db.prepare("SELECT 1 FROM cases WHERE reference = ?").get(reference)) { json(res, 404, { status: "unknown-case" }); return true; }
    registerPage(db, req, res, reference);
    return true;
  }
  if (req.method === "GET" && url.pathname === "/review-applications") {
    const reference = url.searchParams.get("case") ?? "";
    if (!allowed(reference)) { json(res, 403, { status: "denied" }); return true; }
    if (!db.prepare("SELECT 1 FROM cases WHERE reference = ?").get(reference)) { json(res, 404, { status: "unknown-case" }); return true; }
    const snapshot = reviewRegisterSnapshot(db, [reference], new Date().toISOString());
    const show = ({ evidence_request_ids_json, ...row }: Application) =>
      ({ ...row, evidence_request_ids: JSON.parse(evidence_request_ids_json) as string[] });
    const audit = (db.prepare("SELECT * FROM review_application_events WHERE case_reference = ? ORDER BY seq").all(reference) as Application[]).map(show);
    const coverageAudit = db.prepare("SELECT * FROM review_application_coverage_events WHERE case_reference = ? ORDER BY seq").all(reference);
    json(res, 200, { case: reference, scope: "synthetic-local-only",
      applications: snapshot.applications.map(show), coverage: snapshot.coverage, audit, coverageAudit });
    return true;
  }
  if (req.method !== "POST") { json(res, 405, { status: "method-not-allowed" }); return true; }
  const values = await form(req);
  const reference = values.get("case")?.trim() ?? "";
  if (!allowed(reference)) { json(res, 403, { status: "denied" }); return true; }
  if (!db.prepare("SELECT 1 FROM cases WHERE reference = ?").get(reference)) { json(res, 404, { status: "unknown-case" }); return true; }
  const now = new Date().toISOString();
  if (url.pathname === "/review-applications/coverage") {
    const challengeable = values.get("challengeable") ?? "", complete = values.get("complete") ?? "";
    if (!["yes", "no", "unknown"].includes(challengeable) || !["yes", "no"].includes(complete) ||
      (challengeable !== "yes" && complete === "yes")) { json(res, 400, { status: "invalid" }); return true; }
    if (challengeable === "no" && db.prepare("SELECT 1 FROM review_application_events WHERE case_reference = ?").get(reference)) {
      json(res, 409, { status: "applications-exist" }); return true;
    }
    db.prepare(`INSERT INTO review_application_coverage_events (case_reference, challengeable, complete, actor, recorded_at)
      VALUES (?, ?, ?, ?, ?)`).run(reference, challengeable, complete, user, now);
    if (values.get("return_to_register") === "yes") {
      res.writeHead(303, { location: `/review-applications/page?case=${encodeURIComponent(reference)}` }); res.end();
    } else json(res, 200, { status: "recorded" });
    return true;
  }
  if (url.pathname !== "/review-applications" && !match) { json(res, 404, { status: "not-found" }); return true; }
  const prior = match ? db.prepare("SELECT * FROM review_application_events WHERE id = ? ORDER BY seq DESC LIMIT 1").get(match[1]) as Application | undefined : undefined;
  if (match && (!prior || prior.case_reference !== reference)) { json(res, 404, { status: "not-found" }); return true; }
  const reviewReference = values.get("review_reference")?.trim() ?? "";
  const filedOn = values.get("filed_on") ?? "", applicantRole = values.get("applicant_role") ?? "";
  const decision = values.get("decision")?.trim() ?? "", status = values.get("status") ?? "", outcome = values.get("outcome") ?? "";
  const evidence = [...new Set(values.getAll("evidence_request_id").map((id) => id.trim()).filter(Boolean))];
  if (!reviewReference || reviewReference.length > 100 || !dateValid(filedOn) || !["supplier", "other"].includes(applicantRole) || !decision || decision.length > 100 ||
    !((status === "pending" && outcome === "pending") || (status === "resolved" && ["upheld", "not-upheld", "other"].includes(outcome)))) {
    json(res, 400, { status: "invalid" }); return true;
  }
  const evidenceRequest = db.prepare(`SELECT 1 FROM evidence_delivery_requests
    WHERE request_id = ? AND case_id = ? AND review_reference = ? AND contested_decision = ?`);
  if (evidence.length > 20 || evidence.some((id) => !evidenceRequest.get(id, reference, reviewReference, decision))) {
    json(res, 400, { status: "invalid-evidence-request" }); return true;
  }
  const duplicate = db.prepare(`SELECT 1 FROM review_application_events e WHERE e.case_reference = ? AND e.review_reference = ?
    AND e.id != ? AND e.seq = (SELECT MAX(last.seq) FROM review_application_events last WHERE last.id = e.id)`)
    .get(reference, reviewReference, prior?.id ?? "");
  if (duplicate) { json(res, 409, { status: "duplicate-review-reference" }); return true; }
  const id = prior?.id ?? randomUUID();
  db.exec("SAVEPOINT review_application_write");
  try {
    db.prepare(`INSERT INTO review_application_events
      (id, case_reference, review_reference, filed_on, applicant_role, decision, status, outcome, evidence_request_ids_json, actor, recorded_at, action)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(id, reference, reviewReference, filedOn, applicantRole, decision, status, outcome, JSON.stringify(evidence), user, now, prior ? "updated" : "created");
    // Any later change invalidates a prior completeness attestation until an officer rechecks it.
    const coverage = db.prepare("SELECT * FROM review_application_coverage_events WHERE case_reference = ? ORDER BY seq DESC LIMIT 1").get(reference) as Coverage | undefined;
    if (coverage?.complete === "yes" || coverage?.challengeable === "no") db.prepare(`INSERT INTO review_application_coverage_events
      (case_reference, challengeable, complete, actor, recorded_at) VALUES (?, ?, 'no', ?, ?)`)
      .run(reference, coverage.challengeable === "no" ? "unknown" : coverage.challengeable, user, now);
    db.exec("RELEASE review_application_write");
  } catch (error) {
    db.exec("ROLLBACK TO review_application_write; RELEASE review_application_write");
    throw error;
  }
  if (values.get("return_to_register") === "yes") {
    res.writeHead(303, { location: `/review-applications/page?case=${encodeURIComponent(reference)}` }); res.end();
  } else json(res, prior ? 200 : 201, { id, case: reference, status, outcome });
  return true;
}

export function workspaceDisputes(db: DatabaseSync, asOf: string) {
  const cases = db.prepare(`SELECT case_reference FROM review_application_events WHERE recorded_at <= ?
    UNION SELECT case_reference FROM review_application_coverage_events WHERE recorded_at <= ?`).all(asOf, asOf)
    .map((row) => String(row.case_reference));
  return { asOf, ...disputeSummary(cases, reviewRegisterSnapshot(db, cases, asOf)),
    populationBasis: "cases with register activity or coverage declarations; other workspace cases are not assessed" };
}
