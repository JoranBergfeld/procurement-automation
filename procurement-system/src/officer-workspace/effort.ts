// Explicit, self-declared active effort. Hours are never derived from timestamps or agent run durations.
import { randomUUID } from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";
import type { DatabaseSync } from "node:sqlite";
import { supplierIdentity } from "./access.ts";
import { kpiFixtureCases, type DeclaredEffort } from "./kpis.ts";

export const effortSource = "explicit self-declared report in the workspace";

export function initEffort(db: DatabaseSync): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS effort_reports (
      id TEXT PRIMARY KEY, case_reference TEXT NOT NULL, subject TEXT NOT NULL,
      hours REAL NOT NULL CHECK (hours >= 0), kind TEXT NOT NULL CHECK (kind IN ('measured', 'stubbed-estimate')),
      activity TEXT NOT NULL, source TEXT NOT NULL, actor TEXT NOT NULL,
      supersedes TEXT REFERENCES effort_reports(id), recorded_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS effort_completeness (
      case_reference TEXT NOT NULL, subject TEXT NOT NULL,
      declared_by TEXT NOT NULL, declared_at TEXT NOT NULL, PRIMARY KEY (case_reference, subject)
    );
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

export async function handleEffort(
  db: DatabaseSync, req: IncomingMessage, res: ServerResponse, url: URL, user: string,
  roles: { officer: boolean; reader: boolean },
): Promise<boolean> {
  if (url.pathname !== "/measurement/effort") return false;
  const person = supplierIdentity(db, user);
  const officer = roles.officer || person?.kind === "officer";
  if (req.method === "GET") {
    if (!officer && !roles.reader) { json(res, 403, { status: "denied" }); return true; }
    const reference = url.searchParams.get("case") ?? "";
    const rows = db.prepare(`SELECT r.*, EXISTS (SELECT 1 FROM effort_reports s WHERE s.supersedes = r.id) AS replaced
      FROM effort_reports r WHERE r.case_reference = ? ORDER BY r.rowid`).all(reference);
    json(res, 200, {
      case: reference, scope: "synthetic-local-only",
      reports: rows.map((r) => ({ id: r.id, subject: r.subject, hours: r.hours, kind: r.kind, activity: r.activity,
        source: r.source, actor: r.actor, supersedes: r.supersedes, recordedAt: r.recorded_at, active: !r.replaced })),
      complete: db.prepare("SELECT subject, declared_by, declared_at FROM effort_completeness WHERE case_reference = ? ORDER BY subject")
        .all(reference).map((c) => ({ subject: c.subject, declaredBy: c.declared_by, declaredAt: c.declared_at })),
    });
    return true;
  }
  if (req.method !== "POST") { json(res, 405, { status: "method-not-allowed" }); return true; }
  const values = await form(req);
  const reference = values.get("case") ?? "", subject = values.get("subject") ?? "";
  const hours = Number(values.get("hours")), kind = values.get("kind") ?? "", activity = values.get("activity")?.trim() ?? "";
  const supersedes = values.get("supersedes") || null;
  // Only the human side that did the work may declare it: officers for the buyer, representatives for their own organisation.
  const allowed = subject === "buyer" ? officer : person?.kind === "representative" && person.organisation === subject;
  if (!allowed) { json(res, 403, { status: "denied" }); return true; }
  if (values.get("hours") === null || values.get("hours")!.trim() === "" || !Number.isFinite(hours) || hours < 0 ||
    !["measured", "stubbed-estimate"].includes(kind) || !activity) {
    json(res, 400, { status: "invalid", reason: "hours >= 0, kind measured|stubbed-estimate and an activity are required" }); return true;
  }
  // Effort is declared against a workspace case or one of the planted KPI measurement fixture cases.
  if (!kpiFixtureCases.has(reference) && !db.prepare("SELECT 1 FROM cases WHERE reference = ?").get(reference)) {
    json(res, 404, { status: "unknown-case" }); return true;
  }
  if (supersedes) {
    const prior = db.prepare("SELECT case_reference, subject FROM effort_reports WHERE id = ?").get(supersedes);
    if (!prior || prior.case_reference !== reference || prior.subject !== subject ||
      db.prepare("SELECT 1 FROM effort_reports WHERE supersedes = ?").get(supersedes)) {
      json(res, 409, { status: "correction-not-permitted" }); return true;
    }
  }
  const id = randomUUID(), now = new Date().toISOString();
  db.prepare(`INSERT INTO effort_reports (id, case_reference, subject, hours, kind, activity, source, actor, supersedes, recorded_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(id, reference, subject, hours, kind, activity, effortSource, user, supersedes, now);
  if (values.get("complete") === "1") {
    db.prepare(`INSERT INTO effort_completeness VALUES (?, ?, ?, ?)
      ON CONFLICT(case_reference, subject) DO NOTHING`).run(reference, subject, user, now);
  }
  json(res, 201, { id, case: reference, subject, hours, kind, recordedAt: now, complete: values.get("complete") === "1" });
  return true;
}

export function declaredEffort(db: DatabaseSync, cases: string[]) {
  const marks = cases.map(() => "?").join(",");
  const reports: DeclaredEffort[] = db.prepare(`SELECT * FROM effort_reports WHERE case_reference IN (${marks}) ORDER BY rowid`).all(...cases)
    .map((r) => ({ id: String(r.id), caseReference: String(r.case_reference), subject: String(r.subject), hours: Number(r.hours),
      kind: r.kind as DeclaredEffort["kind"], source: `${r.source}; activity: ${r.activity}; declared by ${r.actor}`,
      recordedAt: String(r.recorded_at), supersedes: r.supersedes === null ? null : String(r.supersedes) }));
  const complete = db.prepare(`SELECT case_reference, subject, declared_at FROM effort_completeness WHERE case_reference IN (${marks})`).all(...cases)
    .map((c) => ({ caseReference: String(c.case_reference), subject: String(c.subject), declaredAt: String(c.declared_at) }));
  return { reports, complete };
}