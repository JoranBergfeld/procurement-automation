// Recorded source registers for outcome and business-case reporting. A register is a dataset of source records the
// product stores and calculates from; it holds no report answers. Records are read as of a cutoff on their recorded time.
import type { DatabaseSync } from "node:sqlite";

export type RegisterKind = "outcomes" | "business-case";
export type SourceRecord = { id: string; kind: string; caseId: string | null; source: string; version: string;
  occurredAt: string; recordedAt: string; actorRole: string; evidenceRef: string | null; attributes: Record<string, unknown> };
export type SourceRegister = { datasetId: string; kind: RegisterKind; scope: string; description: string;
  settings: Record<string, unknown>; records: SourceRecord[] };

const OUTCOME_KINDS = ["case", "buyer-effort", "bid", "sme-observation", "review", "recommendation", "recommendation-outcome",
  "response", "supplier-effort", "guardrail-check", "audit-record", "incident"];
const BUSINESS_CASE_KINDS = ["case", "buyer-effort", "response", "supplier-effort", "comparator-effort",
  "government-spending-avoided", "programme-cost", "contract-price"];

export function initSourceRegisters(db: DatabaseSync): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS reporting_source_registers (
      dataset_id TEXT PRIMARY KEY REFERENCES reporting_datasets(id),
      register_kind TEXT NOT NULL CHECK (register_kind IN ('outcomes', 'business-case')),
      scope TEXT NOT NULL, description TEXT NOT NULL, settings_json TEXT NOT NULL, recorded_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS reporting_source_records (
      dataset_id TEXT NOT NULL REFERENCES reporting_source_registers(dataset_id), ordinal INTEGER NOT NULL,
      record_id TEXT NOT NULL, kind TEXT NOT NULL, case_id TEXT, source TEXT NOT NULL, version TEXT NOT NULL,
      occurred_at TEXT NOT NULL, recorded_at TEXT NOT NULL, actor_role TEXT NOT NULL, evidence_ref TEXT,
      attributes_json TEXT NOT NULL, PRIMARY KEY (dataset_id, record_id), UNIQUE (dataset_id, ordinal)
    );
  `);
}

/** Records a register and its source records once. Returns false if the dataset already has a register. */
export function recordSourceRegister(db: DatabaseSync, register: SourceRegister, recordedAt: string): boolean {
  for (const record of register.records) assertRecordValid(register.kind, record);
  if (db.prepare("SELECT 1 FROM reporting_source_registers WHERE dataset_id = ?").get(register.datasetId)) return false;
  db.prepare("INSERT INTO reporting_source_registers VALUES (?, ?, ?, ?, ?, ?)").run(register.datasetId, register.kind,
    register.scope, register.description, JSON.stringify(register.settings), recordedAt);
  const insert = db.prepare("INSERT INTO reporting_source_records VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)");
  register.records.forEach((r, ordinal) => insert.run(register.datasetId, ordinal, r.id, r.kind, r.caseId, r.source,
    r.version, r.occurredAt, r.recordedAt, r.actorRole, r.evidenceRef, JSON.stringify(r.attributes)));
  return true;
}

export const registerRecordKinds = (kind: RegisterKind): readonly string[] => kind === "outcomes" ? OUTCOME_KINDS : BUSINESS_CASE_KINDS;

const SME_VALUES = ["yes", "no", "unknown"];
const DECISIONS = ["changed", "unchanged"];
const RECOMMENDATIONS = ["changed", "unchanged", "pending", "missing"];
const REVIEW_STATUSES = ["pending", "upheld", "not-upheld"];
const CHECK_RESULTS = ["pass", "breach", "inconclusive", "missing-evidence", "not-performed"];
const AUDIT_STATUSES = ["complete", "missing", "not-performed", "failed"];
const INCIDENT_STATUSES = ["suspected", "confirmed"];
/** A non-negative finite amount, or null: missing, null, text and non-finite numbers are never read as zero. */
const amount = (value: unknown): number | null => typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : null;

type Validator = (value: unknown) => boolean;
const text: Validator = (v) => typeof v === "string" && v.length > 0 && v.length <= 500;
const oneOf = (values: readonly string[]): Validator => (v) => values.includes(v as string);
/** true, false, or null for an explicitly recorded unknown. Absence is not accepted as an answer. */
const applicability: Validator = (v) => v === true || v === false || v === null;
const flag: Validator = (v) => typeof v === "boolean";
const hours: Validator = (v) => amount(v) !== null;
const optional = (check: Validator): Validator => (v) => v === undefined || check(v);
const texts: Validator = (v) => Array.isArray(v) && v.every(text);
type Schema = Record<string, Validator>;
const effortSchema = (link: string): Schema => ({ [link]: text, hours, includes: optional(texts) });
const moneySchema: Schema = { euros: hours, description: text };
const outcomeCase: Schema = { population: oneOf(["outcome", "guardrail"]), workflow: text, buyer: text,
  competitive: optional(applicability), challengeable: optional(applicability) };
const SCHEMAS: Record<RegisterKind, Record<string, Schema>> = {
  outcomes: {
    case: outcomeCase, "buyer-effort": effortSchema("case"), bid: { bidder: text, sme: optional(oneOf(SME_VALUES)) },
    "sme-observation": { bid: text, sme: oneOf(SME_VALUES) },
    review: { status: oneOf(REVIEW_STATUSES), workflow: optional(text), buyer: optional(text) },
    recommendation: { outcome: oneOf(RECOMMENDATIONS) },
    "recommendation-outcome": { recommendation: text, outcome: oneOf(DECISIONS) },
    response: { submitted: flag }, "supplier-effort": effortSchema("response"),
    "guardrail-check": { rule: text, applicable: applicability, result: oneOf(CHECK_RESULTS) },
    "audit-record": { status: oneOf(AUDIT_STATUSES) }, incident: { status: oneOf(INCIDENT_STATUSES) },
  },
  "business-case": {
    case: {}, "buyer-effort": effortSchema("case"), response: { submitted: flag }, "supplier-effort": effortSchema("response"),
    "comparator-effort": { ...effortSchema("agentCaseId"), workflow: text, buyerContext: text, valueBand: text, period: text,
      reform: text, agentUse: text },
    "government-spending-avoided": moneySchema, "programme-cost": moneySchema, "contract-price": moneySchema,
  },
};

/** The first attribute a record of this register kind is missing or carries invalidly, or null when it is complete. An
 *  outcome case must state its competition and challenge applicability (null records an explicit unknown). */
export function invalidRecordAttribute(register: RegisterKind, record: Pick<SourceRecord, "kind" | "attributes">): string | null {
  const schema = SCHEMAS[register][record.kind];
  if (!schema) return "kind";
  for (const [key, check] of Object.entries(schema)) if (!check(record.attributes[key])) return key;
  if (register === "outcomes" && record.kind === "case" && record.attributes.population === "outcome")
    for (const key of ["competitive", "challengeable"]) if (!applicability(record.attributes[key])) return key;
  return null;
}

function assertRecordValid(register: RegisterKind, record: SourceRecord): void {
  const invalid = invalidRecordAttribute(register, record);
  if (invalid === "kind") throw new Error(`Unknown ${register} record kind`);
  if (invalid) throw new Error(`Invalid ${register} record ${record.id}: ${invalid}`);
}

/** Whether a linked record carries the observed value its kind measures. Records without one count as unreported. */
function measurementValid(record: SourceRecord): boolean {
  if (record.kind === "sme-observation") return SME_VALUES.includes(record.attributes.sme as string);
  if (record.kind === "recommendation-outcome") return DECISIONS.includes(record.attributes.outcome as string);
  if (record.kind.endsWith("-effort")) return amount(record.attributes.hours) !== null;
  return true;
}
/** Reads a stored enumerated value, classifying anything outside the enumeration as the given unknown bucket. */
const member = <T extends string>(values: readonly string[], value: unknown, unknown: T) =>
  (values.includes(value as string) ? value : unknown) as T;
const applicable = (value: unknown): boolean | null => value === true || value === false ? value : null;

export type AppendResult = { status: "appended" | "duplicate"; ids: string[] } | { status: "conflict"; id: string };

/** Appends records to an existing register after its current last ordinal. A record whose id already exists with the
 *  same content and provenance (source, version, evidence reference) is a duplicate; otherwise it is a conflict. The
 *  server-stamped recordedAt and actor role are not compared, so a retry stays idempotent. Callers run this inside one
 *  transaction. */
export function appendSourceRecords(db: DatabaseSync, datasetId: string, records: SourceRecord[]): AppendResult {
  const kind = sourceRegisterKind(db, datasetId);
  if (!kind) throw new Error("Unknown register");
  for (const record of records) assertRecordValid(kind, record);
  const existing = db.prepare(`SELECT kind, case_id, source, version, evidence_ref, attributes_json, occurred_at
    FROM reporting_source_records WHERE dataset_id = ? AND record_id = ?`);
  const fresh: SourceRecord[] = [];
  for (const record of records) {
    const previous = existing.get(datasetId, record.id);
    if (!previous) { fresh.push(record); continue; }
    if (previous.kind !== record.kind || (previous.case_id ?? null) !== record.caseId || previous.occurred_at !== record.occurredAt
      || previous.source !== record.source || previous.version !== record.version
      || (previous.evidence_ref ?? null) !== record.evidenceRef
      || previous.attributes_json !== JSON.stringify(record.attributes)) return { status: "conflict", id: record.id };
  }
  if (!fresh.length) return { status: "duplicate", ids: records.map((r) => r.id) };
  const last = db.prepare("SELECT MAX(ordinal) AS n FROM reporting_source_records WHERE dataset_id = ?").get(datasetId)?.n;
  let ordinal = typeof last === "number" ? last + 1 : 0;
  const insert = db.prepare("INSERT INTO reporting_source_records VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)");
  for (const r of fresh) insert.run(datasetId, ordinal++, r.id, r.kind, r.caseId, r.source, r.version, r.occurredAt, r.recordedAt,
    r.actorRole, r.evidenceRef, JSON.stringify(r.attributes));
  return { status: "appended", ids: fresh.map((r) => r.id) };
}

export function sourceRegisterKind(db: DatabaseSync, datasetId: string): RegisterKind | null {
  const row = db.prepare("SELECT register_kind FROM reporting_source_registers WHERE dataset_id = ?").get(datasetId);
  return row ? row.register_kind as RegisterKind : null;
}

/** Case identifiers the register's records are about, for per-case authorization. */
export function sourceRegisterCases(db: DatabaseSync, datasetId: string): string[] {
  return db.prepare("SELECT DISTINCT case_id FROM reporting_source_records WHERE dataset_id = ? AND case_id IS NOT NULL ORDER BY case_id")
    .all(datasetId).map((row) => String(row.case_id));
}

/** A register's case-free parent: its kind, scope and calculation settings. */
export type RegisterHeader = { kind: RegisterKind; scope: string; description: string; settings: Record<string, any> };
export type OrderedRecord = SourceRecord & { ordinal: number };

export function loadRegisterHeader(db: DatabaseSync, datasetId: string): RegisterHeader | null {
  const row = db.prepare("SELECT * FROM reporting_source_registers WHERE dataset_id = ?").get(datasetId);
  if (!row) return null;
  return { kind: row.register_kind as RegisterKind, scope: String(row.scope), description: String(row.description),
    settings: JSON.parse(String(row.settings_json)) as Record<string, any> };
}

/** The register's records visible at the cutoff. A record counts only once it has both happened and been observed. */
export function loadRegisterRecords(db: DatabaseSync, datasetId: string, asOf: string): OrderedRecord[] {
  const cutoff = Date.parse(asOf);
  if (Number.isNaN(cutoff)) throw new Error("Invalid reporting cutoff");
  return db.prepare("SELECT * FROM reporting_source_records WHERE dataset_id = ? ORDER BY ordinal").all(datasetId)
    .filter((r) => Date.parse(String(r.occurred_at)) <= cutoff && Date.parse(String(r.recorded_at)) <= cutoff)
    .map((r): OrderedRecord => ({ ordinal: Number(r.ordinal), id: String(r.record_id), kind: String(r.kind),
      caseId: r.case_id === null ? null : String(r.case_id),
      source: String(r.source), version: String(r.version), occurredAt: String(r.occurred_at), recordedAt: String(r.recorded_at),
      actorRole: String(r.actor_role), evidenceRef: r.evidence_ref === null ? null : String(r.evidence_ref),
      attributes: JSON.parse(String(r.attributes_json)) }));
}

const ratio = (n: number, d: number) => d ? `${n}/${d}` : "not-applicable";
type Applicability = boolean | null;
type Source = { id: string; source: string; version: string; occurredAt: string; recordedAt: string; caseId: string;
  actorRole: string; evidenceRef: string | null };
type OutcomeCase = Source & { workflow: string; buyer: string; competitive: Applicability; challengeable: Applicability;
  buyerEffort: Source | null };
type Bid = Source & { bidder: string; sme: "yes" | "no" | "unknown"; smeEvent: Source | null };
type Review = Source & { status: "pending" | "upheld" | "not-upheld"; workflow?: string; buyer?: string };
type Recommendation = Source & { outcome: "changed" | "unchanged" | "pending" | "missing"; outcomeEvent: Source | null };
type OutcomeResponse = Source & { submitted: boolean; effort: Source | null };
type Check = Source & { rule: string; applicable: Applicability;
  result: "pass" | "breach" | "inconclusive" | "missing-evidence" | "not-performed" };
type Audit = Source & { status: "complete" | "missing" | "not-performed" | "failed" };
type Incident = Source & { status: "suspected" | "confirmed" };
type OutcomeEvidence = { cases: OutcomeCase[]; bids: Bid[]; reviews: Review[]; recommendations: Recommendation[];
  responses: OutcomeResponse[]; guardCases: OutcomeCase[]; checks: Check[]; audits: Audit[]; incidents: Incident[] };

const source = (r: SourceRecord): Source => ({ id: r.id, source: r.source, version: r.version, occurredAt: r.occurredAt,
  recordedAt: r.recordedAt, caseId: r.caseId ?? "", actorRole: r.actorRole, evidenceRef: r.evidenceRef });

function outcomeEvidence(records: SourceRecord[]): OutcomeEvidence {
  const of = (kind: string) => records.filter((r) => r.kind === kind);
  // A linked observation or effort counts only for a target in its own case and only when it carries a valid value.
  const find = (kind: string, key: string, target: SourceRecord) => of(kind).find((r) => r.attributes[key] === target.id &&
    r.caseId === target.caseId && measurementValid(r));
  const linked = (kind: string, key: string, target: SourceRecord) => {
    const found = find(kind, key, target);
    return found ? source(found) : null;
  };
  // An SME status or recommendation outcome is known only from its linked observation visible at the cutoff, never from
  // the unverified value carried on the earlier record.
  const smeStatus = (bid: SourceRecord): Bid["sme"] => {
    const observation = find("sme-observation", "bid", bid);
    return observation ? observation.attributes.sme as Bid["sme"] : "unknown";
  };
  const recommendationOutcome = (rec: SourceRecord): Recommendation["outcome"] => {
    const stated = member<Recommendation["outcome"]>(RECOMMENDATIONS, rec.attributes.outcome, "missing");
    const decision = find("recommendation-outcome", "recommendation", rec);
    if (decision) return decision.attributes.outcome as Recommendation["outcome"];
    return stated === "changed" || stated === "unchanged" ? "pending" : stated;
  };
  // Missing or invalid applicability is unknown, never inapplicable.
  const allCases = of("case").map((r) => ({ population: r.attributes.population, value: { ...source(r),
    workflow: String(r.attributes.workflow), buyer: String(r.attributes.buyer),
    competitive: applicable(r.attributes.competitive), challengeable: applicable(r.attributes.challengeable),
    buyerEffort: linked("buyer-effort", "case", r) } }));
  return {
    cases: allCases.filter((c) => c.population === "outcome").map((c) => c.value),
    guardCases: allCases.filter((c) => c.population === "guardrail").map((c) => c.value),
    bids: of("bid").map((r) => ({ ...source(r), bidder: String(r.attributes.bidder), sme: smeStatus(r),
      smeEvent: linked("sme-observation", "bid", r) })),
    reviews: of("review").map((r) => ({ ...source(r), status: member<Review["status"]>(REVIEW_STATUSES, r.attributes.status, "pending"),
      ...(r.attributes.workflow ? { workflow: String(r.attributes.workflow) } : {}),
      ...(r.attributes.buyer ? { buyer: String(r.attributes.buyer) } : {}) })),
    recommendations: of("recommendation").map((r) => ({ ...source(r), outcome: recommendationOutcome(r),
      outcomeEvent: linked("recommendation-outcome", "recommendation", r) })),
    responses: of("response").map((r) => ({ ...source(r), submitted: r.attributes.submitted === true,
      effort: linked("supplier-effort", "response", r) })),
    checks: of("guardrail-check").map((r) => ({ ...source(r), rule: String(r.attributes.rule),
      applicable: applicable(r.attributes.applicable),
      result: member<Check["result"]>(CHECK_RESULTS, r.attributes.result, "missing-evidence") })),
    audits: of("audit-record").map((r) => ({ ...source(r), status: member<Audit["status"]>(AUDIT_STATUSES, r.attributes.status, "missing") })),
    // An incident whose status is unrecorded is not confirmed.
    incidents: of("incident").map((r) => ({ ...source(r),
      status: member<Incident["status"]>(INCIDENT_STATUSES, r.attributes.status, "suspected") })),
  };
}

function checkSummary(checks: Check[]) {
  const applicable = checks.filter((c) => c.applicable === true);
  const count = (result: Check["result"]) => applicable.filter((c) => c.result === result).length;
  const resultsReturned = count("pass") + count("breach") + count("inconclusive");
  return { applicable: applicable.length, unknownApplicability: checks.filter((c) => c.applicable === null).length,
    resultsReturned, passes: count("pass"), breaches: count("breach"), inconclusive: count("inconclusive"),
    missingEvidence: count("missing-evidence"), notPerformed: count("not-performed"),
    // Monitoring results never establish compliance on their own.
    coverage: ratio(resultsReturned, applicable.length), complianceAssessment: "unknown" };
}

export function calculateRegisterOutcomes(data: OutcomeEvidence, settings: Record<string, any>, scope: string, asOf: string) {
  const outcomes: Record<string, Record<string, unknown>> = {};
  for (const c of data.cases) (outcomes[c.workflow] ??= {})[c.buyer] = null;
  for (const [workflow, buyers] of Object.entries(outcomes)) for (const buyer of Object.keys(buyers)) {
    const cases = data.cases.filter((c) => c.workflow === workflow && c.buyer === buyer);
    const competitive = cases.filter((c) => c.competitive === true);
    const challengeable = cases.filter((c) => c.challengeable === true);
    const unknownCompetition = cases.filter((c) => c.competitive === null).length;
    const unknownChallengeable = cases.filter((c) => c.challengeable === null).length;
    const byCase = competitive.map((c) =>
      [...new Map(data.bids.filter((b) => b.caseId === c.caseId).map((b) => [b.bidder, b])).values()]);
    const bids = byCase.flat();
    const yes = bids.filter((b) => b.sme === "yes").length;
    const no = bids.filter((b) => b.sme === "no").length;
    const unknown = bids.filter((b) => b.sme === "unknown").length;
    const knownBidCases = byCase.filter((bs) => bs.some((b) => b.sme === "yes")).length;
    const unknownCases = byCase.filter((bs) => !bs.some((b) => b.sme === "yes") && bs.some((b) => b.sme === "unknown")).length;
    const reviews = data.reviews.filter((r) => challengeable.some((c) => c.caseId === r.caseId));
    const resolved = reviews.filter((r) => r.status !== "pending");
    const upheld = resolved.filter((r) => r.status === "upheld").length;
    const recs = data.recommendations.filter((r) => cases.some((c) => c.caseId === r.caseId));
    const finalized = recs.filter((r) => r.outcome === "changed" || r.outcome === "unchanged");
    const changed = finalized.filter((r) => r.outcome === "changed").length;
    buyers[buyer] = {
      competition: { applicable: competitive.length, unknownApplicability: unknownCompetition,
        bidderCounts: byCase.map((bs) => bs.length),
        bidderCountsByCase: Object.fromEntries(competitive.map((c, i) => [c.caseId, byCase[i].length])),
        submittedBidders: bids.length,
        exactlyOne: byCase.filter((bs) => bs.length === 1).length, zeroBids: byCase.filter((bs) => bs.length === 0).length,
        exactlyOneFraction: unknownCompetition ? "unknown" : ratio(byCase.filter((bs) => bs.length === 1).length, competitive.length),
        sme: { yes, no, unknown, observedStatuses: [...new Set(bids.map((b) => b.sme))], knownBidCases, unknownCases,
          participationFraction: unknownCases || unknownCompetition ? "unknown" : ratio(knownBidCases, competitive.length),
          knownBidderShare: ratio(yes, yes + no) } },
      disputes: { applicable: challengeable.length, unknownApplicability: unknownChallengeable,
        applications: reviews.length,
        per100: challengeable.length && !unknownChallengeable ? 100 * reviews.length / challengeable.length : null,
        pending: reviews.length - resolved.length, resolved: resolved.length, upheld,
        unmatched: data.reviews.filter((r) => !data.cases.some((c) => c.caseId === r.caseId) &&
          r.workflow === workflow && r.buyer === buyer).length, upheldFraction: ratio(upheld, resolved.length) },
      agent: { recommendations: recs.length, finalized: finalized.length, changed,
        pending: recs.filter((r) => r.outcome === "pending").length, missing: recs.filter((r) => r.outcome === "missing").length,
        changedFraction: ratio(changed, finalized.length) },
    };
  }
  const buyerReported = data.cases.filter((c) => c.buyerEffort).length;
  const supplierReported = data.responses.filter((r) => r.effort).length;
  const rules = [...new Set(data.checks.map((c) => c.rule))];
  const summaries = (checks: Check[]) => Object.fromEntries(rules.map((r) => [r, checkSummary(checks.filter((c) => c.rule === r))]));
  const auditSummary = (audits: Audit[]) => {
    const count = (s: Audit["status"]) => audits.filter((a) => a.status === s).length;
    return { applicable: audits.length, complete: count("complete"), missing: count("missing"),
      notPerformed: count("not-performed"), failed: count("failed") };
  };
  const incidentSummary = (incidents: Incident[]) => {
    const suspected = incidents.filter((i) => i.status === "suspected");
    const confirmed = incidents.filter((i) => i.status === "confirmed");
    return { suspected: suspected.length, confirmed: confirmed.length,
      suspectedIds: suspected.map((i) => i.id), confirmedIds: confirmed.map((i) => i.id) };
  };
  const guardByContext: Record<string, Record<string, unknown>> = {};
  for (const c of data.guardCases) {
    const ids = data.guardCases.filter((g) => g.workflow === c.workflow && g.buyer === c.buyer).map((g) => g.caseId);
    (guardByContext[c.workflow] ??= {})[c.buyer] = { checks: summaries(data.checks.filter((check) => ids.includes(check.caseId))),
      audit: auditSummary(data.audits.filter((a) => ids.includes(a.caseId))),
      incidents: incidentSummary(data.incidents.filter((i) => ids.includes(i.caseId))) };
  }
  const events: Source[] = [
    ...data.cases, ...data.bids, ...data.bids.flatMap((b) => b.smeEvent ? [b.smeEvent] : []), ...data.reviews,
    ...data.recommendations, ...data.recommendations.flatMap((r) => r.outcomeEvent ? [r.outcomeEvent] : []),
    ...data.cases.flatMap((c) => c.buyerEffort ? [c.buyerEffort] : []), ...data.responses,
    ...data.responses.flatMap((r) => r.effort ? [r.effort] : []),
    ...data.checks, ...data.audits, ...data.incidents,
  ].map(({ id, caseId, source, version, occurredAt, recordedAt, actorRole, evidenceRef }) =>
    ({ id, caseId, source, version, occurredAt, recordedAt, actorRole, evidenceRef }));
  return {
    asOf, calculationVersion: "recorded-outcome-register-v1", registerCalculationVersion: settings.registerCalculationVersion ?? null,
    scope, source: settings.sourceDescription ?? "recorded source registers",
    population: { id: settings.populationId ?? null, cutoffId: settings.cutoffId ?? null, cases: data.cases.length,
      guardrailId: settings.guardrailPopulationId ?? null, guardrailCases: data.guardCases.length },
    outcomes, unmatchedApplications: data.reviews.filter((r) => !data.cases.some((c) => c.caseId === r.caseId)).length,
    effort: { buyer: { applicable: data.cases.length, reported: buyerReported, missing: data.cases.length - buyerReported,
      coverage: ratio(buyerReported, data.cases.length), missingValue: "not-reported-not-zero" },
    supplier: { population: settings.supplierEffortPopulation ?? null,
      started: data.responses.length, submitted: data.responses.filter((r) => r.submitted).length,
      notSubmitted: data.responses.filter((r) => !r.submitted).length, reported: supplierReported,
      missing: data.responses.length - supplierReported, coverage: ratio(supplierReported, data.responses.length),
      missingValue: "not-reported-not-zero" } },
    guardrails: { checks: summaries(data.checks), byContext: guardByContext,
      audit: auditSummary(data.audits), incidents: incidentSummary(data.incidents) },
    provenance: { events, observations: {
      cases: data.cases.map(({ id, caseId, workflow, buyer, competitive, challengeable, buyerEffort }) =>
        ({ id, caseId, workflow, buyer, competitive, challengeable, buyerEffortId: buyerEffort?.id ?? null })),
      bids: data.bids.map(({ id, caseId, bidder, sme, smeEvent }) => ({ id, caseId, bidder, sme, smeEventId: smeEvent?.id ?? null })),
      reviews: data.reviews.map(({ id, caseId, status, workflow, buyer }) => ({ id, caseId, status, workflow, buyer })),
      recommendations: data.recommendations.map(({ id, caseId, outcome, outcomeEvent }) =>
        ({ id, caseId, outcome, outcomeEventId: outcomeEvent?.id ?? null })),
      responses: data.responses.map(({ id, caseId, submitted, effort }) => ({ id, caseId, submitted, effortId: effort?.id ?? null })),
      guardCases: data.guardCases.map(({ caseId, workflow, buyer }) => ({ caseId, workflow, buyer })),
      checks: data.checks.map(({ id, caseId, rule, applicable, result }) => ({ id, caseId, rule, applicable, result })),
      audits: data.audits.map(({ id, caseId, status }) => ({ id, caseId, status })),
      incidents: data.incidents.map(({ id, caseId, status }) => ({ id, caseId, status })),
    } },
  };
}

type RecordSource = { id: string; source: string; version: string; recordedAt: string; evidenceRef: string | null };
type Effort = RecordSource & { hours: number; includes: string[] };
type Money = RecordSource & { euros: number | null; description: string };
type Comparator = { workflow: string; buyerContext: string; valueBand: string; period: string; reform: string;
  agentUse: string; caseId: string; agentCaseId: string; effort: Effort | null };
type BusinessCaseEvidence = { cases: { id: string; effort: Effort | null }[];
  responses: { id: string; caseId: string; submitted: boolean; effort: Effort | null }[];
  comparator: Comparator | null; cash: Money | null; cost: Money | null; prices: Money[] };

function businessCaseEvidence(records: SourceRecord[]): BusinessCaseEvidence {
  const of = (kind: string) => records.filter((r) => r.kind === kind);
  const base = (r: SourceRecord): RecordSource => ({ id: r.id, source: r.source, version: r.version, recordedAt: r.recordedAt,
    evidenceRef: r.evidenceRef });
  // Missing, null, text or non-finite amounts leave the effort unreported and the money unknown, never zero.
  const effort = (r: SourceRecord): Effort | null => {
    const reported = amount(r.attributes.hours);
    return reported === null ? null : { ...base(r), hours: reported, includes: (r.attributes.includes as string[] | undefined) ?? [] };
  };
  const money = (r: SourceRecord): Money => ({ ...base(r), euros: amount(r.attributes.euros), description: String(r.attributes.description) });
  // An effort counts only for a case or response in its own case.
  const linked = (kind: string, key: string, id: string, caseId: string | null) => {
    const found = of(kind).find((r) => r.attributes[key] === id && r.caseId === caseId && amount(r.attributes.hours) !== null);
    return found ? effort(found) : null;
  };
  const comparator = of("comparator-effort")[0];
  const single = (kind: string) => {
    const found = of(kind);
    const only = found.length === 1 ? money(found[0]) : null;
    return only?.euros === null ? null : only;
  };
  return {
    cases: of("case").map((r) => ({ id: r.caseId ?? r.id, effort: linked("buyer-effort", "case", r.caseId ?? r.id, r.caseId) })),
    responses: of("response").map((r) => ({ id: r.id, caseId: r.caseId ?? "", submitted: r.attributes.submitted === true,
      effort: linked("supplier-effort", "response", r.id, r.caseId) })),
    comparator: comparator ? { workflow: String(comparator.attributes.workflow), buyerContext: String(comparator.attributes.buyerContext),
      valueBand: String(comparator.attributes.valueBand), period: String(comparator.attributes.period),
      reform: String(comparator.attributes.reform), agentUse: String(comparator.attributes.agentUse),
      caseId: comparator.caseId ?? "", agentCaseId: String(comparator.attributes.agentCaseId), effort: effort(comparator) } : null,
    cash: single("government-spending-avoided"), cost: single("programme-cost"), prices: of("contract-price").map(money),
  };
}

function effortSummary(reports: (Effort | null)[]) {
  const known = reports.filter((r): r is Effort => r !== null);
  return { reportedActiveHours: known.length ? known.reduce((sum, r) => sum + r.hours, 0) : "unknown" as const,
    reported: known.length, missing: reports.length - known.length,
    coveragePercent: reports.length ? 100 * known.length / reports.length : "unknown" as const };
}

export function calculateRegisterBusinessCase(data: BusinessCaseEvidence, settings: Record<string, any>, scope: string, asOf: string) {
  const buyer = effortSummary(data.cases.map((c) => c.effort));
  const supplier = effortSummary(data.responses.map((r) => r.effort));
  const c = data.comparator;
  const matchedCase = c && data.cases.find((item) => item.id === c.agentCaseId);
  // A comparator counts only when it matches the class on every dimension and used no agents.
  const comparable = !!(c?.effort && matchedCase?.effort && c.workflow === settings.workflow && c.buyerContext === settings.buyerContext &&
    c.valueBand === settings.valueBand && c.period === settings.period && c.reform === settings.reform &&
    c.agentUse === "none");
  const records = [
    ...data.cases.flatMap((item) => item.effort ? [{ ...item.effort, caseId: item.id, kind: "buyer-effort" }] : []),
    ...data.responses.flatMap((item) => item.effort
      ? [{ ...item.effort, caseId: item.caseId, responseId: item.id, kind: "supplier-effort" }] : []),
    ...(c?.effort ? [{ ...c.effort, workflow: c.workflow, buyerContext: c.buyerContext, valueBand: c.valueBand, period: c.period,
      reform: c.reform, agentUse: c.agentUse, caseId: c.caseId, agentCaseId: c.agentCaseId, kind: "comparator" }] : []),
    ...(data.cash ? [{ ...data.cash, kind: "government-spending-avoided" }] : []),
    ...(data.cost ? [{ ...data.cost, kind: "programme-cost" }] : []),
    ...data.prices.map((price) => ({ ...price, kind: "contract-price" })),
  ];
  const planning = settings.planning ?? null;
  const freed = typeof settings.illustrativeFreedHours === "number" ? settings.illustrativeFreedHours : null;
  return {
    scope, asOf, calculationVersion: "recorded-business-case-register-v1",
    registerCalculationVersion: settings.registerCalculationVersion ?? null,
    workflow: settings.workflow, buyerContext: settings.buyerContext, valueBand: settings.valueBand, period: settings.period,
    buyerEffort: { reportedActiveHours: buyer.reportedActiveHours, reported: buyer.reported, applicable: data.cases.length,
      missing: buyer.missing, coveragePercent: buyer.coveragePercent },
    supplierEffort: { reportedActiveHours: supplier.reportedActiveHours, reported: supplier.reported,
      applicableStartedResponses: data.responses.length, missing: supplier.missing, coveragePercent: supplier.coveragePercent,
      submitted: data.responses.filter((r) => r.submitted).length, unsubmitted: data.responses.filter((r) => !r.submitted).length },
    comparison: { agentCaseHours: comparable ? matchedCase!.effort!.hours : "unknown",
      noAgentCaseHours: comparable ? c!.effort!.hours : "unknown",
      differenceHours: comparable ? c!.effort!.hours - matchedCase!.effort!.hours : "unknown",
      comparator: comparable ? `comparable ${settings.reform} without agents` : "unknown",
      classification: "descriptive capacity, not cash", attribution: comparable ? "not established" : "unknown" },
    finance: { currency: "EUR", evidencedGovernmentSpendingAvoided: data.cash?.euros ?? "unknown",
      incrementalProgrammeCost: data.cost?.euros ?? "unknown", supplierEffortInGovernmentReturn: false,
      freedHoursAutomaticallyCash: false, agentAttribution: comparable ? "not established" : "unknown",
      roi: "unknown", payback: "unknown", npv: "unknown" },
    priceAnalysis: { currency: "EUR", recordedPrices: data.prices.map((p) => p.euros ?? "unknown"),
      comparableQuantityAndQuality: "unknown", forecastPurchasePriceSavingsAsBenefit: false, attributablePriceSaving: "unknown" },
    planning: planning === null ? null : { effortPercentages: planning.effortPercentages, adoptionYears: planning.adoptionYears,
      classification: planning.classification, forecastOrExpectedReturn: false,
      freedHours: freed === null ? null : { hours: freed, classification: "illustrative assumption", automaticallyCountedAsCash: false } },
    limitations: settings.limitations ?? "Missing effort is not zero; no causal attribution or established return.",
    provenance: { workflow: settings.workflow, buyerContext: settings.buyerContext, valueBand: settings.valueBand, period: settings.period,
      cases: data.cases.map((item) => ({ id: item.id, effortId: item.effort?.id ?? null })),
      responses: data.responses.map((item) => ({ id: item.id, caseId: item.caseId, submitted: item.submitted,
        effortId: item.effort?.id ?? null })),
      records, missing: { buyerReports: buyer.missing, supplierReports: supplier.missing, comparator: !comparable,
        programmeCost: data.cost === null, cashSavings: data.cash === null } },
  };
}

/** The ordinary report (kpi-view) omits per-record provenance; the audit export includes it. */
export function sourceRegisterReport(db: DatabaseSync, datasetId: string, asOf: string, audit: boolean) {
  const header = loadRegisterHeader(db, datasetId);
  if (!header) throw new Error("No source register for this dataset");
  return calculateSourceRegisterReport(header, loadRegisterRecords(db, datasetId, asOf), asOf, audit);
}

/** Calculates a register report from records already loaded and authorized, possibly from several stores. */
export function calculateSourceRegisterReport(header: RegisterHeader, records: SourceRecord[], asOf: string, audit: boolean) {
  const { kind, scope, settings } = header;
  const report = kind === "outcomes"
    ? calculateRegisterOutcomes(outcomeEvidence(records), settings, scope, asOf)
    : calculateRegisterBusinessCase(businessCaseEvidence(records), settings, scope, asOf);
  if (audit) return report;
  const { provenance: _provenance, ...ordinary } = report;
  return ordinary;
}
