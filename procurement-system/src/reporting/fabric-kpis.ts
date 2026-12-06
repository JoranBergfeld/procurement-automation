// Fabric is rebuildable analytics, not the authoritative store; every exported row keeps
// enough provenance to be recomputed and reconciled against the source evidence.
import { createHash } from "node:crypto";
import { parquetWriteBuffer } from "hyparquet-writer";
import { calculateKpis, type Unit } from "../officer-workspace/kpis.ts";

export type ColumnType = "string" | "double" | "bool";
export type Row = Record<string, string | number | boolean | null>;

export const fabricSchemas: Record<string, Record<string, ColumnType>> = {
  source_observations: {
    seq: "double", observation_id: "string", dataset: "string", case_id: "string", workflow: "string", unit_type: "string",
    observation_type: "string", subject: "string", instant: "string", recorded_at: "string", hours: "double",
    effort_kind: "string", source: "string", supersedes: "string", flag: "bool", row_digest: "string",
  },
  unit_metrics: {
    seq: "double", dataset: "string", as_of: "string", calculation_version: "string", case_id: "string", workflow: "string",
    unit_type: "string", metric: "string", subject: "string", status: "string", hours: "double", measured_hours: "double",
    estimated_hours: "double", submitted: "bool", instant: "string", start_source: "string", end_source: "string",
  },
  workflow_rollups: {
    seq: "double", dataset: "string", as_of: "string", calculation_version: "string", workflow: "string", unit_type: "string",
    metric: "string", eligible: "double", observed: "double", missing: "double", partial: "double", coverage: "double",
    total_hours: "double", mean_hours: "double", median_hours: "double", measured_hours: "double",
    estimated_hours: "double", with_estimates: "double", submitted: "double", unsubmitted: "double", durations: "string",
    missing_initiation: "double", missing_publication: "double", missing_signature: "double", not_applicable: "double",
    unknown_applicability: "double", invalid_order: "double",
  },
  kpi_manifest: {
    dataset: "string", as_of: "string", calculation_version: "string", scope: "string", source_digest: "string",
    source_observation_count: "double",
  },
  kpi_reconciliation: {
    seq: "double", dataset: "string", as_of: "string", calculation_version: "string", contract: "string", check_id: "string",
    kind: "string", passed: "bool", source_digest: "string",
  },
  external_baseline_observations: {
    seq: "double", dataset: "string", source: "string", source_url: "string", source_licence: "string",
    source_licence_url: "string", source_query: "string", source_version: "string", publication_date_basis: "string",
    as_of: "string", source_digest: "string", record_id: "string", record_reference: "string",
    publication_date: "string", initiation_date: "string", procedure_type: "string", value_band: "string", contract_nature: "string",
    buyer_type: "string", period: "string", agent_use: "string", agent_use_evidence: "string", verified_comparator: "bool",
    cohort_review_reference: "string", metric: "string",
    eligibility: "string", value: "double", definition: "string",
  },
  external_baseline_coverage: {
    seq: "double", dataset: "string", source: "string", source_url: "string", source_licence: "string",
    source_licence_url: "string", source_query: "string", source_version: "string", publication_date_basis: "string",
    as_of: "string", source_digest: "string", metric: "string", records: "double", matching_dimensions_complete: "double",
    eligible: "double", observed: "double", unknown_applicability: "double", coverage: "double", value: "double",
    definition: "string", no_agent_sourced: "double", no_agent_unknown: "double", verified_comparators: "double", status: "string",
  },
  external_baseline_comparisons: {
    seq: "double", dataset: "string", case_id: "string", metric: "string", as_of: "string", system_as_of: "string",
    calculation_version: "string", context_source: "string", system_publication_date: "string", system_initiation_date: "string",
    system_source_record_id: "string", system_agent_assisted: "bool", source: "string", source_url: "string", source_licence: "string",
    source_licence_url: "string", source_query: "string", source_version: "string", publication_date_basis: "string",
    procedure_type: "string", value_band: "string", contract_nature: "string", buyer_type: "string", period: "string",
    system_value: "double", system_eligible: "double", system_observed: "double", system_coverage: "double",
    system_definition: "string", baseline_value: "double", baseline_eligible: "double", baseline_observed: "double",
    baseline_unknown_applicability: "double", baseline_coverage: "double", baseline_definition: "string",
    definition_status: "string", candidate_value: "double", candidate_eligible: "double", candidate_observed: "double",
    candidate_unknown_applicability: "double", candidate_coverage: "double", candidate_definition: "string",
    candidate_definition_status: "string", matched_records: "double", verified_comparators: "double",
    no_agent_sourced: "double", no_agent_unknown: "double", match_status: "string",
  },
};

const sha256 = (text: string) => createHash("sha256").update(text).digest("hex");
const canonical = (row: Row) => JSON.stringify(Object.keys(row).filter((k) => k !== "row_digest").sort().map((k) => [k, row[k]]));

export function sourceObservations(dataset: string, evidence: Unit[]): Row[] {
  const rows: Row[] = [];
  for (const u of evidence) {
    const base = { dataset, case_id: u.id, workflow: u.workflow, unit_type: u.unit };
    const add = (type: string, fields: Partial<Row>, id?: string) => {
      const row: Row = { seq: rows.length, observation_id: id ?? `${u.id}:${type}:${fields.subject ?? ""}:${rows.length}`, ...base,
        observation_type: type, subject: null, instant: null, recorded_at: null, hours: null, effort_kind: null,
        source: null, supersedes: null, flag: null, ...fields } as Row;
      row.row_digest = sha256(canonical(row));
      rows.push(row);
    };
    const record = { source: "recorded case evidence" };
    add("case-created", { instant: u.createdAt, recorded_at: u.createdAt, ...record });
    add("publication-applicability", { flag: u.publicationApplicable, ...record });
    if (u.buyerEffortCompleteAt) add("buyer-effort-complete",
      { instant: u.buyerEffortCompleteAt, recorded_at: u.buyerEffortCompleteAt, ...record });
    if (u.signatureCompleteAt) add("signature-complete",
      { instant: u.signatureCompleteAt, recorded_at: u.signatureCompleteAt, ...record });
    for (const [type, events] of [["initiation", u.initiation], ["publication", u.publications], ["signature", u.signatures]] as const)
      for (const e of events) add(type, { instant: e.instant, recorded_at: e.recordedAt, source: e.source });
    for (const r of u.responses) {
      add("response-started", { subject: r.id, instant: r.startedAt, recorded_at: r.startedRecordedAt ?? r.startedAt,
        source: r.startedSource ?? record.source });
      if (r.submittedAt) add("response-submitted", { subject: r.id, instant: r.submittedAt,
        recorded_at: r.submittedRecordedAt ?? r.submittedAt, source: r.submittedSource ?? record.source });
      if (r.effortCompleteAt) add("response-effort-complete",
        { subject: r.id, instant: r.effortCompleteAt, recorded_at: r.effortCompleteAt, ...record });
    }
    for (const e of u.effort)
      add(e.subject === "buyer" ? "buyer-effort" : "supplier-effort", { subject: e.subject, hours: e.hours,
        effort_kind: e.kind, recorded_at: e.recordedAt, source: e.source, supersedes: e.supersedes ?? null }, `${u.id}:effort:${e.id}`);
  }
  return rows;
}

export const sourceDigest = (rows: Row[]) => sha256(rows.map((r) => String(r.row_digest)).sort().join("\n"));

export function evidenceFromObservations(rows: Row[]): Unit[] {
  const units = new Map<string, Unit>();
  const s = (v: Row[string]) => v as string;
  for (const r of rows) {
    const id = s(r.case_id);
    let u = units.get(id);
    if (!u) units.set(id, u = { id, workflow: s(r.workflow), unit: r.unit_type as Unit["unit"], createdAt: "",
      buyerEffortCompleteAt: null, signatureCompleteAt: null, publicationApplicable: null,
      initiation: [], publications: [], signatures: [], responses: [], effort: [] });
    const instant = { instant: s(r.instant), recordedAt: s(r.recorded_at), source: s(r.source) };
    const response = () => u!.responses.find((x) => x.id === r.subject)!;
    switch (r.observation_type) {
      case "case-created": u.createdAt = s(r.instant); break;
      case "publication-applicability": u.publicationApplicable = r.flag as boolean | null; break;
      case "buyer-effort-complete": u.buyerEffortCompleteAt = s(r.instant); break;
      case "signature-complete": u.signatureCompleteAt = s(r.instant); break;
      case "initiation": u.initiation.push(instant); break;
      case "publication": u.publications.push(instant); break;
      case "signature": u.signatures.push(instant); break;
      case "response-started": u.responses.push({ id: s(r.subject), startedAt: s(r.instant), submittedAt: null, effortCompleteAt: null,
        startedRecordedAt: r.recorded_at ? s(r.recorded_at) : s(r.instant), startedSource: s(r.source) }); break;
      case "response-submitted":
        response().submittedAt = s(r.instant);
        response().submittedRecordedAt = r.recorded_at ? s(r.recorded_at) : s(r.instant);
        response().submittedSource = s(r.source);
        break;
      case "response-effort-complete": response().effortCompleteAt = s(r.instant); break;
      case "buyer-effort": case "supplier-effort":
        u.effort.push({ id: s(r.observation_id).slice(`${id}:effort:`.length), subject: s(r.subject), hours: r.hours as number,
          kind: r.effort_kind as "measured", source: s(r.source), recordedAt: s(r.recorded_at),
          ...(r.supersedes ? { supersedes: s(r.supersedes) } : {}) });
        break;
      default: throw new Error(`Unknown observation type ${String(r.observation_type)}`);
    }
  }
  return [...units.values()];
}

type Report = ReturnType<typeof calculateKpis>;
export const timingStatus = (status: string) => ["missing-start", "missing-signature", "invalid-order"].includes(status) ? "unavailable" : status;

function unitMetrics(dataset: string, report: Report): Row[] {
  const rows: Row[] = [];
  const meta = { dataset, as_of: report.asOf, calculation_version: report.calculationVersion };
  for (const u of report.units) {
    const add = (metric: string, fields: Partial<Row>) => rows.push({ seq: rows.length, ...meta, case_id: u.id, workflow: u.workflow,
      unit_type: u.unit, metric, subject: null, status: null, hours: null, measured_hours: null, estimated_hours: null,
      submitted: null, instant: null, start_source: null, end_source: null, ...fields } as Row);
    const effort = (e: typeof u.buyer) => ({ status: e.status, hours: e.hours, measured_hours: e.measuredHours, estimated_hours: e.estimatedHours });
    add("buyer-effort", { subject: "buyer", ...effort(u.buyer) });
    for (const r of u.responses) add("supplier-effort", { subject: r.id, submitted: r.submitted, ...effort(r.effort) });
    add("initiation", { status: u.initiation ? "observed" : "missing", instant: u.initiation?.instant ?? null, end_source: u.initiation?.source ?? null });
    add("publication", { status: u.publicationApplicable === false ? "not-applicable" : u.publicationApplicable === null
      ? "unknown-applicability" : u.publication ? "observed" : "missing",
    instant: u.publicationApplicable ? u.publication?.instant ?? null : null, end_source: u.publication?.source ?? null });
    add("signature", { status: u.signature ? "observed" : "missing", instant: u.signature?.instant ?? null, end_source: u.signature?.source ?? null });
    add("full-flow", { status: timingStatus(u.fullFlow.status), hours: u.fullFlow.hours,
      start_source: u.initiation?.source ?? null, end_source: u.signature?.source ?? null });
    add("publication-to-signature", { status: timingStatus(u.publicationToSignature.status), hours: u.publicationToSignature.hours,
      start_source: u.publication?.source ?? null, end_source: u.signature?.source ?? null });
  }
  return rows;
}

function workflowRollups(dataset: string, report: Report): Row[] {
  const rows: Row[] = [];
  const meta = { dataset, as_of: report.asOf, calculation_version: report.calculationVersion };
  const empty = { eligible: null, observed: null, missing: null, partial: null, coverage: null, total_hours: null,
    mean_hours: null, median_hours: null, measured_hours: null, estimated_hours: null, with_estimates: null, submitted: null,
    unsubmitted: null, durations: null, missing_initiation: null, missing_publication: null, missing_signature: null,
    not_applicable: null, unknown_applicability: null, invalid_order: null };
  for (const [workflow, w] of Object.entries(report.workflows)) {
    const add = (metric: string, fields: Partial<Row>) => rows.push({ seq: rows.length, ...meta, workflow, unit_type: w.unit, metric, ...empty, ...fields } as Row);
    const effort = (e: typeof w.buyer) => ({ eligible: e.eligible, observed: e.observed, missing: e.missing, partial: e.partial,
      coverage: e.coverage, total_hours: e.totalHours, mean_hours: e.meanHours, measured_hours: e.measuredHours,
      estimated_hours: e.estimatedHours, with_estimates: e.withEstimates });
    add("buyer-effort", effort(w.buyer));
    add("supplier-effort", { ...effort(w.supplier), submitted: w.supplier.submitted, unsubmitted: w.supplier.unsubmitted });
    const timing = (t: { observed: number; mean: number | null; median: number | null; durations: number[];
      invalidOrder: number; missingSignature: number }) => ({ observed: t.observed, mean_hours: t.mean, median_hours: t.median,
      durations: t.durations.length ? t.durations.join(";") : null, invalid_order: t.invalidOrder, missing_signature: t.missingSignature });
    add("full-flow", { ...timing(w.fullFlow), eligible: w.fullFlow.eligibleSigned, missing_initiation: w.fullFlow.missingInitiation });
    const p = w.publicationToSignature;
    add("publication-to-signature", { ...timing(p), eligible: p.applicablePublishedSigned, missing_publication: p.missingPublication,
      not_applicable: p.notApplicable, unknown_applicability: p.unknownApplicability });
  }
  return rows;
}

export function deriveTables(dataset: string, evidence: Unit[], asOf: string) {
  const report = calculateKpis(evidence, asOf);
  return { report, unit_metrics: unitMetrics(dataset, report), workflow_rollups: workflowRollups(dataset, report) };
}

export function buildFabricKpiDataset(dataset: string, evidence: Unit[], asOf: string) {
  const { report, unit_metrics, workflow_rollups } = deriveTables(dataset, evidence, asOf);
  const observations = sourceObservations(dataset, evidence);
  const manifest = { dataset, as_of: asOf, calculation_version: report.calculationVersion, scope: report.scope,
    source_digest: sourceDigest(observations), source_observation_count: observations.length };
  return { tables: { source_observations: observations, unit_metrics, workflow_rollups, kpi_manifest: [manifest] as Row[] }, manifest };
}

export type FabricTables = Record<"source_observations" | "unit_metrics" | "workflow_rollups", Row[]>;
type Manifest = ReturnType<typeof buildFabricKpiDataset>["manifest"];
type Check = { id: string; kind: string; surface: string; expected: unknown };
type Json = null | boolean | number | string | Json[] | { [key: string]: Json };

// Expected values come only from the contract; actual values only from rows read back from Fabric.
function matches(expected: unknown, actual: unknown): boolean {
  if (typeof expected === "number") return typeof actual === "number" && Math.abs(expected - actual) < 1e-9;
  if (Array.isArray(expected)) return Array.isArray(actual) && actual.length === expected.length && expected.every((e, i) => matches(e, actual[i]));
  if (expected && typeof expected === "object")
    return !!actual && typeof actual === "object" && Object.entries(expected).every(([k, v]) => matches(v, (actual as Record<string, unknown>)[k]));
  return expected === actual;
}

function workflowView(rows: Row[]) {
  const views: Record<string, Json> = {};
  for (const workflow of new Set(rows.map((r) => r.workflow as string))) {
    const m = (metric: string) => rows.find((r) => r.workflow === workflow && r.metric === metric)!;
    const durations = (r: Row) => r.durations ? String(r.durations).split(";").map(Number) : [];
    const effort = (r: Row) => ({ eligible_count: r.eligible, observed_count: r.observed, missing_count: r.missing,
      coverage: r.coverage, total_active_hours: r.total_hours, reported_total_hours: r.total_hours, mean_observed_hours: r.mean_hours });
    const buyer = m("buyer-effort"), supplier = m("supplier-effort"), full = m("full-flow"), pub = m("publication-to-signature");
    views[workflow] = {
      applicable_procedures: buyer.eligible, eligible_procedures: buyer.eligible,
      buyer_effort_hours_per_procedure: effort(buyer),
      supplier_effort_hours_per_started_response: { ...effort(supplier), started_responses: supplier.eligible,
        eligible_started_responses: supplier.eligible, submitted_count: supplier.submitted,
        unsubmitted_started_responses: supplier.unsubmitted, unsubmitted_started_count: supplier.unsubmitted,
        status: supplier.eligible === 0 ? "unknown" : "applicable" },
      full_flow_hours: { applicable_signed_procedures: full.eligible, eligible_signed_procedures: full.eligible,
        observed_count: full.observed, unavailable_missing_initiation: full.missing_initiation,
        mean: full.mean_hours, median: full.median_hours, durations: durations(full) },
      publication_to_signature_hours: { applicable_published_signed_procedures: pub.eligible, observed_count: pub.observed,
        mean: pub.mean_hours, median: pub.median_hours, durations: durations(pub),
        excluded_no_publication: pub.missing_publication, excluded_no_signature: pub.missing_signature,
        // Missing dates: published and signed, but the recorded dates give no valid interval. See docs/decisions/fabric-kpi-reporting.md.
        excluded_missing_dates: pub.invalid_order, excluded_unknown_applicability: pub.unknown_applicability,
        excluded_not_applicable_no_publication: pub.not_applicable,
        status: buyer.eligible !== null && (buyer.eligible as number) > 0 && pub.not_applicable === buyer.eligible
          ? "not-applicable" : (pub.unknown_applicability as number) > 0 ? "unknown" : "applicable" },
    } as Json;
  }
  return views;
}

function caseView(rows: Row[], caseId: string) {
  const scoped = rows.filter((r) => r.case_id === caseId);
  const metric = (name: string, extra?: (r: Row) => boolean) => {
    const matches = scoped.filter((x) => x.metric === name && (!extra || extra(x)));
    const r = matches.length === 1 ? matches[0] : null;
    return r ? { status: r.status, hours: r.hours, instant: r.instant } : null;
  };
  return {
    buyer_effort: metric("buyer-effort"),
    started_unsubmitted_supplier_response_effort: metric("supplier-effort", (r) => r.submitted === false),
    initiation: metric("initiation"), publication: metric("publication"),
    full_flow: metric("full-flow"), publication_to_signature: metric("publication-to-signature"),
  };
}

export type FabricReconciliationScopes = Record<string, {
  caseId: string; projection: "timing" | "buyer-effort" | "unsubmitted-effort" | "full-flow" | "publication-to-signature";
}>;

const isOffsetTimestamp = (v: Row[string]) => v === null || /(?:Z|[+-]\d\d:\d\d)$/.test(String(v));

export function populationView(rows: Row[]) {
  const of = (type: string) => rows.filter((r) => r.observation_type === type);
  const casesWith = (type: string) => new Set(of(type).map((r) => r.case_id)).size;
  return {
    case_ids: [...new Set(rows.map((r) => r.case_id as string))].sort(),
    buyer_effort_report_count: of("buyer-effort").length,
    supplier_started_response_count: of("response-started").length,
    initiation_instant_count: casesWith("initiation"),
    first_publication_instant_count: casesWith("publication"),
    last_required_signature_instant_count: casesWith("signature"),
    all_timestamps_retain_offsets: rows.every((r) => isOffsetTimestamp(r.instant) && isOffsetTimestamp(r.recorded_at)),
    buyer_and_supplier_effort_are_separate: of("buyer-effort").every((r) => r.subject === "buyer") &&
      of("supplier-effort").every((r) => of("response-started").some((s) => s.case_id === r.case_id && s.subject === r.subject)),
  };
}

function actualFor(check: Check, tables: FabricTables, scopes: FabricReconciliationScopes): unknown {
  if (check.surface === "kpi-view" && check.kind === "required") return workflowView(tables.workflow_rollups);
  if (check.surface === "kpi-view" && check.kind === "forbidden") {
    const scope = scopes[check.id];
    if (!scope) return undefined;
    const view = caseView(tables.unit_metrics, scope.caseId);
    if (scope.projection === "timing") return view.full_flow && view.publication_to_signature
      ? { full_flow_hours: view.full_flow.hours, publication_to_signature_hours: view.publication_to_signature.hours } : undefined;
    const value = scope.projection === "buyer-effort" ? view.buyer_effort
      : scope.projection === "unsubmitted-effort" ? view.started_unsubmitted_supplier_response_effort
        : scope.projection === "full-flow" ? view.full_flow : view.publication_to_signature;
    return value ?? undefined;
  }
  if (check.surface === "audit-export" && check.expected && typeof check.expected === "object" && "case_ids" in check.expected)
    return populationView(tables.source_observations);
  if (check.surface === "audit-export")
    return Object.fromEntries(Object.keys(check.expected as object).map((id) => [id, caseView(tables.unit_metrics, id)]));
  return undefined;
}

export function reconcileFabricKpis(contract: { id: string; checks: Check[] }, tables: FabricTables, source: Manifest,
  scopes: FabricReconciliationScopes = {}) {
  const checks = contract.checks.map((check) => {
    const actual = actualFor(check, tables, scopes);
    if (actual === undefined) return { id: check.id, kind: check.kind, passed: false, reason: "unmapped or unavailable evidence" };
    const equal = matches(check.expected, actual);
    return { id: check.id, kind: check.kind, passed: check.kind === "forbidden" ? !equal : equal, actual };
  });
  const observations = tables.source_observations;
  const intact = observations.every((r) => r.row_digest === sha256(canonical(r)));
  checks.push({ id: "fabric-source-digest", kind: "required", passed: intact && observations.length === source.source_observation_count &&
    sourceDigest(observations) === source.source_digest, actual: { rows: observations.length, intact, digest: sourceDigest(observations) } });
  const recomputed = deriveTables(source.dataset, evidenceFromObservations(observations), source.as_of);
  const sameRows = (a: Row[], b: Row[]) => a.length === b.length && a.every((row, i) => matches(row, b[i]) && matches(b[i], row));
  checks.push({ id: "fabric-recompute", kind: "required", passed: sameRows(recomputed.unit_metrics, tables.unit_metrics) &&
    sameRows(recomputed.workflow_rollups, tables.workflow_rollups), actual: null });
  return { contract: contract.id, dataset: source.dataset, as_of: source.as_of, calculation_version: source.calculation_version,
    source_digest: source.source_digest, passed: checks.every((c) => c.passed), checks };
}

export type FabricPort = {
  uploadFile(path: string, data: Uint8Array): Promise<void>;
  loadTable(table: string, path: string): Promise<void>;
  readTable(table: string, dataset: string): Promise<Record<string, unknown>[]>;
};

const parquetTypes = { string: "STRING", double: "DOUBLE", bool: "BOOLEAN" } as const;

// Parquet carries the declared schema, so Fabric's table load cannot reinterpret instants as timestamps.
export function toParquet(table: string, rows: Row[]): Uint8Array {
  const columnData = Object.entries(fabricSchemas[table]).map(([name, type]) => ({
    name, type: parquetTypes[type], nullable: true, data: rows.map((r) => r[name] ?? null),
  }));
  return new Uint8Array(parquetWriteBuffer({ columnData } as Parameters<typeof parquetWriteBuffer>[0]));
}
// Fabric is rebuilt deterministically from the append-only source log on every publish.
export async function publishFabricKpis(port: FabricPort, datasets: ReturnType<typeof buildFabricKpiDataset>[]) {
  for (const table of ["source_observations", "unit_metrics", "workflow_rollups", "kpi_manifest"]) {
    const rows = datasets.flatMap((d) => (d.tables as Record<string, Row[]>)[table]);
    const path = `Files/kpi-export/${table}.parquet`;
    await port.uploadFile(path, toParquet(table, rows));
    await port.loadTable(table, path);
  }
}

export function coerceRow(table: string, row: Record<string, unknown>): Row {
  const schema = fabricSchemas[table];
  return Object.fromEntries(Object.keys(schema).map((c) => {
    const v = row[c];
    if (v === null || v === undefined || v === "") return [c, null];
    if (schema[c] === "double") {
      const n = Number(v);
      if (!Number.isFinite(n)) throw new Error(`Non-numeric ${table}.${c} read back from Fabric`);
      return [c, n];
    }
    if (schema[c] === "bool") {
      const text = String(v).toLowerCase();
      if (!["true", "false", "1", "0"].includes(text)) throw new Error(`Non-boolean ${table}.${c} read back from Fabric`);
      return [c, text === "true" || text === "1"];
    }
    return [c, v instanceof Date ? v.toISOString() : String(v)];
  }));
}

export async function readFabricTables(port: FabricPort, dataset: string): Promise<FabricTables> {
  const read = async (table: string) => (await port.readTable(table, dataset)).map((r) => coerceRow(table, r))
    .sort((a, b) => (a.seq as number) - (b.seq as number));
  return { source_observations: await read("source_observations"), unit_metrics: await read("unit_metrics"),
    workflow_rollups: await read("workflow_rollups") };
}
