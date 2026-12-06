import { createHash, randomUUID } from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";
import type { DatabaseSync } from "node:sqlite";
import type { PartitionedEscalationAccess } from "./escalation.ts";

type Row = Record<string, any>;
type Item = { item_id: string; source: string; supplier_scope: string | null; confidentiality: string; record: Row };

const deadlinePolicy = "synthetic-rhs-review-deadlines-v1";
const disclosurePolicy = "synthetic-review-disclosure-v1";
const manifestVersion = "evidence-manifest-v1";
const sharedScope = "multiple-suppliers";

type PartitionedEvidenceAccess = PartitionedEscalationAccess & { recipientOrganisations?: readonly string[] };
type EvidenceAssignment = { case_id: string; role: "assembler" | "approver" | "auditor" };

function evidenceAssignments(
  db: DatabaseSync, user: string, access?: PartitionedEvidenceAccess,
): EvidenceAssignment[] {
  if (access) {
    if (access.principal !== user) return [];
    const role = access.role === "Procurement.Officer" ? "assembler"
      : access.role === "Procurement.Reviewer" ? "approver"
      : access.role === "Procurement.Auditor" ? "auditor" : undefined;
    return role ? [{ role, case_id: access.caseReference }] : [];
  }
  const person = db.prepare("SELECT role FROM auth_principals WHERE principal = ?").get(user);
  if (!person) return db.prepare("SELECT case_id, role FROM evidence_delivery_assignments WHERE identity = ? AND status = 'active'")
    .all(user) as EvidenceAssignment[];
  const role = person.role === "Procurement.Officer" ? "assembler"
    : person.role === "Procurement.Reviewer" ? "approver"
    : person.role === "Procurement.Auditor" ? "auditor" : undefined;
  if (!role) return [];
  return db.prepare(`SELECT c.case_reference FROM auth_case_assignments c
    JOIN auth_principals p ON p.principal = c.principal AND p.role = c.role
    JOIN auth_accounts a ON a.principal = p.principal AND a.role = p.role
    WHERE c.principal = ? AND c.status = 'active' AND a.status = 'active'`).all(user)
    .map((row) => ({ role, case_id: String(row.case_reference) }));
}

// Working-day terms read from the Public Procurement Act (RHS); see docs/research/review-evidence-delivery.md.
const terms: Record<string, { workingDays: number; basis: string }> = {
  "written-response": { workingDays: 3, basis: "RHS § 194(5)" },
  "additional-evidence": { workingDays: 2, basis: "RHS § 194(9)" },
  "suspension-position": { workingDays: 1, basis: "RHS § 193(3)" },
};

// Authoritative workspace records only. Analytics, KPI projections and model-written summaries are never read.
const sources: { table: string; where: string; key: string[]; scope: (row: Row, db: DatabaseSync, applicant: string) => string | null }[] = [
  { table: "review_procedures", where: "tender_id = ?", key: ["tender_id"], scope: () => null },
  { table: "award_rubrics", where: "tender_id = ?", key: ["tender_id"], scope: () => null },
  { table: "offer_tenders", where: "tender_id = ?", key: ["tender_id"], scope: () => null },
  { table: "offer_versions", where: "tender_id = ?", key: ["supplier_org", "offer_version"], scope: (row) => row.supplier_org },
  { table: "offer_submissions", where: "tender_id = ?", key: ["action_id"], scope: (row) => row.supplier_org },
  {
    table: "offer_submission_evidence", where: "tender_id = ?",
    key: ["action_id", "evidence_id"],
    scope: (row, db) => (db.prepare("SELECT supplier_org FROM offer_submissions WHERE tender_id = ? AND action_id = ?")
      .get(row.tender_id, row.action_id) as Row).supplier_org,
  },
  { table: "offer_reviews", where: "tender_id = ?", key: ["review_id"], scope: (row) => row.supplier_org },
  { table: "supplier_questions", where: "case_reference = ?", key: ["id"], scope: (row) => row.organisation },
  {
    table: "common_clarifications", where: "case_reference = ?", key: ["id"],
    scope: (row, db, applicant) => db.prepare("SELECT 1 FROM clarification_recipients WHERE clarification_id = ? AND organisation = ?")
      .get(row.id, applicant) ? null : sharedScope,
  },
  { table: "award_assessments", where: "tender_id = ?", key: ["assessment_id"], scope: (row) => row.supplier_org },
  { table: "award_comparisons", where: "tender_id = ?", key: ["comparison_id"], scope: () => sharedScope },
  { table: "award_decisions", where: "tender_id = ?", key: ["award_id"], scope: (row) => row.supplier_org },
  {
    table: "award_signatures", where: "award_id IN (SELECT award_id FROM award_decisions WHERE tender_id = ?)", key: ["award_id"],
    scope: (row, db) => (db.prepare("SELECT supplier_org FROM award_decisions WHERE award_id = ?").get(row.award_id) as Row | undefined)?.supplier_org ?? sharedScope,
  },
];

function json(res: ServerResponse, status: number, body: unknown, download?: string): void {
  res.writeHead(status, {
    "content-type": "application/json; charset=utf-8", "cache-control": "no-store",
    ...(download ? { "content-disposition": `attachment; filename="${download}"` } : {}),
  });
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

/** JSON with recursively sorted keys, so a hash does not depend on column or property order. */
export function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  if (value && typeof value === "object") {
    const entries = Object.keys(value).sort().map((key) => `${JSON.stringify(key)}:${canonical((value as Row)[key])}`);
    return `{${entries.join(",")}}`;
  }
  return JSON.stringify(value ?? null);
}
const sha256 = (value: string): string => createHash("sha256").update(value).digest("hex");

export function isEvidenceDate(value: string | null): value is string {
  return !!value && /^\d{4}-\d{2}-\d{2}$/.test(value) && !Number.isNaN(Date.parse(`${value}T00:00:00Z`)) &&
    new Date(`${value}T00:00:00Z`).toISOString().slice(0, 10) === value;
}

function goodFriday(year: number): string {
  // Anonymous Gregorian computus for Easter Sunday, then two days back.
  const a = year % 19, b = Math.floor(year / 100), c = year % 100, d = Math.floor(b / 4), e = b % 4;
  const f = Math.floor((b + 8) / 25), g = Math.floor((b - f + 1) / 3), h = (19 * a + b - d - g + 15) % 30;
  const i = Math.floor(c / 4), k = c % 4, l = (32 + 2 * e + 2 * i - h - k) % 7, m = Math.floor((a + 11 * h + 22 * l) / 451);
  const month = Math.floor((h + l - 7 * m + 114) / 31), day = ((h + l - 7 * m + 114) % 31) + 1;
  return new Date(Date.UTC(year, month - 1, day - 2)).toISOString().slice(0, 10);
}

// Assumed Estonian national and public holidays; unverified against the Public Holidays and Days of National Importance Act.
const fixedHolidays = ["01-01", "02-24", "05-01", "06-23", "06-24", "08-20", "12-24", "12-25", "12-26"];
function isWorkingDay(date: Date): boolean {
  const iso = date.toISOString().slice(0, 10);
  return ![0, 6].includes(date.getUTCDay()) && !fixedHolidays.includes(iso.slice(5)) && iso !== goodFriday(date.getUTCFullYear());
}

/** The term starts the day after receipt and ends on the last counted working day. */
export function addWorkingDays(receivedOn: string, workingDays: number): string {
  const date = new Date(`${receivedOn}T00:00:00Z`);
  for (let counted = 0; counted < workingDays;) {
    date.setUTCDate(date.getUTCDate() + 1);
    if (isWorkingDay(date)) counted++;
  }
  return date.toISOString().slice(0, 10);
}

export function initEvidenceDelivery(db: DatabaseSync): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS evidence_delivery_assignments (
      identity TEXT NOT NULL, case_id TEXT NOT NULL,
      role TEXT NOT NULL CHECK (role IN ('assembler', 'approver', 'auditor')),
      status TEXT NOT NULL CHECK (status IN ('active', 'revoked')),
      PRIMARY KEY (identity, case_id)
    );
    CREATE TABLE IF NOT EXISTS evidence_delivery_requests (
      request_id TEXT PRIMARY KEY, case_id TEXT NOT NULL, applicant_org TEXT NOT NULL, kind TEXT NOT NULL,
      review_reference TEXT NOT NULL, contested_decision TEXT NOT NULL, received_on TEXT NOT NULL,
      due_on TEXT NOT NULL, deadline_basis TEXT NOT NULL, deadline_policy TEXT NOT NULL,
      registered_by TEXT NOT NULL, registered_at TEXT NOT NULL, released_package_id TEXT,
      delivered_on TEXT, channel_reference TEXT, delivery_recorded_by TEXT, delivery_recorded_at TEXT
    );
    CREATE TABLE IF NOT EXISTS evidence_delivery_packages (
      package_id TEXT PRIMARY KEY, request_id TEXT NOT NULL REFERENCES evidence_delivery_requests(request_id),
      manifest_json TEXT NOT NULL, manifest_hash TEXT NOT NULL, items_json TEXT NOT NULL, status TEXT NOT NULL,
      assembled_by TEXT NOT NULL, assembled_at TEXT NOT NULL, decided_by TEXT, decided_at TEXT, decision_note TEXT
    );
    CREATE TABLE IF NOT EXISTS evidence_delivery_events (
      id INTEGER PRIMARY KEY, request_id TEXT NOT NULL, package_id TEXT, actor TEXT NOT NULL, action TEXT NOT NULL,
      manifest_hash TEXT, details_json TEXT NOT NULL, created_at TEXT NOT NULL,
      previous_hash TEXT NOT NULL, event_hash TEXT NOT NULL
    );
    CREATE TRIGGER IF NOT EXISTS evidence_delivery_events_no_update BEFORE UPDATE ON evidence_delivery_events
      BEGIN SELECT RAISE(ABORT, 'evidence delivery events are append-only'); END;
    CREATE TRIGGER IF NOT EXISTS evidence_delivery_events_no_delete BEFORE DELETE ON evidence_delivery_events
      BEGIN SELECT RAISE(ABORT, 'evidence delivery events are append-only'); END;
  `);
}

function eventContent(row: Row): Row {
  return {
    sequence: row.id, request_id: row.request_id, package_id: row.package_id, actor: row.actor, action: row.action,
    manifest_hash: row.manifest_hash, details: JSON.parse(row.details_json), created_at: row.created_at,
    previous_hash: row.previous_hash,
  };
}

/** Appends to the request's hash chain. Details must never carry record content. */
function record(db: DatabaseSync, requestId: string, actor: string, action: string, details: Row = {}, packageId: string | null = null, manifestHash: string | null = null): void {
  const previous = (db.prepare("SELECT event_hash FROM evidence_delivery_events WHERE request_id = ? ORDER BY id DESC LIMIT 1")
    .get(requestId) as Row | undefined)?.event_hash ?? "";
  const id = Number((db.prepare("SELECT COALESCE(MAX(id), 0) + 1 AS next FROM evidence_delivery_events").get() as Row).next);
  const row = {
    id, request_id: requestId, package_id: packageId, actor, action, manifest_hash: manifestHash,
    details_json: JSON.stringify(details), created_at: new Date().toISOString(), previous_hash: previous,
  };
  db.prepare("INSERT INTO evidence_delivery_events VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)")
    .run(id, requestId, packageId, actor, action, manifestHash, row.details_json, row.created_at, previous, sha256(canonical(eventContent(row))));
}

function collect(db: DatabaseSync, caseId: string, applicant: string): Item[] {
  return sources.flatMap((source) => {
    const rows = db.prepare(`SELECT * FROM ${source.table} WHERE ${source.where}`).all(caseId) as Row[];
    return rows.map((row) => {
      const scope = source.scope(row, db, applicant);
      return {
        item_id: `${source.table}:${source.key.map((column) => row[column]).join(":")}`, source: source.table,
        supplier_scope: scope, confidentiality: scope === null ? "procedure-record" : "supplier-confidential", record: row,
      };
    });
  }).sort((a, b) => a.item_id.localeCompare(b.item_id));
}

const itemHashes = (items: Item[]): string => canonical(items.map((item) => [item.item_id, sha256(canonical(item.record))]));
const partyItems = (items: Item[], applicant: string): Item[] =>
  items.filter((item) => item.supplier_scope === null || item.supplier_scope === applicant);

function deadlineState(request: Row, asOf: string): string {
  return (request.delivered_on ?? asOf) <= request.due_on ? "within-deadline" : "overdue";
}

function requestView(db: DatabaseSync, request: Row, asOf: string): Row {
  const packages = db.prepare("SELECT package_id, status, manifest_hash, assembled_by, assembled_at, decided_by, decided_at FROM evidence_delivery_packages WHERE request_id = ? ORDER BY assembled_at, package_id")
    .all(request.request_id) as Row[];
  return {
    request_id: request.request_id, case_id: request.case_id, applicant: request.applicant_org, kind: request.kind,
    review_reference: request.review_reference, contested_decision: request.contested_decision,
    received_on: request.received_on, due_on: request.due_on, deadline_basis: request.deadline_basis,
    deadline_policy: request.deadline_policy, as_of: asOf, deadline_state: deadlineState(request, asOf),
    status: request.delivered_on ? "delivery-recorded" : request.released_package_id ? "released"
      : packages.some((item) => item.status === "awaiting-release-approval") ? "awaiting-release-approval" : "open",
    released_package_id: request.released_package_id, delivered_on: request.delivered_on,
    channel_reference: request.channel_reference, packages,
  };
}

export function caseEvidenceRequests(db: DatabaseSync, reference: string, asOf: string): {
  registeredAt: string; requestId: string; view: Row;
}[] {
  return (db.prepare(`SELECT * FROM evidence_delivery_requests WHERE case_id = ? ORDER BY registered_at, request_id`)
    .all(reference) as Row[]).map((request) => ({
    registeredAt: String(request.registered_at), requestId: String(request.request_id), view: requestView(db, request, asOf),
  }));
}

export function caseHasEvidenceIdentifier(
  db: DatabaseSync, reference: string, kind: "request" | "package", id: string,
): boolean {
  return !!(kind === "request"
    ? db.prepare("SELECT 1 FROM evidence_delivery_requests WHERE request_id = ? AND case_id = ?").get(id, reference)
    : db.prepare(`SELECT 1 FROM evidence_delivery_packages p JOIN evidence_delivery_requests r ON r.request_id = p.request_id
        WHERE p.package_id = ? AND r.case_id = ?`).get(id, reference));
}

export async function handleEvidenceDelivery(
  db: DatabaseSync, req: IncomingMessage, res: ServerResponse, url: URL, user: string, access?: PartitionedEvidenceAccess,
): Promise<boolean> {
  if (url.pathname !== "/evidence-delivery/requests" && !url.pathname.startsWith("/evidence-delivery/")) return false;
  const assignments = evidenceAssignments(db, user, access);
  const requestRoute = /^\/evidence-delivery\/requests\/([0-9a-f-]{36})(?:\/(packages|delivery|audit))?$/.exec(url.pathname);
  const packageRoute = /^\/evidence-delivery\/packages\/([0-9a-f-]{36})\/(decision|export)$/.exec(url.pathname);
  const pack = packageRoute ? db.prepare("SELECT * FROM evidence_delivery_packages WHERE package_id = ?").get(packageRoute[1]) as Row | undefined : undefined;
  const request = requestRoute || pack ? db.prepare("SELECT * FROM evidence_delivery_requests WHERE request_id = ?")
    .get(requestRoute?.[1] ?? pack!.request_id) as Row | undefined : undefined;
  const deny = (reason: string): true => {
    if (request) record(db, request.request_id, user, "access-denied", { path: url.pathname, method: req.method, reason }, pack?.package_id ?? null);
    json(res, 403, { status: "denied" });
    return true;
  };
  if (!assignments.length) return deny("no-evidence-delivery-assignment");
  let assignment = request ? assignments.find((item) => item.case_id === request.case_id) : assignments[0];
  if (request && !assignment) return deny("no-case-assignment");
  const today = new Date().toISOString().slice(0, 10);
  const external = { external_tenant_access: false };

  if (url.pathname === "/evidence-delivery/requests") {
    if (req.method === "GET") {
      const asOf = url.searchParams.get("as_of") ?? today;
      if (!isEvidenceDate(asOf)) { json(res, 400, { status: "invalid-as-of" }); return true; }
      const requestedCase = url.searchParams.get("case");
      if (requestedCase && !assignments.some((item) => item.case_id === requestedCase)) return deny("no-case-assignment");
      const rows = db.prepare("SELECT * FROM evidence_delivery_requests ORDER BY registered_at, request_id").all() as Row[];
      json(res, 200, { ...external, requests: rows.filter((row) => assignments.some((item) => item.case_id === row.case_id) &&
        (!requestedCase || row.case_id === requestedCase)).map((row) => requestView(db, row, asOf)) });
      return true;
    }
    if (req.method !== "POST") { json(res, 405, { status: "method-not-allowed" }); return true; }
    const values = await form(req);
    const caseId = values.get("case") ?? "", applicant = values.get("applicant") ?? "", kind = values.get("kind") ?? "";
    assignment = assignments.find((item) => item.case_id === caseId);
    if (!assignment) return deny("no-case-assignment");
    if (assignment.role !== "assembler") return deny("role-cannot-register");
    const receivedOn = values.get("received_on"), reference = (values.get("review_reference") ?? "").trim();
    const contested = (values.get("contested_decision") ?? "").trim();
    const term = terms[kind];
    const orderedDue = values.get("due_on"), orderedBasis = (values.get("due_basis") ?? "").trim();
    if (access && !access.recipientOrganisations) throw new Error("Missing shared evidence applicant membership snapshot");
    const member = access?.recipientOrganisations ? access.recipientOrganisations.includes(applicant)
      : !!db.prepare("SELECT 1 FROM offer_supplier_memberships WHERE tender_id = ? AND supplier_org = ?").get(caseId, applicant);
    const problem = !member ? "applicant-not-in-case" : !isEvidenceDate(receivedOn) ? "invalid-received-on"
      : !reference || reference.length > 100 || !contested || contested.length > 100 ? "reference-and-contested-decision-required"
      : !term && kind !== "court-request" ? "unsupported-kind"
      // No court term is computed: the ordered date and its basis must be entered by the officer.
      : !term && (!isEvidenceDate(orderedDue) || !orderedBasis || orderedDue < receivedOn) ? "ordered-due-date-and-basis-required"
      : orderedDue !== null && (!isEvidenceDate(orderedDue) || !orderedBasis || orderedDue < receivedOn!) ? "ordered-due-date-and-basis-required" : null;
    if (problem) { json(res, 400, { status: problem }); return true; }
    const id = randomUUID();
    // A date set by the review body or court (for example an extension under RHS § 194(7)) replaces the computed term.
    const dueOn = orderedDue ?? addWorkingDays(receivedOn!, term.workingDays);
    const basis = orderedDue ? orderedBasis.slice(0, 200) : term.basis;
    db.prepare(`INSERT INTO evidence_delivery_requests
      (request_id, case_id, applicant_org, kind, review_reference, contested_decision, received_on, due_on,
       deadline_basis, deadline_policy, registered_by, registered_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
      .run(id, caseId, applicant, kind, reference, contested, receivedOn, dueOn, basis, deadlinePolicy, user, new Date().toISOString());
    record(db, id, user, "request-registered", { case_id: caseId, kind, received_on: receivedOn, due_on: dueOn, deadline_basis: basis });
    json(res, 201, { ...external, ...requestView(db, db.prepare("SELECT * FROM evidence_delivery_requests WHERE request_id = ?").get(id) as Row, today) });
    return true;
  }

  if (!request) { json(res, 404, { status: "not-found" }); return true; }
  if (!assignment) return deny("no-case-assignment");

  if (requestRoute && !requestRoute[2]) {
    if (req.method !== "GET") { json(res, 405, { status: "method-not-allowed" }); return true; }
    json(res, 200, { ...external, ...requestView(db, request, today) });
    return true;
  }

  if (requestRoute?.[2] === "audit") {
    if (assignment.role !== "auditor") return deny("role-cannot-read-audit");
    if (req.method !== "GET") { json(res, 405, { status: "method-not-allowed" }); return true; }
    const rows = db.prepare("SELECT * FROM evidence_delivery_events WHERE request_id = ? ORDER BY id").all(request.request_id) as Row[];
    let previous = "", verified = true;
    const events = rows.map((row) => {
      const content = eventContent(row);
      if (row.previous_hash !== previous || row.event_hash !== sha256(canonical(content))) verified = false;
      previous = row.event_hash;
      return { ...content, event_hash: row.event_hash };
    });
    json(res, 200, { ...external, request_id: request.request_id, chain_verified: verified,
      integrity_scope: "same-application-hash-chain-not-independent", events });
    return true;
  }

  if (requestRoute?.[2] === "packages") {
    if (req.method !== "POST") { json(res, 405, { status: "method-not-allowed" }); return true; }
    if (assignment.role !== "assembler") return deny("role-cannot-assemble");
    if (request.delivered_on) { json(res, 409, { status: "delivery-already-recorded" }); return true; }
    const items = collect(db, request.case_id, request.applicant_org);
    const assembledAt = new Date().toISOString();
    const manifest = {
      manifest_version: manifestVersion, request_id: request.request_id, case_id: request.case_id,
      applicant: request.applicant_org, review_reference: request.review_reference, assembled_by: user, assembled_at: assembledAt,
      source: "authoritative-workspace-records", analytics_used: false, completeness: "unknown",
      covered_sources: sources.map((source) => source.table), redaction_policy: disclosurePolicy,
      hash_algorithm: "sha256-over-key-sorted-json",
      items: items.map(({ record: content, ...item }) => ({ ...item, sha256: sha256(canonical(content)) })),
      renditions: {
        "review-body": { sha256: sha256(canonical(items)) },
        party: { sha256: sha256(canonical(partyItems(items, request.applicant_org))) },
      },
    };
    const id = randomUUID(), manifestHash = sha256(canonical(manifest));
    db.prepare("UPDATE evidence_delivery_packages SET status = 'superseded' WHERE request_id = ? AND status = 'awaiting-release-approval'").run(request.request_id);
    db.prepare(`INSERT INTO evidence_delivery_packages
      (package_id, request_id, manifest_json, manifest_hash, items_json, status, assembled_by, assembled_at)
      VALUES (?, ?, ?, ?, ?, 'awaiting-release-approval', ?, ?)`)
      .run(id, request.request_id, JSON.stringify(manifest), manifestHash, JSON.stringify(items), user, assembledAt);
    record(db, request.request_id, user, "package-assembled", { item_count: items.length, redaction_policy: disclosurePolicy }, id, manifestHash);
    json(res, 201, { ...external, package_id: id, status: "awaiting-release-approval", manifest_hash: manifestHash, manifest });
    return true;
  }

  if (requestRoute?.[2] === "delivery") {
    if (req.method !== "POST") { json(res, 405, { status: "method-not-allowed" }); return true; }
    if (assignment.role !== "assembler") return deny("role-cannot-record-delivery");
    const values = await form(req);
    const deliveredOn = values.get("delivered_on"), channel = (values.get("channel_reference") ?? "").trim();
    if (!request.released_package_id || request.delivered_on) {
      const reason = request.delivered_on ? "delivery-already-recorded" : "no-released-package";
      record(db, request.request_id, user, "delivery-refused", { reason });
      json(res, 409, { status: reason });
      return true;
    }
    // One day of tolerance covers the gap between the server's UTC date and local time.
    const latest = new Date(Date.now() + 86_400_000).toISOString().slice(0, 10);
    if (!isEvidenceDate(deliveredOn) || deliveredOn < request.received_on || deliveredOn > latest || !channel || channel.length > 200) {
      json(res, 400, { status: "delivery-date-and-channel-reference-required" });
      return true;
    }
    db.prepare(`UPDATE evidence_delivery_requests SET delivered_on = ?, channel_reference = ?, delivery_recorded_by = ?,
      delivery_recorded_at = ? WHERE request_id = ?`).run(deliveredOn, channel, user, new Date().toISOString(), request.request_id);
    const timeliness = deliveredOn <= request.due_on ? "within-deadline" : "after-deadline";
    const released = db.prepare("SELECT manifest_hash FROM evidence_delivery_packages WHERE package_id = ?").get(request.released_package_id) as Row;
    record(db, request.request_id, user, "delivery-recorded", { delivered_on: deliveredOn, due_on: request.due_on, timeliness,
      channel_reference: channel, observation: "staff-attested-not-platform-observed" }, request.released_package_id, released.manifest_hash);
    json(res, 201, { ...external, status: "delivery-recorded", delivered_on: deliveredOn, due_on: request.due_on, timeliness,
      delivery_observation: "staff-attested-not-platform-observed" });
    return true;
  }

  if (!pack || !packageRoute) { json(res, 404, { status: "not-found" }); return true; }
  const items = JSON.parse(pack.items_json) as Item[];
  const manifest = JSON.parse(pack.manifest_json) as Row;
  // The stored content must still match its manifest, and the manifest must still match the authoritative records.
  const intact = sha256(canonical(manifest)) === pack.manifest_hash &&
    canonical(manifest.items.map((item: Row) => [item.item_id, item.sha256])) === itemHashes(items);
  const caseBound = items.every((item) => {
    if (!item.record || typeof item.record !== "object") return false;
    if (item.source === "offer_submission_evidence") {
      if (item.record.tender_id !== undefined) return item.record.tender_id === request.case_id;
      return !!db.prepare(`SELECT 1 FROM offer_submission_evidence
        WHERE tender_id = ? AND action_id = ? AND evidence_id = ? AND content_snapshot = ? AND content_sha256 = ?`)
        .get(request.case_id, item.record.action_id, item.record.evidence_id, item.record.content_snapshot, item.record.content_sha256);
    }
    if (["review_procedures", "award_rubrics", "offer_tenders", "offer_versions", "offer_submissions", "offer_reviews",
      "award_assessments", "award_comparisons", "award_decisions"].includes(item.source)) {
      return item.record.tender_id === request.case_id;
    }
    if (item.source === "supplier_questions" || item.source === "common_clarifications") {
      return item.record.case_reference === request.case_id;
    }
    if (item.source === "award_signatures") {
      return !!db.prepare("SELECT 1 FROM award_decisions WHERE award_id = ? AND tender_id = ?")
        .get(item.record.award_id, request.case_id);
    }
    return false;
  });
  const current = itemHashes(collect(db, request.case_id, request.applicant_org)) === itemHashes(items);

  if (packageRoute[2] === "decision") {
    if (req.method !== "POST") { json(res, 405, { status: "method-not-allowed" }); return true; }
    if (assignment.role !== "approver" || pack.assembled_by === user) return deny("release-needs-a-separate-approver");
    const values = await form(req);
    const decision = values.get("decision"), note = (values.get("note") ?? "").trim().slice(0, 500);
    if (decision !== "approved" && decision !== "rejected") { json(res, 400, { status: "invalid-decision" }); return true; }
    const refuse = (status: string): true => {
      record(db, request.request_id, user, "release-refused", { reason: status }, pack.package_id, pack.manifest_hash);
      json(res, 409, { status });
      return true;
    };
    if (pack.status !== "awaiting-release-approval") return refuse("package-not-awaiting-approval");
    if (values.get("manifest_hash") !== pack.manifest_hash) return refuse("manifest-hash-mismatch");
    if (!intact) return refuse("package-integrity-failed");
    if (!caseBound) return refuse("package-crosses-case-boundary");
    if (decision === "approved" && !current) {
      db.prepare("UPDATE evidence_delivery_packages SET status = 'stale' WHERE package_id = ?").run(pack.package_id);
      return refuse("stale-package");
    }
    const status = decision === "approved" ? "released" : "rejected";
    db.prepare("UPDATE evidence_delivery_packages SET status = ?, decided_by = ?, decided_at = ?, decision_note = ? WHERE package_id = ?")
      .run(status, user, new Date().toISOString(), note, pack.package_id);
    if (decision === "approved") {
      db.prepare("UPDATE evidence_delivery_requests SET released_package_id = ? WHERE request_id = ?").run(pack.package_id, request.request_id);
    }
    record(db, request.request_id, user, decision === "approved" ? "release-approved" : "release-rejected", { note }, pack.package_id, pack.manifest_hash);
    json(res, 200, { ...external, package_id: pack.package_id, status, manifest_hash: pack.manifest_hash });
    return true;
  }

  if (req.method !== "GET") { json(res, 405, { status: "method-not-allowed" }); return true; }
  if (assignment.role === "auditor") return deny("role-cannot-export");
  const rendition = url.searchParams.get("rendition");
  if (rendition !== "party" && rendition !== "review-body") { json(res, 400, { status: "unknown-rendition" }); return true; }
  if (pack.status !== "released" || request.released_package_id !== pack.package_id || !intact || !caseBound) {
    const reason = !intact ? "package-integrity-failed" : !caseBound ? "package-crosses-case-boundary" : "package-not-released";
    record(db, request.request_id, user, "export-refused", { rendition, reason }, pack.package_id, pack.manifest_hash);
    json(res, 409, { status: reason });
    return true;
  }
  record(db, request.request_id, user, "package-exported", { rendition }, pack.package_id, pack.manifest_hash);
  const selected = rendition === "party" ? partyItems(items, request.applicant_org) : items;
  const latest = collect(db, request.case_id, request.applicant_org);
  const ids = new Set(selected.map((item) => item.item_id));
  // The party copy gets an extract of the manifest: the full one lists other suppliers' records.
  const { assembled_by: _assembler, items: listed, renditions, ...extract } = manifest;
  json(res, 200, {
    ...external, package_id: pack.package_id, rendition, manifest_hash: pack.manifest_hash,
    ...(rendition === "party" ? { manifest_extract: {
      ...extract, assembled_by_role: "authorised internal staff", rendition_sha256: renditions.party.sha256,
      items: listed.filter((item: Row) => ids.has(item.item_id)),
    } } : { manifest }),
    integrity: { stored_content_matches_manifest: true, basis: "same-application-rehash-not-independent" },
    // Later corrections are not merged into a released package; the difference is only reported, within this rendition's scope.
    source_records_changed_since_assembly: itemHashes(rendition === "party" ? partyItems(latest, request.applicant_org) : latest) !== itemHashes(selected),
    delivery: "outside-the-platform-by-authorised-staff",
    items: selected,
    ...(rendition === "party" ? { withheld: {
      policy: disclosurePolicy,
      basis: "Records outside the applicant's own scope and the common procedure record are withheld (RHS § 110(5), § 46¹(2), § 194(10)).",
      legal_determination: "Whether the Act requires further disclosure to this party has not been determined; an authorised officer must decide with legal advice.",
    } } : {}),
  }, `evidence-${rendition}-${pack.package_id}.json`);
  return true;
}
