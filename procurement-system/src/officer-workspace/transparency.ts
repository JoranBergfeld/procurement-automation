import { createHash, randomUUID } from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";
import type { DatabaseSync } from "node:sqlite";
import { authorization, gatewayMember, supplierIdentity, xroadAuthorization } from "./access.ts";

type Row = Record<string, any>;
const amber = "org-amber-pine";
const silver = "org-silver-birch";
const aEvents = [
  { id: "submission-a", status: "completed", source: "platform-observed", actor: "supplier-a-representative", time: "2026-01-01T10:00:00Z" },
  { id: "communication-a", status: "pending", source: "supplier-reported", actor: "supplier-a-agent", time: "2026-01-01T11:00:00Z" },
  { id: "action-a", status: "failed", source: "platform-observed", actor: "supplier-a-agent", time: "2026-01-01T12:00:00Z", reason: "synthetic permitted reason" },
  { id: "government-a", status: "completed", source: "platform-observed", actor: "procurement officer", time: "2026-01-01T13:00:00Z" },
  { id: "original-a", value: "original", time: "2026-01-02T10:00:00Z" },
  { id: "correction-a", corrects: "original-a", value: "corrected", time: "2026-01-03T10:00:00Z" },
];
const aContent = "TRANS001-A-RECORD-73c1";
const aDigest = "342558c3a02e5b06698b01004db75a5bd23dd7592932fe5fe96f43c77bc44933";
const aAsOf = "2026-01-03T12:00:00Z";
const tAsOf = "2026-02-02T12:00:00Z";
const tParties = [
  { party: "supplier-a", organisation: amber, name: "Fictional Supplier Aspen", identifier: "A-TENDER-IDENTIFIER-91d4", content: "TRANS002-A-PRIVATE-91d4" },
  { party: "supplier-b", organisation: silver, name: "Fictional Supplier Birch", identifier: "B-TENDER-IDENTIFIER-c602", content: "TRANS002-B-PRIVATE-c602" },
];
const tClarification = { id: "shared-clarification", source: "platform-observed", actor: "procurement officer",
  time: "2026-02-01T10:00:00Z", question: "Synthetic shared question", answer: "Synthetic shared answer" };

// Fictional back-office identities of this slice. They sign in through access_people; their kinds grant nothing
// elsewhere in the product, and no organisation administrator exists who could assign them anything.
const authority = "org-procurement-authority";
const supervisor = "supervisor-trans";
const staff: Record<string, string> = {
  "scoped-reviewer": "reviewer", "reviewer-trans-c": "reviewer",
  "auditor-trans-a": "auditor", "auditor-trans-t": "auditor", [supervisor]: "records-supervisor",
};
const protectedEvidence: Record<string, { reviewers: string[]; evidence: string; content: string }> = {
  "case-a": { reviewers: ["reviewer-trans-a", "scoped-reviewer"], evidence: "case-a-evidence", content: "Synthetic protected case A evidence" },
  "case-c": { reviewers: ["reviewer-trans-c"], evidence: "case-c-evidence", content: "Synthetic protected case C evidence TRANS001-C-PROTECTED-8f52" },
  "case-t": { reviewers: ["reviewer-trans-t"], evidence: "case-t-evidence", content: "Synthetic protected case T evidence" },
};
const auditors: Record<string, string[]> = { "auditor-trans-a": ["case-a", "case-c"], "auditor-trans-t": ["case-t"] };
const reviewDays = 5;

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
  `);
  const columns = db.prepare("PRAGMA table_info(transparency_escalations)").all() as Row[];
  if (!columns.some(column => column.name === "disclosure_before_decision")) {
    db.exec("ALTER TABLE transparency_escalations ADD COLUMN disclosure_before_decision INTEGER");
  }
  if (!columns.some(column => column.name === "requested_policy")) {
    db.exec("ALTER TABLE transparency_escalations ADD COLUMN requested_policy TEXT");
  }
}

/** Seeds this slice's synthetic memberships, staff and review request once, so a minimal partition stays empty. */
export function seedTransparencyFixtures(db: DatabaseSync): void {
  const member = db.prepare("INSERT OR IGNORE INTO offer_supplier_memberships VALUES (?, ?)");
  member.run("case-a", amber);
  member.run("case-t", amber);
  member.run("case-t", silver);
  const person = db.prepare("INSERT OR IGNORE INTO access_people VALUES (?, ?, ?)");
  for (const [identity, kind] of Object.entries(staff)) person.run(identity, authority, kind);
  // The synthetic review request for case A is raised when the workspace is seeded; its deadline applies to delivery.
  const requested = new Date();
  db.prepare("INSERT OR IGNORE INTO transparency_review_requests VALUES (?, ?, ?, ?, ?)").run("review-request", "case-a",
    requested.toISOString(), new Date(requested.getTime() + reviewDays * 86_400_000).toISOString(), "delayed");
}

const validAsOf = (value: string): boolean =>
  /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,3})?Z$/.test(value) && Date.parse(value) <= Date.now();
const until = (time: unknown, asOf: string): boolean => Date.parse(String(time)) <= Date.parse(asOf);

/** When the latest of the given entries was recorded; null when there is none. */
const latest = (times: unknown[]): string | null => times.map(String).sort((a, b) => Date.parse(a) - Date.parse(b)).at(-1) ?? null;

/**
 * The supplier's scoped record, now or as it stood at `at`. A record read at an earlier instant states its own
 * as-of (the fixture's as-of, or when its latest included entry was recorded), never the instant that was asked for.
 */
function record(db: DatabaseSync, caseId: string, org: string, at?: string): Row {
  if (caseId === "case-a") {
    const partial = !!at && Date.parse(at) < Date.parse(aAsOf);
    // The manifest covers the whole fixed fixture only; a partial snapshot stays unverified.
    const verified = !partial && createHash("sha256").update(JSON.stringify({ events: aEvents, content: aContent })).digest("hex") === aDigest;
    return {
      scope: "case-a/supplier-a", as_of: partial ? latest(aEvents.filter((event) => until(event.time, at!)).map((event) => event.time)) : aAsOf,
      integrity: verified ? "verified" : "unknown", completeness: verified ? "complete" : "unknown",
      completeness_scope: "case-a/supplier-a", verification_basis: "synthetic-fixed-fixture-manifest",
      events: partial ? aEvents.filter((event) => until(event.time, at!)) : aEvents, content: aContent,
    };
  }
  if (caseId === "case-t") {
    const own = tParties.find((item) => item.organisation === org) ?? tParties[1];
    const disclosures = (own.organisation === amber
      ? db.prepare("SELECT policy, created_at FROM transparency_disclosures WHERE case_id = ? AND recipient = ? ORDER BY created_at, id").all(caseId, org) as Row[]
      : []).filter((item) => !at || until(item.created_at, at));
    const partial = !!at && Date.parse(at) < Date.parse(tAsOf);
    return {
      scope: `case-t/${own.party}`,
      as_of: disclosures.length ? (at ? latest(disclosures.map((item) => item.created_at)) : new Date().toISOString())
        : partial ? latest([tClarification].filter((event) => until(event.time, at!)).map((event) => event.time)) : tAsOf,
      integrity: "unknown", completeness: "unknown",
      record: { name: own.name, identifier: own.identifier, content: own.content },
      events: [tClarification].filter((event) => !at || until(event.time, at)),
      disclosures: disclosures.map((item) => ({ policy: item.policy, time: item.created_at, name: "Fictional Supplier Birch" })),
    };
  }
  const asOf = at ?? new Date().toISOString();
  const submissions = db.prepare(`SELECT action_id, actor_id, status, reason, created_at, action_kind, offer_version
    FROM offer_submissions WHERE tender_id = ? AND supplier_org = ? AND created_at <= ?`).all(caseId, org, asOf) as Row[];
  const questions = db.prepare(`SELECT id, actor, text, created_at FROM supplier_questions
    WHERE case_reference = ? AND organisation = ? AND created_at <= ?`).all(caseId, org, asOf) as Row[];
  const clarifications = db.prepare(`SELECT c.id, c.text, c.created_at FROM common_clarifications c
    JOIN clarification_recipients r ON r.clarification_id = c.id
    WHERE c.case_reference = ? AND r.organisation = ? AND c.created_at <= ?`).all(caseId, org, asOf) as Row[];
  const events = [
    ...submissions.map((r) => ({ id: r.action_id, actor: r.actor_id, status: r.status, source: "platform-observed", time: r.created_at, action: r.action_kind, offer_version: r.offer_version })),
    ...questions.map((r) => ({ id: r.id, actor: r.actor, source: "supplier-reported", time: r.created_at, text: r.text })),
    ...clarifications.map((r) => ({ id: r.id, actor: "procurement officer", source: "platform-observed", time: r.created_at, text: r.text })),
  ].sort((a, b) => String(a.time).localeCompare(String(b.time)) || String(a.id).localeCompare(String(b.id)));
  return { scope: `${caseId}/${org}`, as_of: at ? latest(events.map((event) => event.time)) : asOf, integrity: "unknown", completeness: "unknown", events };
}

const escalationRow = (r: Row): Row =>
  ({ ...r, disclosure_before_decision: r.disclosure_before_decision === null ? null : !!r.disclosure_before_decision });

// Everything this slice served or refused for one case, for the case's scoped auditor: the bodies sent to supplier
// identities per channel, protected-evidence requests, the review request and what was disclosed under which rule.
function trace(db: DatabaseSync, caseId: string, user: string): Row {
  const request = db.prepare("SELECT id, requested_at, deadline, analytics FROM transparency_review_requests WHERE case_id = ?").get(caseId) as Row | undefined;
  const requests = db.prepare("SELECT id, actor, http_status, outcome, body, created_at FROM transparency_evidence_requests WHERE case_id = ? ORDER BY id").all(caseId) as Row[];
  return {
    case: caseId, exported_by: user, exported_at: new Date().toISOString(),
    participants: caseId === "case-t" ? tParties.map(({ content: _content, ...party }) => party)
      : (db.prepare("SELECT supplier_org FROM offer_supplier_memberships WHERE tender_id = ? ORDER BY supplier_org").all(caseId) as Row[])
        .map((item) => ({ organisation: item.supplier_org })),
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
    disclosures: (db.prepare("SELECT recipient, policy, basis, actor, created_at FROM transparency_disclosures WHERE case_id = ? ORDER BY created_at, id").all(caseId) as Row[])
      .map((item) => ({ recipient: tParties.find((party) => party.organisation === item.recipient)?.party ?? null, recipient_organisation: item.recipient,
        disclosed_fields: { name: "Fictional Supplier Birch" }, policy: item.policy, basis: item.basis, actor: item.actor, time: item.created_at })),
    escalations: (db.prepare(`SELECT status, responsible_role, raised_by, requested_policy, created_at, disclosure_before_decision
      FROM transparency_escalations WHERE case_id = ? ORDER BY created_at, id`).all(caseId) as Row[]).map(escalationRow),
  };
}

export async function handleTransparency(db: DatabaseSync, req: IncomingMessage, res: ServerResponse, url: URL, user: string): Promise<boolean> {
  const supplier = /^\/supplier\/cases\/([A-Za-z0-9-]+)\/(record(?:\/download)?|timeline)$/.exec(url.pathname);
  const gateway = /^\/gateway\/v1\/cases\/([A-Za-z0-9-]+)\/record$/.exec(url.pathname);
  if (supplier || gateway) {
    const caseId = (supplier ?? gateway)![1];
    const person = supplierIdentity(db, user);
    const header = req.headers["x-mock-xroad-token"];
    const member = typeof header === "string" ? gatewayMember(header) : undefined;
    const org = person?.organisation;
    const at = url.searchParams.get("as_of");
    const allowed = org && db.prepare("SELECT 1 FROM offer_supplier_memberships WHERE tender_id = ? AND supplier_org = ?").get(caseId, org) &&
      (!url.searchParams.has("supplier") || url.searchParams.get("supplier") === org) &&
      (supplier ? person?.kind === "representative" && authorization(db, user, caseId, "view-timeline") === "allowed"
        : !!member && xroadAuthorization(db, user, caseId, member, "view-timeline"));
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
    if (!auditors[user]?.includes(exported[1])) json(res, 403, { status: "denied" });
    else if (req.method !== "GET") json(res, 405, { status: "method-not-allowed" });
    else json(res, 200, trace(db, exported[1], user));
    return true;
  }
  const audit = /^\/audit\/transparency\/([A-Za-z0-9-]+)$/.exec(url.pathname);
  if (audit) {
    const caseId = audit[1];
    const item = protectedEvidence[caseId];
    let status = 200;
    let body: unknown;
    if (!item?.reviewers.includes(user)) { status = 403; body = { status: "denied" }; }
    else if (req.method !== "GET") { status = 405; body = { status: "method-not-allowed" }; }
    else {
      const request = db.prepare("SELECT id, deadline, analytics FROM transparency_review_requests WHERE case_id = ?").get(caseId) as Row | undefined;
      body = {
        case: caseId, retrieved_by: user, source: "authoritative-protected-record",
        evidence: item.evidence, protected_content: item.content,
        review_request: request ? { id: request.id, deadline: request.deadline, analytics: request.analytics } : null,
        delivery: "recorded-on-retrieval", external_tenant_access: false,
        disclosures: (db.prepare("SELECT recipient, policy, basis, actor, created_at FROM transparency_disclosures WHERE case_id = ? ORDER BY created_at, id")
          .all(caseId) as Row[]).map(r => ({ ...r, disclosed_fields: { name: "Fictional Supplier Birch" } })),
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
    if (user !== supervisor) json(res, 403, { status: "denied" });
    else if (req.method !== "GET") json(res, 405, { status: "method-not-allowed" });
    else json(res, 200, { case: decisions[1], requests: (db.prepare(`SELECT created_at, actor, outcome FROM transparency_evidence_requests
      WHERE case_id = ? ORDER BY id`).all(decisions[1]) as Row[]).map((item) => ({ time: item.created_at, actor: item.actor, outcome: item.outcome })) });
    return true;
  }
  if (url.pathname === "/officer/transparency/case-t/disclosure") {
    if (user !== "disclosure-officer" && !(user === supervisor && req.method === "GET")) json(res, 403, { status: "denied" });
    else if (req.method === "GET") {
      json(res, 200, { escalations: (db.prepare(`SELECT id, status, responsible_role, raised_by, requested_policy, created_at, disclosure_before_decision
        FROM transparency_escalations WHERE case_id = 'case-t' ORDER BY created_at, id`).all() as Row[]).map(escalationRow) });
    } else if (req.method !== "POST") json(res, 405, { status: "method-not-allowed" });
    else {
      const policy = (await form(req)).get("policy");
      const time = new Date().toISOString();
      if (policy !== "synthetic-disclosure-v1") {
        // Only a disclosure made under this request's own policy input counts as preceding its decision; a
        // disclosure under a separately approved rule is unrelated to the escalated request.
        const alreadyDisclosed = !!db.prepare("SELECT 1 FROM transparency_disclosures WHERE case_id = ? AND recipient = ? AND policy = ?").get("case-t", amber, policy ?? "");
        db.prepare(`INSERT INTO transparency_escalations
          (id, case_id, status, responsible_role, raised_by, created_at, disclosure_before_decision, requested_policy) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`)
          .run(randomUUID(), "case-t", "escalated", "disclosure-officer", user, time, Number(alreadyDisclosed), policy ?? "");
        json(res, 409, { status: "escalated", responsible_role: "disclosure-officer", disclosure_before_decision: alreadyDisclosed });
      } else {
        db.prepare("INSERT INTO transparency_disclosures VALUES (?, ?, ?, ?, ?, ?, ?)")
          .run(randomUUID(), "case-t", amber, policy, "synthetic test rule: disclose fictional name only", user, time);
        json(res, 201, { status: "disclosed", policy });
      }
    }
    return true;
  }
  return false;
}
