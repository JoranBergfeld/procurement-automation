import type { IncomingMessage, ServerResponse } from "node:http";
import type { DatabaseSync } from "node:sqlite";
import type { NoticeContext } from "../eforms/notice-xml.ts";
import { authorization, partitionedSupplierIdentity, supplierIdentity, type PartitionedSupplierAccess } from "./access.ts";

type SmeStatus = "yes" | "no" | "unknown";
type RegisterCheck =
  | { status: "unavailable"; reason: string }
  | { status: "checked"; result: "match" | "mismatch" | "inconclusive"; source: string; method: string; checkedAt: string };
export type BusinessRegisterAdapter = {
  check(organisation: string, declaredStatus: SmeStatus): Promise<RegisterCheck>;
};

const unavailableBusinessRegister: BusinessRegisterAdapter = {
  async check() {
    return { status: "unavailable", reason: "business-register integration is not configured" };
  },
};

export function initProductData(db: DatabaseSync): void {
  db.exec(`CREATE TABLE IF NOT EXISTS supplier_sme_declarations (
    id INTEGER PRIMARY KEY, organisation TEXT NOT NULL,
    status TEXT NOT NULL CHECK (status IN ('yes', 'no', 'unknown')),
    source TEXT NOT NULL, method TEXT NOT NULL, actor TEXT NOT NULL, recorded_at TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS supplier_sme_register_checks (
    id INTEGER PRIMARY KEY, organisation TEXT NOT NULL, declaration_id INTEGER REFERENCES supplier_sme_declarations(id),
    declared_status TEXT NOT NULL, result TEXT NOT NULL, source TEXT NOT NULL, method TEXT NOT NULL,
    checked_at TEXT NOT NULL, actor TEXT NOT NULL, recorded_at TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS response_sme_confirmations (
    tender_id TEXT NOT NULL, organisation TEXT NOT NULL, action_id TEXT NOT NULL,
    status TEXT NOT NULL CHECK (status IN ('yes', 'no', 'unknown')),
    source TEXT NOT NULL, method TEXT NOT NULL, actor TEXT NOT NULL, recorded_at TEXT NOT NULL,
    PRIMARY KEY (tender_id, organisation, action_id)
  );
  CREATE TABLE IF NOT EXISTS buyer_profiles (
    id INTEGER PRIMARY KEY, actor TEXT NOT NULL, organisation TEXT NOT NULL, buyer_type TEXT NOT NULL,
    source TEXT NOT NULL, method TEXT NOT NULL, recorded_at TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS case_measurement_context (
    case_reference TEXT PRIMARY KEY REFERENCES cases(reference), procedure_type TEXT, workflow TEXT NOT NULL,
    unit_type TEXT, buyer_organisation TEXT, buyer_context TEXT NOT NULL, competitive INTEGER,
    provenance_json TEXT NOT NULL, recorded_at TEXT NOT NULL
  )`);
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

export function supplierSme(db: DatabaseSync, organisation: string) {
  const row = db.prepare(`SELECT status, source, method, actor, recorded_at FROM supplier_sme_declarations
    WHERE organisation = ? ORDER BY id DESC LIMIT 1`).get(organisation);
  return { organisation, status: row ? row.status as SmeStatus : "unknown" as const, provenance: row ? {
    source: String(row.source), method: String(row.method), actor: String(row.actor), recordedAt: String(row.recorded_at),
  } : null };
}

function latestRegisterCheck(db: DatabaseSync, organisation: string) {
  const row = db.prepare(`SELECT * FROM supplier_sme_register_checks
    WHERE organisation = ? ORDER BY id DESC LIMIT 1`).get(organisation);
  const current = db.prepare("SELECT id FROM supplier_sme_declarations WHERE organisation = ? ORDER BY id DESC LIMIT 1").get(organisation);
  return row ? { status: "checked", organisation, declaredStatus: row.declared_status, result: row.result,
    source: row.source, method: row.method, checkedAt: row.checked_at, actor: row.actor, recordedAt: row.recorded_at,
    appliesToCurrentDeclaration: row.declaration_id !== null && row.declaration_id === current?.id }
    : { status: "not-checked", organisation };
}

function responseSme(db: DatabaseSync, tender: string, organisation: string, actionId: string) {
  const row = db.prepare(`SELECT status, source, method, actor, recorded_at FROM response_sme_confirmations
    WHERE tender_id = ? AND organisation = ? AND action_id = ?`).get(tender, organisation, actionId);
  return row ? { organisation, case: tender, actionId, status: row.status, provenance: {
    source: row.source, method: row.method, actor: row.actor, recordedAt: row.recorded_at,
  } } : null;
}

export function recordResponseSme(
  db: DatabaseSync, tender: string, organisation: string, actionId: string, status: string, actor: string,
): "recorded" | "same" | "invalid" | "conflict" {
  if (!/^[A-Za-z0-9][A-Za-z0-9-]{2,100}$/.test(actionId) || !["yes", "no", "unknown"].includes(status)) return "invalid";
  const prior = responseSme(db, tender, organisation, actionId);
  if (prior) return prior.status === status && prior.provenance.actor === actor ? "same" : "conflict";
  if (db.prepare("SELECT 1 FROM offer_submissions WHERE tender_id = ? AND action_id = ?").get(tender, actionId)) return "conflict";
  db.prepare(`INSERT INTO response_sme_confirmations
    (tender_id, organisation, action_id, status, source, method, actor, recorded_at)
    VALUES (?, ?, ?, ?, 'supplier-self-declaration', 'response-reconfirmation', ?, ?)`)
    .run(tender, organisation, actionId, status, actor, new Date().toISOString());
  return "recorded";
}

function buyerProfile(db: DatabaseSync, actor: string) {
  const row = db.prepare("SELECT * FROM buyer_profiles WHERE actor = ? ORDER BY id DESC LIMIT 1").get(actor);
  return row ? { organisation: row.organisation, buyerType: row.buyer_type, provenance: {
    source: row.source, method: row.method, actor: row.actor, recordedAt: row.recorded_at,
  } } : null;
}

const procedures: Record<string, { unit: "procedure" | "call-off"; competitive: boolean | null }> = {
  "open-procedure": { unit: "procedure", competitive: true },
  "restricted-procedure": { unit: "procedure", competitive: true },
  "competitive-procedure-with-negotiation": { unit: "procedure", competitive: true },
  "competitive-dialogue": { unit: "procedure", competitive: true },
  "innovation-partnership": { unit: "procedure", competitive: true },
  "simple-procedure": { unit: "procedure", competitive: null },
  "below-threshold": { unit: "procedure", competitive: null },
  "direct-award": { unit: "procedure", competitive: false },
  "negotiated-procedure-without-prior-publication": { unit: "procedure", competitive: null },
  "framework-call-off": { unit: "call-off", competitive: null },
  "dynamic-purchasing-call-off": { unit: "call-off", competitive: null },
};

export const caseProcedureTypes = Object.keys(procedures);

type Provenance = { source: string; method: string; actor: string | null; recordedAt: string | null };
export type CaseProductContext = {
  case: string; procedureType: string | null; workflow: string; unitType: "procedure" | "call-off" | null;
  buyerOrganisation: string | null; buyerContext: string; competitive: boolean | null;
  provenance: { procedureType: Provenance; workflow: Provenance; buyerContext: Provenance; competitive: Provenance };
};

export function caseProductContext(
  db: DatabaseSync, reference: string, actor: string, values: URLSearchParams, notice: NoticeContext | undefined, recordedAt: string,
): CaseProductContext | null {
  const declared = values.get("procedure_type")?.trim() || null;
  const noticeProcedure = notice?.procedure === "open" ? "open-procedure"
    : notice?.procedure === "simple-procurement" ? "simple-procedure" : null;
  const procedureType = declared ?? noticeProcedure;
  const competitionMethod = values.get("competition_method") || "unknown";
  if ((procedureType !== null && !Object.hasOwn(procedures, procedureType)) ||
    (declared && noticeProcedure && declared !== noticeProcedure) ||
    !["competitive", "direct", "unknown"].includes(competitionMethod)) return null;
  const definition = procedureType ? procedures[procedureType] : undefined;
  const explicitCompetition = competitionMethod === "competitive" ? true : competitionMethod === "direct" ? false : null;
  if (definition?.competitive !== null && definition?.competitive !== undefined &&
    explicitCompetition !== null && explicitCompetition !== definition.competitive) return null;
  const competitive = explicitCompetition ?? definition?.competitive ?? null;
  const profile = buyerProfile(db, actor);
  if (profile && notice && profile.organisation !== notice.buyer.companyId) return null;
  const fallbackBuyerType = notice?.buyer.legalType === "la" ? "local-authority" : null;
  const buyerContext = profile ? String(profile.buyerType) : fallbackBuyerType;
  const fact = (source: string, method: string, at = recordedAt): Provenance => ({ source, method, actor, recordedAt: at });
  return {
    case: reference, procedureType, workflow: procedureType ?? "unknown-workflow", unitType: definition?.unit ?? null,
    buyerOrganisation: profile ? String(profile.organisation) : notice?.buyer.companyId ?? null,
    buyerContext: !buyerContext || buyerContext === "unknown" ? "unknown-buyer-context" : buyerContext, competitive,
    provenance: {
      procedureType: fact(declared ? "case-creation" : noticeProcedure ? `notice-context:${notice!.version}` : "unavailable",
        declared ? "officer-declaration" : noticeProcedure ? "notice-context" : "not-recorded"),
      workflow: fact(procedureType ? "case-procedure" : "unavailable", procedureType ? "derived" : "not-recorded"),
      buyerContext: profile ? fact("buyer-profile", "organisation-type", String(profile.provenance.recordedAt))
        : fact(fallbackBuyerType ? `notice-context:${notice!.version}` : "unavailable", fallbackBuyerType ? "buyer-legal-type" : "not-recorded"),
      competitive: fact(explicitCompetition !== null ? "case-creation" : definition?.competitive !== null && definition?.competitive !== undefined
        ? "case-procedure" : "unavailable", explicitCompetition !== null ? "officer-declaration"
        : definition?.competitive !== null && definition?.competitive !== undefined ? "derived" : "not-recorded"),
    },
  };
}

export function saveCaseProductContext(db: DatabaseSync, context: CaseProductContext): void {
  db.prepare(`INSERT INTO case_measurement_context
    (case_reference, procedure_type, workflow, unit_type, buyer_organisation, buyer_context, competitive, provenance_json, recorded_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(context.case, context.procedureType, context.workflow, context.unitType,
    context.buyerOrganisation, context.buyerContext, context.competitive === null ? null : Number(context.competitive),
    JSON.stringify(context.provenance), context.provenance.workflow.recordedAt);
}

export function readCaseProductContext(db: DatabaseSync, reference: string): CaseProductContext | null {
  const row = db.prepare("SELECT * FROM case_measurement_context WHERE case_reference = ?").get(reference);
  if (!row) {
    if (!db.prepare("SELECT 1 FROM cases WHERE reference = ?").get(reference)) return null;
    const missing = { source: "unavailable", method: "not-recorded", actor: null, recordedAt: null };
    return { case: reference, procedureType: null, workflow: "unknown-workflow", unitType: null, buyerOrganisation: null,
      buyerContext: "unknown-buyer-context", competitive: null,
      provenance: { procedureType: missing, workflow: missing, buyerContext: missing, competitive: missing } };
  }
  return { case: reference, procedureType: row.procedure_type === null ? null : String(row.procedure_type),
    workflow: String(row.workflow), unitType: row.unit_type as CaseProductContext["unitType"],
    buyerOrganisation: row.buyer_organisation === null ? null : String(row.buyer_organisation),
    buyerContext: String(row.buyer_context), competitive: row.competitive === null ? null : !!row.competitive,
    provenance: JSON.parse(String(row.provenance_json)) as CaseProductContext["provenance"] };
}

export async function handleProductData(
  db: DatabaseSync, req: IncomingMessage, res: ServerResponse, url: URL, user: string,
  roles: { buyerOfficer: boolean; reader: boolean },
  register: BusinessRegisterAdapter = unavailableBusinessRegister,
  mayReadCase?: (reference: string) => boolean,
  access?: PartitionedSupplierAccess,
): Promise<boolean> {
  const checkRegister = url.pathname === "/supplier/organisation/sme/register-check";
  const responsePath = /^\/supplier\/cases\/([A-Za-z0-9-]+)\/sme$/.exec(url.pathname);
  const buyerPath = url.pathname === "/measurement/buyer-profile";
  const casePath = /^\/measurement\/cases\/([A-Z0-9-]+)\/context$/.exec(url.pathname);
  if (url.pathname !== "/supplier/organisation/sme" && !checkRegister && !responsePath && !buyerPath && !casePath) return false;
  if (casePath) {
    if (!(mayReadCase ? mayReadCase(casePath[1]) : roles.buyerOfficer || roles.reader)) json(res, 403, { status: "denied" });
    else if (req.method !== "GET") json(res, 405, { status: "method-not-allowed" });
    else {
      const context = readCaseProductContext(db, casePath[1]);
      json(res, context ? 200 : 404, context ?? { status: "context-not-recorded" });
    }
    return true;
  }
  if (buyerPath) {
    if (!roles.buyerOfficer) {
      json(res, 403, { status: "denied" });
      return true;
    }
    if (req.method === "GET") {
      json(res, 200, buyerProfile(db, user) ?? { status: "not-recorded" });
      return true;
    }
    if (req.method !== "POST") {
      json(res, 405, { status: "method-not-allowed" });
      return true;
    }
    const values = await form(req);
    const organisation = values.get("organisation")?.trim() ?? "", buyerType = values.get("buyer_type") ?? "";
    if (!/^[A-Za-z0-9][A-Za-z0-9-]{2,100}$/.test(organisation) ||
      !["central-government", "regional-authority", "local-authority", "public-body", "utility", "other", "unknown"].includes(buyerType)) {
      json(res, 400, { status: "invalid-buyer-profile" });
      return true;
    }
    db.prepare(`INSERT INTO buyer_profiles (actor, organisation, buyer_type, source, method, recorded_at)
      VALUES (?, ?, ?, 'officer-declaration', 'buyer-profile', ?)`).run(user, organisation, buyerType, new Date().toISOString());
    json(res, 201, buyerProfile(db, user));
    return true;
  }
  const person = access ? partitionedSupplierIdentity(access, user, responsePath?.[1] ?? "") : supplierIdentity(db, user);
  if (!person || !["representative", "administrator"].includes(person.kind)) {
    json(res, 403, { status: "denied" });
    return true;
  }
  if (responsePath) {
    const tender = responsePath[1];
    if (person.kind !== "representative" || (!access && authorization(db, user, tender, "submit-offer") !== "allowed")) {
      json(res, 403, { status: "denied" });
      return true;
    }
    if (req.method === "GET") {
      const evidence = responseSme(db, tender, person.organisation, url.searchParams.get("action_id") ?? "");
      json(res, evidence ? 200 : 404, evidence ?? { status: "not-confirmed" });
      return true;
    }
    if (req.method !== "POST") {
      json(res, 405, { status: "method-not-allowed" });
      return true;
    }
    const values = await form(req);
    const actionId = values.get("action_id")?.trim() ?? "", status = values.get("status") ?? "";
    const recorded = recordResponseSme(db, tender, person.organisation, actionId, status, user);
    if (recorded === "invalid") {
      json(res, 400, { status: "invalid-response-confirmation" });
      return true;
    }
    if (recorded !== "recorded") {
      json(res, 409, { status: "response-confirmation-already-recorded" });
      return true;
    }
    json(res, 201, responseSme(db, tender, person.organisation, actionId));
    return true;
  }
  if (checkRegister) {
    if (req.method === "GET") {
      json(res, 200, latestRegisterCheck(db, person.organisation));
      return true;
    }
    if (req.method !== "POST") {
      json(res, 405, { status: "method-not-allowed" });
      return true;
    }
    const declaration = db.prepare(`SELECT id, status FROM supplier_sme_declarations
      WHERE organisation = ? ORDER BY id DESC LIMIT 1`).get(person.organisation);
    const declaredStatus = declaration ? declaration.status as SmeStatus : "unknown";
    const result = await register.check(person.organisation, declaredStatus);
    if (result.status === "unavailable") {
      json(res, 503, result);
      return true;
    }
    if (!["match", "mismatch", "inconclusive"].includes(result.result) || !result.source.trim() || !result.method.trim() ||
      !/^\d{4}-\d\d-\d\dT.*(?:Z|[+-]\d\d:\d\d)$/.test(result.checkedAt) ||
      !Number.isFinite(Date.parse(result.checkedAt)) || Date.parse(result.checkedAt) > Date.now()) {
      throw new Error("Invalid business-register adapter result");
    }
    db.prepare(`INSERT INTO supplier_sme_register_checks
      (organisation, declaration_id, declared_status, result, source, method, checked_at, actor, recorded_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(person.organisation, declaration?.id ?? null, declaredStatus,
      result.result, result.source, result.method, result.checkedAt, user, new Date().toISOString());
    json(res, 201, latestRegisterCheck(db, person.organisation));
    return true;
  }
  if (req.method === "GET") {
    json(res, 200, supplierSme(db, person.organisation));
    return true;
  }
  if (req.method !== "POST") {
    json(res, 405, { status: "method-not-allowed" });
    return true;
  }
  const values = await form(req);
  const status = values.get("status") ?? "";
  if (!["yes", "no", "unknown"].includes(status)) {
    json(res, 400, { status: "invalid-sme-status" });
    return true;
  }
  db.prepare(`INSERT INTO supplier_sme_declarations (organisation, status, source, method, actor, recorded_at)
    VALUES (?, ?, 'supplier-self-declaration', 'onboarding-self-declaration', ?, ?)`)
    .run(person.organisation, status, user, new Date().toISOString());
  const returnTo = values.get("return_to");
  if (returnTo === "supplier-workspace" || returnTo === "access") {
    res.writeHead(303, { location: returnTo === "access" ? "/access" : "/workspace/supplier" });
    res.end();
  } else json(res, 201, supplierSme(db, person.organisation));
  return true;
}
