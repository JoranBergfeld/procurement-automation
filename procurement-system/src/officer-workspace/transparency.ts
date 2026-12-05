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
  { id: "original-a", value: "original", time: "2026-01-02T10:00:00Z", source: "platform-observed", actor: "procurement officer" },
  { id: "correction-a", corrects: "original-a", value: "corrected", time: "2026-01-03T10:00:00Z", source: "platform-observed", actor: "procurement officer" },
];
const aContent = "TRANS001-A-RECORD-73c1";
const aDigest = "093f8fd9e6409ed5c7ec1a6d373ce1606422bb711e88993c58cd3314c635eb7a";

function json(res: ServerResponse, status: number, body: unknown, download = false): void {
  res.writeHead(status, {
    "content-type": "application/json; charset=utf-8", "cache-control": "no-store",
    ...(download ? { "content-disposition": 'attachment; filename="supplier-record.json"' } : {}),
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
      disclosure_before_decision INTEGER NOT NULL
    );
  `);
  const columns = db.prepare("PRAGMA table_info(transparency_escalations)").all() as Row[];
  if (!columns.some(column => column.name === "disclosure_before_decision")) {
    db.exec("ALTER TABLE transparency_escalations ADD COLUMN disclosure_before_decision INTEGER");
  }
  const member = db.prepare("INSERT OR IGNORE INTO offer_supplier_memberships VALUES (?, ?)");
  member.run("case-a", amber);
  member.run("case-t", amber);
  member.run("case-t", silver);
}

function record(db: DatabaseSync, caseId: string, org: string): Row {
  if (caseId === "case-a") {
    const verified = createHash("sha256").update(JSON.stringify({ events: aEvents, content: aContent })).digest("hex") === aDigest;
    return {
      scope: "case-a/supplier-a", as_of: "2026-01-03T12:00:00Z",
      integrity: verified ? "verified" : "unknown", completeness: verified ? "complete" : "unknown",
      completeness_scope: "case-a/supplier-a", verification_basis: "synthetic-fixed-fixture-manifest", events: aEvents, content: aContent,
    };
  }
  if (caseId === "case-t") {
    const a = org === amber;
    const disclosures = a ? db.prepare("SELECT policy, created_at FROM transparency_disclosures WHERE case_id = ? AND recipient = ? ORDER BY created_at, id")
      .all(caseId, org) as Row[] : [];
    return {
      scope: `case-t/supplier-${a ? "a" : "b"}`,
      as_of: disclosures.length ? new Date().toISOString() : "2026-02-02T12:00:00Z",
      integrity: "unknown", completeness: "unknown",
      record: a
        ? { name: "Fictional Supplier Aspen", identifier: "A-TENDER-IDENTIFIER-91d4", content: "TRANS002-A-PRIVATE-91d4" }
        : { name: "Fictional Supplier Birch", identifier: "B-TENDER-IDENTIFIER-c602", content: "TRANS002-B-PRIVATE-c602" },
      events: [{ id: "shared-clarification", source: "platform-observed", actor: "procurement officer",
        time: "2026-02-01T10:00:00Z", question: "Synthetic shared question", answer: "Synthetic shared answer" }],
      disclosures: disclosures.map((item) => ({ policy: item.policy, time: item.created_at, name: "Fictional Supplier Birch" })),
    };
  }
  const asOf = new Date().toISOString();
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
  return { scope: `${caseId}/${org}`, as_of: asOf, integrity: "unknown", completeness: "unknown", events };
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
    const allowed = org && db.prepare("SELECT 1 FROM offer_supplier_memberships WHERE tender_id = ? AND supplier_org = ?").get(caseId, org) &&
      (!url.searchParams.has("supplier") || url.searchParams.get("supplier") === org) &&
      (supplier ? person?.kind === "representative" && authorization(db, user, caseId, "view-timeline") === "allowed"
        : !!member && xroadAuthorization(db, user, caseId, member, "view-timeline"));
    if (!allowed) json(res, 403, { status: "denied" });
    else if (req.method !== "GET") json(res, 405, { status: "method-not-allowed" });
    else {
      const result = record(db, caseId, org!);
      if (supplier?.[2] === "timeline") {
        const escaped = JSON.stringify(result, null, 2).replace(/[&<>]/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;" })[c]!);
        res.writeHead(200, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" });
        res.end(`<!doctype html><html lang="en"><title>Supplier record</title><h1>Supplier record</h1><p>Synthetic local record; verification is scoped as stated.</p><a href="/supplier/cases/${caseId}/record/download">Download JSON</a><pre>${escaped}</pre></html>`);
      } else json(res, 200, result, supplier?.[2] === "record/download");
    }
    return true;
  }
  const audit = /^\/audit\/transparency\/([A-Za-z0-9-]+)$/.exec(url.pathname);
  if (audit) {
    const caseId = audit[1];
    if (!((caseId === "case-a" && user === "reviewer-trans-a") || (caseId === "case-t" && user === "reviewer-trans-t"))) {
      json(res, 403, { status: "denied" });
    } else if (req.method !== "GET") json(res, 405, { status: "method-not-allowed" });
    else json(res, 200, {
      case: caseId, retrieved_by: user, source: "authoritative-protected-record",
      evidence: caseId === "case-a" ? "case-a-evidence" : "case-t-evidence",
      protected_content: caseId === "case-a" ? "Synthetic protected case A evidence" : "Synthetic protected case T evidence",
      delivery: "not-observed", external_tenant_access: false,
      disclosures: (db.prepare("SELECT recipient, policy, basis, actor, created_at FROM transparency_disclosures WHERE case_id = ? ORDER BY created_at, id")
        .all(caseId) as Row[]).map(r => ({ ...r, disclosed_fields: { name: "Fictional Supplier Birch" } })),
      escalations: (db.prepare("SELECT status, responsible_role, raised_by, created_at, disclosure_before_decision FROM transparency_escalations WHERE case_id = ? ORDER BY created_at, id").all(caseId) as Row[])
        .map(r => ({ ...r, disclosure_before_decision: r.disclosure_before_decision === null ? null : !!r.disclosure_before_decision })),
    });
    return true;
  }
  if (url.pathname === "/officer/transparency/case-t/disclosure") {
    if (user !== "disclosure-officer") json(res, 403, { status: "denied" });
    else if (req.method === "GET") {
      json(res, 200, { escalations: db.prepare(`SELECT id, status, responsible_role, raised_by, created_at, disclosure_before_decision
        FROM transparency_escalations WHERE case_id = 'case-t' ORDER BY created_at, id`).all() });
    } else if (req.method !== "POST") json(res, 405, { status: "method-not-allowed" });
    else {
      const policy = (await form(req)).get("policy");
      const time = new Date().toISOString();
      if (policy !== "synthetic-disclosure-v1") {
        const alreadyDisclosed = !!db.prepare("SELECT 1 FROM transparency_disclosures WHERE case_id = ? AND recipient = ?").get("case-t", amber);
        db.prepare(`INSERT INTO transparency_escalations
          (id, case_id, status, responsible_role, raised_by, created_at, disclosure_before_decision) VALUES (?, ?, ?, ?, ?, ?, ?)`)
          .run(randomUUID(), "case-t", "escalated", "disclosure-officer", user, time, Number(alreadyDisclosed));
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
