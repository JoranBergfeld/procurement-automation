import { createHash, randomUUID } from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";
import type { DatabaseSync } from "node:sqlite";
import { assignedEntraCaseRole } from "../identity/accounts.ts";
import {
  authorization, gatewayMember, partitionedSupplierIdentity, supplierIdentity, xroadAuthorization,
  type PartitionedSupplierAccess,
} from "./access.ts";

type Row = Record<string, any>;
type PartitionedTransparencyAccess = PartitionedSupplierAccess & { recipientOrganisations?: readonly string[] };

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

export function initTransparency(db: DatabaseSync): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS audit_transparency_publications (
      run_id TEXT PRIMARY KEY REFERENCES agent_runs(run_id), case_reference TEXT NOT NULL REFERENCES cases(reference),
      published_by TEXT NOT NULL, published_at TEXT NOT NULL, output_json TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS transparency_disclosures (
      id TEXT PRIMARY KEY, case_id TEXT NOT NULL, recipient TEXT NOT NULL,
      policy TEXT NOT NULL, basis TEXT NOT NULL, actor TEXT NOT NULL, created_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS transparency_escalations (
      id TEXT PRIMARY KEY, case_id TEXT NOT NULL, status TEXT NOT NULL,
      responsible_role TEXT NOT NULL, raised_by TEXT NOT NULL, created_at TEXT NOT NULL,
      disclosure_before_decision INTEGER NOT NULL, requested_policy TEXT
    );
    CREATE TABLE IF NOT EXISTS transparency_deliveries (
      id INTEGER PRIMARY KEY, case_id TEXT NOT NULL, organisation TEXT NOT NULL, actor TEXT NOT NULL, actor_kind TEXT NOT NULL,
      channel TEXT NOT NULL, requested_supplier TEXT, http_status INTEGER NOT NULL, outcome TEXT NOT NULL,
      disclosures_in_force INTEGER NOT NULL, body TEXT NOT NULL, created_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS transparency_evidence_requests (
      id INTEGER PRIMARY KEY, case_id TEXT NOT NULL, actor TEXT NOT NULL, http_status INTEGER NOT NULL,
      outcome TEXT NOT NULL, body TEXT NOT NULL, created_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS transparency_review_requests (
      id TEXT PRIMARY KEY, case_id TEXT NOT NULL, requested_at TEXT NOT NULL, deadline TEXT NOT NULL, analytics TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS transparency_assignments (
      case_id TEXT NOT NULL, subject TEXT NOT NULL, role TEXT NOT NULL, status TEXT NOT NULL,
      PRIMARY KEY (case_id, subject, role)
    );
    CREATE TABLE IF NOT EXISTS transparency_protected_evidence (
      case_id TEXT PRIMARY KEY, evidence TEXT NOT NULL, content TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS transparency_participants (
      case_id TEXT NOT NULL, organisation TEXT NOT NULL, party TEXT NOT NULL, name TEXT NOT NULL, identifier TEXT NOT NULL,
      PRIMARY KEY (case_id, organisation)
    );
    CREATE TABLE IF NOT EXISTS transparency_supplier_records (
      case_id TEXT NOT NULL, organisation TEXT NOT NULL, scope TEXT NOT NULL, as_of TEXT NOT NULL,
      events_json TEXT NOT NULL, record_json TEXT, content TEXT, integrity_sha256 TEXT, verification_basis TEXT,
      completeness_assertion TEXT NOT NULL DEFAULT 'unknown' CHECK (completeness_assertion IN ('complete', 'unknown')),
      PRIMARY KEY (case_id, organisation)
    );
    CREATE TABLE IF NOT EXISTS transparency_disclosure_policies (
      case_id TEXT NOT NULL, policy TEXT NOT NULL, recipient TEXT NOT NULL, disclosed_fields_json TEXT NOT NULL,
      basis TEXT NOT NULL, status TEXT NOT NULL, PRIMARY KEY (case_id, policy)
    );
  `);
  const columns = db.prepare("PRAGMA table_info(transparency_escalations)").all() as Row[];
  if (!columns.some(column => column.name === "disclosure_before_decision")) {
    db.exec("ALTER TABLE transparency_escalations ADD COLUMN disclosure_before_decision INTEGER");
  }
  if (!columns.some(column => column.name === "requested_policy")) {
    db.exec("ALTER TABLE transparency_escalations ADD COLUMN requested_policy TEXT");
  }
  if (!(db.prepare("PRAGMA table_info(transparency_disclosures)").all() as Row[]).some(column => column.name === "disclosed_fields_json")) {
    db.exec("ALTER TABLE transparency_disclosures ADD COLUMN disclosed_fields_json TEXT");
  }
  if (!(db.prepare("PRAGMA table_info(transparency_supplier_records)").all() as Row[]).some(column => column.name === "completeness_assertion")) {
    db.exec("ALTER TABLE transparency_supplier_records ADD COLUMN completeness_assertion TEXT NOT NULL DEFAULT 'unknown'");
  }
}

const assigned = (db: DatabaseSync, caseId: string, user: string, role: string): boolean =>
  !!db.prepare("SELECT 1 FROM transparency_assignments WHERE case_id = ? AND subject = ? AND role = ? AND status = 'active'")
    .get(caseId, user, role);
const disclosedFields = (row: Row): unknown => row.disclosed_fields_json ? JSON.parse(String(row.disclosed_fields_json)) : null;

const validAsOf = (value: string): boolean =>
  /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,3})?Z$/.test(value) && Date.parse(value) <= Date.now();
const until = (time: unknown, asOf: string): boolean => Date.parse(String(time)) <= Date.parse(asOf);

/** When the latest of the given entries was recorded; null when there is none. */
const latest = (times: unknown[]): string | null => times.map(String).sort((a, b) => Date.parse(a) - Date.parse(b)).at(-1) ?? null;

function operationalEvents(db: DatabaseSync, caseId: string, org: string, asOf: string): Row[] {
  const submissions = db.prepare(`SELECT action_id, actor_id, status, reason, created_at, action_kind, offer_version
    FROM offer_submissions WHERE tender_id = ? AND supplier_org = ?`).all(caseId, org) as Row[];
  const questions = db.prepare(`SELECT id, actor, text, created_at FROM supplier_questions
    WHERE case_reference = ? AND organisation = ?`).all(caseId, org) as Row[];
  const clarifications = db.prepare(`SELECT c.id, c.text, c.created_at FROM common_clarifications c
    JOIN clarification_recipients r ON r.clarification_id = c.id
    WHERE c.case_reference = ? AND r.organisation = ?`).all(caseId, org) as Row[];
  return [
    ...submissions.map((r) => ({ id: r.action_id, actor: r.actor_id, status: r.status, source: "platform-observed", time: r.created_at, action: r.action_kind, offer_version: r.offer_version })),
    ...questions.map((r) => ({ id: r.id, actor: r.actor, source: "supplier-reported", time: r.created_at, text: r.text })),
    ...clarifications.map((r) => ({ id: r.id, actor: "procurement officer", source: "platform-observed", time: r.created_at, text: r.text })),
  ].filter((event) => until(event.time, asOf));
}

const eventKey = (event: Row): string => JSON.stringify([event.id, event.source, event.actor, event.time]);
const orderEvents = (events: Row[]): Row[] =>
  events.sort((a, b) => String(a.time).localeCompare(String(b.time)) || String(a.id).localeCompare(String(b.id)));

/**
 * The supplier's scoped record, now or as it stood at `at`. A record read at an earlier instant states its own
 * as-of (the stored snapshot's as-of, or when its latest included entry was recorded), never the instant requested.
 */
function record(db: DatabaseSync, caseId: string, org: string, at?: string): Row {
  const asOf = at ?? new Date().toISOString();
  const live = operationalEvents(db, caseId, org, asOf);
  const disclosures = (db.prepare(`SELECT policy, created_at, disclosed_fields_json FROM transparency_disclosures
    WHERE case_id = ? AND recipient = ? ORDER BY created_at, id`).all(caseId, org) as Row[])
    .filter((item) => until(item.created_at, asOf));
  const disclosureRecords = disclosures.map((item) => ({
    ...(disclosedFields(item) as Record<string, unknown> | null ?? {}), policy: item.policy, time: item.created_at,
  }));
  const snapshot = db.prepare("SELECT * FROM transparency_supplier_records WHERE case_id = ? AND organisation = ?").get(caseId, org) as Row | undefined;
  if (snapshot) {
    const allEvents = JSON.parse(String(snapshot.events_json)) as Row[];
    const snapshotKeys = new Set(allEvents.map(eventKey));
    const additional = live.filter((event) => !snapshotKeys.has(eventKey(event)));
    const events = orderEvents([...allEvents.filter((event) => !at || until(event.time, at)), ...additional]);
    const partial = !!at && Date.parse(at) < Date.parse(snapshot.as_of);
    const storedRecord = snapshot.record_json ? JSON.parse(String(snapshot.record_json)) : null;
    const digest = createHash("sha256").update(JSON.stringify({
      case_id: caseId, organisation: org, scope: snapshot.scope, as_of: snapshot.as_of,
      events: allEvents, record: storedRecord, content: snapshot.content,
      completeness: snapshot.completeness_assertion, verification_basis: snapshot.verification_basis,
    })).digest("hex");
    const verified = !partial && !additional.length && !disclosures.length &&
      !!snapshot.integrity_sha256 && digest === snapshot.integrity_sha256;
    const recordAsOf = partial ? latest([...events.map((event) => event.time), ...disclosures.map((item) => item.created_at)])
      : latest([snapshot.as_of, ...additional.map((event) => event.time), ...disclosures.map((item) => item.created_at)]);
    return {
      scope: snapshot.scope, as_of: recordAsOf, integrity: verified ? "verified" : "unknown",
      completeness: verified && snapshot.completeness_assertion === "complete" ? "complete" : "unknown",
      ...(snapshot.verification_basis ? { completeness_scope: snapshot.scope, verification_basis: snapshot.verification_basis } : {}),
      ...(!partial && storedRecord ? { record: storedRecord } : {}),
      events,
      ...(!partial && snapshot.content !== null ? { content: snapshot.content } : {}),
      ...(snapshot.record_json || disclosureRecords.length ? { disclosures: disclosureRecords } : {}),
    };
  }
  const events = orderEvents(live);
  return { scope: `${caseId}/${org}`,
    as_of: at ? latest([...events.map((event) => event.time), ...disclosures.map((item) => item.created_at)]) : asOf,
    integrity: "unknown", completeness: "unknown", events, ...(disclosureRecords.length ? { disclosures: disclosureRecords } : {}) };
}

const escalationRow = (r: Row): Row =>
  ({ ...r, disclosure_before_decision: r.disclosure_before_decision === null ? null : !!r.disclosure_before_decision });

// Everything this slice served or refused for one case, for the case's scoped auditor: the bodies sent to supplier
// identities per channel, protected-evidence requests, the review request and what was disclosed under which rule.
function trace(db: DatabaseSync, caseId: string, user: string, access?: PartitionedTransparencyAccess): Row {
  const request = db.prepare("SELECT id, requested_at, deadline, analytics FROM transparency_review_requests WHERE case_id = ?").get(caseId) as Row | undefined;
  const requests = db.prepare("SELECT id, actor, http_status, outcome, body, created_at FROM transparency_evidence_requests WHERE case_id = ? ORDER BY id").all(caseId) as Row[];
  if (access && !access.recipientOrganisations) throw new Error("Missing shared transparency membership snapshot");
  const participants = access
    ? access.recipientOrganisations!.map((organisation) => ({ organisation }))
    : (() => {
      const recorded = db.prepare("SELECT party, organisation, name, identifier FROM transparency_participants WHERE case_id = ? ORDER BY party")
        .all(caseId) as Row[];
      return recorded.length ? recorded
        : (db.prepare("SELECT supplier_org FROM offer_supplier_memberships WHERE tender_id = ? ORDER BY supplier_org").all(caseId) as Row[])
          .map((item) => ({ organisation: item.supplier_org }));
    })();
  return {
    case: caseId, exported_by: user, exported_at: new Date().toISOString(),
    participants,
    supplier_deliveries: (db.prepare(`SELECT id, organisation, actor, actor_kind, channel, requested_supplier, http_status, outcome,
      disclosures_in_force, body, created_at FROM transparency_deliveries WHERE case_id = ? ORDER BY id`).all(caseId) as Row[])
      .map(({ id, created_at, ...item }, index) => ({ sequence: index + 1, time: created_at, ...item })),
    evidence_requests: requests.map((item, index) => ({ sequence: index + 1, time: item.created_at, actor: item.actor,
      http_status: item.http_status, outcome: item.outcome, body: item.body })),
    review_request: request ? { id: request.id, requested_at: request.requested_at, deadline: request.deadline, analytics: request.analytics } : null,
    review_deliveries: requests.filter((item) => item.outcome === "delivered").map((item) => {
      const served = JSON.parse(String(item.body));
      return {
        case: served.case, retrieved_by: served.retrieved_by, source: served.source, evidence: served.evidence,
        delivered_at: item.created_at, deadline: request?.deadline ?? null,
        delivered_by_deadline: request ? Date.parse(String(item.created_at)) <= Date.parse(String(request.deadline)) : null,
        external_tenant_access: served.external_tenant_access,
      };
    }),
    disclosures: (db.prepare(`SELECT d.recipient, d.policy, d.basis, d.actor, d.created_at, d.disclosed_fields_json, p.party
      FROM transparency_disclosures d LEFT JOIN transparency_participants p ON p.case_id = d.case_id AND p.organisation = d.recipient
      WHERE d.case_id = ? ORDER BY d.created_at, d.id`).all(caseId) as Row[])
      .map((item) => ({ recipient: item.party ?? null, recipient_organisation: item.recipient,
        disclosed_fields: disclosedFields(item), policy: item.policy, basis: item.basis, actor: item.actor, time: item.created_at })),
    escalations: (db.prepare(`SELECT status, responsible_role, raised_by, requested_policy, created_at, disclosure_before_decision
      FROM transparency_escalations WHERE case_id = ? ORDER BY created_at, id`).all(caseId) as Row[]).map(escalationRow),
  };
}

export async function handleTransparency(
  db: DatabaseSync, req: IncomingMessage, res: ServerResponse, url: URL, user: string, access?: PartitionedTransparencyAccess,
): Promise<boolean> {
  const supplier = /^\/supplier\/cases\/([A-Za-z0-9-]+)\/(record(?:\/download)?|timeline)$/.exec(url.pathname);
  const gateway = /^\/gateway\/v1\/cases\/([A-Za-z0-9-]+)\/record$/.exec(url.pathname);
  if (supplier || gateway) {
    const caseId = (supplier ?? gateway)![1];
    const person = access ? partitionedSupplierIdentity(access, user, caseId) : supplierIdentity(db, user);
    const header = req.headers["x-mock-xroad-token"];
    const member = typeof header === "string" ? gatewayMember(header) : undefined;
    const org = person?.organisation;
    const at = url.searchParams.get("as_of");
    const allowed = org && (!url.searchParams.has("supplier") || url.searchParams.get("supplier") === org) &&
      (access ? !!supplier
        : !!db.prepare("SELECT 1 FROM offer_supplier_memberships WHERE tender_id = ? AND supplier_org = ?").get(caseId, org) &&
          (supplier ? person?.kind === "representative" && authorization(db, user, caseId, "view-timeline") === "allowed"
            : !!member && xroadAuthorization(db, user, caseId, member, "view-timeline")));
    const page = supplier?.[2] === "timeline";
    let status = 200;
    let body: string;
    if (!allowed) { status = 403; body = JSON.stringify({ status: "denied" }); }
    else if (req.method !== "GET") { status = 405; body = JSON.stringify({ status: "method-not-allowed" }); }
    else if (at !== null && !validAsOf(at)) { status = 400; body = JSON.stringify({ status: "invalid-as-of" }); }
    else {
      const result = record(db, caseId, org!, at ?? undefined);
      if (page) {
        const escaped = JSON.stringify(result, null, 2).replace(/[&<>]/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;" })[c]!);
        body = `<!doctype html><html lang="en"><title>Supplier record</title><h1>Supplier record</h1><p>Synthetic local record; verification is scoped as stated.</p><a href="/supplier/cases/${caseId}/record/download">Download JSON</a><pre>${escaped}</pre></html>`;
      } else body = JSON.stringify(result);
    }
    // The delivery log holds what was actually sent, so later disclosure questions are answered from evidence.
    const inForce = org ? Number((db.prepare("SELECT COUNT(*) AS n FROM transparency_disclosures WHERE case_id = ? AND recipient = ?").get(caseId, org) as Row).n) : 0;
    db.prepare(`INSERT INTO transparency_deliveries
      (case_id, organisation, actor, actor_kind, channel, requested_supplier, http_status, outcome, disclosures_in_force, body, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(caseId, org ?? "", user, person?.kind ?? "",
      gateway ? "gateway" : page ? "portal-timeline" : supplier![2] === "record" ? "portal-view" : "portal-download",
      url.searchParams.get("supplier"), status, status === 200 ? "delivered" : status === 403 ? "denied" : "rejected", inForce, body, new Date().toISOString());
    res.writeHead(status, {
      "content-type": status === 200 && page ? "text/html; charset=utf-8" : "application/json; charset=utf-8", "cache-control": "no-store",
      ...(status === 200 && supplier?.[2] === "record/download" ? { "content-disposition": 'attachment; filename="supplier-record.json"' } : {}),
    });
    res.end(body);
    return true;
  }
  const exported = /^\/audit\/transparency\/([A-Za-z0-9-]+)\/trace$/.exec(url.pathname);
  if (exported) {
    const entraAssigned = access ? access.caseReference === exported[1] && access.principal === user &&
      access.role === "Procurement.Auditor" : assignedEntraCaseRole(db, user, exported[1], "Procurement.Auditor");
    if (!(entraAssigned ?? assigned(db, exported[1], user, "auditor"))) json(res, 403, { status: "denied" });
    else if (req.method !== "GET") json(res, 405, { status: "method-not-allowed" });
    else json(res, 200, trace(db, exported[1], user, access));
    return true;
  }
  const audit = /^\/audit\/transparency\/([A-Za-z0-9-]+)$/.exec(url.pathname);
  if (audit) {
    const caseId = audit[1];
    const item = db.prepare("SELECT evidence, content FROM transparency_protected_evidence WHERE case_id = ?").get(caseId) as Row | undefined;
    let status = 200;
    let body: unknown;
    if (!item || !assigned(db, caseId, user, "reviewer")) { status = 403; body = { status: "denied" }; }
    else if (req.method !== "GET") { status = 405; body = { status: "method-not-allowed" }; }
    else {
      const request = db.prepare("SELECT id, deadline, analytics FROM transparency_review_requests WHERE case_id = ?").get(caseId) as Row | undefined;
      body = {
        case: caseId, retrieved_by: user, source: "authoritative-protected-record",
        evidence: item.evidence, protected_content: item.content,
        review_request: request ? { id: request.id, deadline: request.deadline, analytics: request.analytics } : null,
        delivery: "recorded-on-retrieval", external_tenant_access: false,
        disclosures: (db.prepare(`SELECT recipient, policy, basis, actor, created_at, disclosed_fields_json
          FROM transparency_disclosures WHERE case_id = ? ORDER BY created_at, id`).all(caseId) as Row[])
          .map(({ disclosed_fields_json, ...entry }) => ({ ...entry, disclosed_fields: disclosedFields({ disclosed_fields_json }) })),
        escalations: (db.prepare("SELECT status, responsible_role, raised_by, created_at, disclosure_before_decision FROM transparency_escalations WHERE case_id = ? ORDER BY created_at, id").all(caseId) as Row[])
          .map(escalationRow),
      };
    }
    const text = JSON.stringify(body);
    db.prepare("INSERT INTO transparency_evidence_requests (case_id, actor, http_status, outcome, body, created_at) VALUES (?, ?, ?, ?, ?, ?)")
      .run(caseId, user, status, status === 200 ? "delivered" : status === 403 ? "denied" : "rejected", text, new Date().toISOString());
    res.writeHead(status, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" });
    res.end(text);
    return true;
  }
  const decisions = /^\/officer\/transparency\/([A-Za-z0-9-]+)\/evidence-access$/.exec(url.pathname);
  if (decisions) {
    // The officer-side records supervisor sees who asked for a case's protected evidence and the outcome, never the evidence.
    if (!assigned(db, decisions[1], user, "records-supervisor")) json(res, 403, { status: "denied" });
    else if (req.method !== "GET") json(res, 405, { status: "method-not-allowed" });
    else json(res, 200, { case: decisions[1], requests: (db.prepare(`SELECT created_at, actor, outcome FROM transparency_evidence_requests
      WHERE case_id = ? ORDER BY id`).all(decisions[1]) as Row[]).map((item) => ({ time: item.created_at, actor: item.actor, outcome: item.outcome })) });
    return true;
  }
  const disclosure = /^\/officer\/transparency\/([A-Za-z0-9-]+)\/disclosure$/.exec(url.pathname);
  if (disclosure) {
    const caseId = disclosure[1];
    if (!assigned(db, caseId, user, "disclosure-officer") &&
      !(req.method === "GET" && assigned(db, caseId, user, "records-supervisor"))) json(res, 403, { status: "denied" });
    else if (req.method === "GET") {
      json(res, 200, { escalations: (db.prepare(`SELECT id, status, responsible_role, raised_by, requested_policy, created_at, disclosure_before_decision
        FROM transparency_escalations WHERE case_id = ? ORDER BY created_at, id`).all(caseId) as Row[]).map(escalationRow) });
    } else if (req.method !== "POST") json(res, 405, { status: "method-not-allowed" });
    else {
      const policy = (await form(req)).get("policy");
      const time = new Date().toISOString();
      const rule = db.prepare("SELECT recipient, disclosed_fields_json, basis FROM transparency_disclosure_policies WHERE case_id = ? AND policy = ? AND status = 'active'")
        .get(caseId, policy ?? "") as Row | undefined;
      if (!rule) {
        // Only a disclosure made under this request's own policy input counts as preceding its decision; a
        // disclosure under a separately approved rule is unrelated to the escalated request.
        const alreadyDisclosed = !!db.prepare("SELECT 1 FROM transparency_disclosures WHERE case_id = ? AND policy = ?").get(caseId, policy ?? "");
        db.prepare(`INSERT INTO transparency_escalations
          (id, case_id, status, responsible_role, raised_by, created_at, disclosure_before_decision, requested_policy) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`)
          .run(randomUUID(), caseId, "escalated", "disclosure-officer", user, time, Number(alreadyDisclosed), policy ?? "");
        json(res, 409, { status: "escalated", responsible_role: "disclosure-officer", disclosure_before_decision: alreadyDisclosed });
      } else {
        db.prepare(`INSERT INTO transparency_disclosures
          (id, case_id, recipient, policy, basis, actor, created_at, disclosed_fields_json) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`)
          .run(randomUUID(), caseId, rule.recipient, policy, rule.basis, user, time, rule.disclosed_fields_json);
        json(res, 201, { status: "disclosed", policy });
      }
    }
    return true;
  }
  return false;
}
