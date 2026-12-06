import { createHash } from "node:crypto";
import { agreedCohortReviewMethods, baselineCalculationVersion, baselineMetrics, baselineStartDate, compareExternalBaseline,
  hasCompleteMatchDimensions, isVerifiedComparator, type BaselineSnapshot, type CohortReviewMethod, type SystemCase } from "./external-baseline.ts";
import { coerceRow, toParquet, type FabricPort, type Row } from "./fabric-kpis.ts";
import { baselineVisualTitles } from "./fabric-dashboard.ts";

export type BaselineTables = Record<"external_baseline_observations" | "external_baseline_coverage" | "external_baseline_comparisons", Row[]>;

export function baselineFabricTables(snapshot: BaselineSnapshot | null, systems: SystemCase[], fallbackAsOf: string,
  reviewMethods: readonly CohortReviewMethod[] = agreedCohortReviewMethods): BaselineTables {
  const fallback: BaselineSnapshot = { asOf: fallbackAsOf, source: { id: "not-configured", url: "not-configured", licence: "not-established" }, records: [] };
  const data = snapshot ?? fallback;
  const comparisons: Row[] = compareExternalBaseline(data, systems, reviewMethods).map((row, seq) => ({
    seq, ...row, ...(snapshot ? {} : { as_of: null, source: null, source_url: null, source_licence: null,
      source_licence_url: null, source_query: null, source_version: null, publication_date_basis: null,
      baseline_eligible: null, baseline_observed: null, baseline_unknown_applicability: null,
      candidate_eligible: null, candidate_observed: null, candidate_unknown_applicability: null,
      matched_records: null, verified_comparators: null, no_agent_sourced: null, no_agent_unknown: null,
      match_status: "external baseline not configured" }),
  }));
  const digest = snapshot ? createHash("sha256").update(JSON.stringify(snapshot)).digest("hex") : null;
  const meta = { dataset: "EXTERNAL-BASELINE", source: snapshot?.source.id ?? null, source_url: snapshot?.source.url ?? null,
    source_licence: snapshot?.source.licence ?? null, source_licence_url: snapshot?.source.licenceUrl ?? null,
    source_query: snapshot?.source.query ?? null, source_version: snapshot?.source.version ?? null,
    publication_date_basis: snapshot?.source.publicationDateBasis ?? null, as_of: snapshot?.asOf ?? null, source_digest: digest };
  const cutoff = new Date(data.asOf).toISOString().slice(0, 10);
  const records = data.records.filter((record) => record.publicationDate >= baselineStartDate && record.publicationDate <= cutoff &&
    (!record.initiationDate || (record.initiationDate >= baselineStartDate && record.initiationDate <= cutoff)));
  const observations: Row[] = records.flatMap((record) => baselineMetrics.map((metric) => {
    const item = record.metrics[metric];
    return { seq: 0, ...meta, record_id: record.id, record_reference: record.reference, publication_date: record.publicationDate,
      initiation_date: record.initiationDate ?? null,
      procedure_type: record.dimensions.procedureType, value_band: record.dimensions.valueBand,
      contract_nature: record.dimensions.contractNature, buyer_type: record.dimensions.buyerType, period: record.dimensions.period,
      agent_use: record.agentUse, agent_use_evidence: record.agentUseEvidence ?? null,
      verified_comparator: isVerifiedComparator(record, metric, reviewMethods), cohort_review_reference: record.cohortReview?.reference ?? null, metric,
      eligibility: item?.eligibility ?? "unknown", value: item?.value ?? null, definition: item?.definition ?? null };
  })).map((row, seq) => ({ ...row, seq }));
  const verified = records.filter((record) => isVerifiedComparator(record, undefined, reviewMethods)).length;
  const coverage = baselineMetrics.map((metric, seq) => {
    const items = observations.filter((row) => row.metric === metric);
    const eligible = items.filter((row) => row.eligibility === "eligible");
    const observed = eligible.filter((row) => typeof row.value === "number");
    const definitions = [...new Set(observed.map((row) => row.definition))];
    const complete = records.filter((record) => hasCompleteMatchDimensions(record.dimensions, record.publicationDate)).length;
    return { seq, ...meta, metric, records: snapshot ? records.length : null, matching_dimensions_complete: snapshot ? complete : null,
      eligible: snapshot ? eligible.length : null, observed: snapshot ? observed.length : null,
      unknown_applicability: snapshot ? items.filter((row) => row.eligibility === "unknown").length : null,
      coverage: eligible.length ? observed.length / eligible.length : null,
      value: definitions.length === 1 && observed.length
        ? observed.reduce((sum, row) => sum + Number(row.value), 0) / observed.length : null,
      definition: definitions.length === 1 ? definitions[0] : null,
      no_agent_sourced: snapshot ? records.filter((record) => record.agentUse === "none").length : null,
      no_agent_unknown: snapshot ? records.filter((record) => record.agentUse === "unknown").length : null,
      verified_comparators: snapshot ? verified : null,
      status: !snapshot ? "external baseline not configured" : definitions.length > 1 ? "mixed source definitions; value withheld"
        : verified ? "source candidates, including comparators reviewed under an agreed method; value describes all candidates"
          : "source candidates only; none reviewed under an agreed method" };
  });
  if (!comparisons.length) {
    for (const [seq, metric] of baselineMetrics.entries()) comparisons.push({
      seq, dataset: "NO-SYSTEM-DATA", case_id: null, metric, as_of: snapshot?.asOf ?? null, system_as_of: null,
      calculation_version: baselineCalculationVersion, context_source: null, system_publication_date: null,
      system_initiation_date: null, system_source_record_id: null, system_agent_assisted: null, source: snapshot?.source.id ?? null,
      source_url: snapshot?.source.url ?? null, source_licence: snapshot?.source.licence ?? null,
      source_licence_url: snapshot?.source.licenceUrl ?? null, source_query: snapshot?.source.query ?? null,
      source_version: snapshot?.source.version ?? null, publication_date_basis: snapshot?.source.publicationDateBasis ?? null,
      procedure_type: null, value_band: null, contract_nature: null, buyer_type: null, period: null,
      system_value: null, system_eligible: null, system_observed: null, system_coverage: null, system_definition: null,
      baseline_value: null, baseline_eligible: null, baseline_observed: null, baseline_unknown_applicability: null,
      baseline_coverage: null, baseline_definition: null, definition_status: "definition comparison unavailable",
      candidate_value: null, candidate_eligible: null, candidate_observed: null, candidate_unknown_applicability: null,
      candidate_coverage: null, candidate_definition: null, candidate_definition_status: "definition comparison unavailable",
      matched_records: null, verified_comparators: null, no_agent_sourced: null, no_agent_unknown: null,
      match_status: "no system data supplied",
    });
  }
  return { external_baseline_observations: observations, external_baseline_coverage: coverage,
    external_baseline_comparisons: comparisons };
}

export async function publishBaselineTables(port: FabricPort, tables: BaselineTables) {
  for (const [table, rows] of Object.entries(tables)) {
    const path = `Files/kpi-export/${table}.parquet`;
    await port.uploadFile(path, toParquet(table, rows));
    await port.loadTable(table, path);
  }
}

export function reconcileBaselineTable(table: keyof BaselineTables, expected: Row[], actual: Record<string, unknown>[]) {
  const canonical = (row: Row) => JSON.stringify(Object.keys(row).sort().map((key) => [key, row[key]]));
  const wanted = expected.map((row) => canonical(coerceRow(table, row))).sort();
  const received = actual.map((row) => canonical(coerceRow(table, row))).sort();
  return { table, expectedRows: wanted.length, actualRows: received.length,
    passed: wanted.length === received.length && wanted.every((row, index) => row === received[index]) };
}

type EvidenceVisual = { visual?: unknown; passed?: unknown };
type EvidenceCheck = { id?: unknown; passed?: unknown; actualRows?: unknown };
type ReportEvidence = {
  synthetic?: unknown; passed?: unknown; workspace?: { id?: unknown } | null; report?: { id?: unknown } | null;
  external_baseline?: { records?: unknown; comparison_rows?: unknown } | null;
  reconciliation?: { dataset?: unknown; calculation_version?: unknown; passed?: unknown; checks?: EvidenceCheck[] }[];
  dashboard?: { visuals?: EvidenceVisual[]; stored_report_matches_definition?: unknown; rendered?: { status?: unknown } } | null;
};

// Gates that evidence from a Fabric run cannot settle; they stay with the owner (#192) whatever the evidence says.
export const baselineOwnerGates = [
  "Owner-approved reuse terms and Fabric publication route for public-source data (#192); the exporter refuses external baselines until then",
  "An agreed cohort review method and comparability criteria, recorded in docs/decisions and added to agreedCohortReviewMethods",
  "A named review under that method establishing no-agent status, original start and comparable measures for each cohort record",
  "Human inspection of the rendered report by a named viewer",
] as const;

const finite = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value);
export const comparisonRoundtripCheck = "fabric-external_baseline_comparisons-roundtrip";

type ComparisonRowClass = "compared" | "baseline_missing" | "system_missing" | "both_missing" | "invalid";

// Puts each row in exactly one class. A baseline value counts only with its version and admitted-comparator counts;
// a row at another version, or with a baseline value lacking those counts, is invalid rather than silently dropped.
function classifyComparisonRow(row: Record<string, unknown>): ComparisonRowClass {
  if (row.calculation_version !== baselineCalculationVersion) return "invalid";
  const system = finite(row.system_value);
  if (!finite(row.baseline_value)) return system ? "baseline_missing" : "both_missing";
  const admitted = finite(row.baseline_observed) && row.baseline_observed > 0 &&
    finite(row.verified_comparators) && row.verified_comparators > 0;
  if (!admitted) return "invalid";
  return system ? "compared" : "system_missing";
}

// Classifies every published comparison row per KPI so a missing system or baseline value is counted, never hidden.
// A row counts as compared only when a system value sits beside a baseline value drawn from at least one admitted comparator.
export function summariseBaselineComparisonRows(rows: Record<string, unknown>[]) {
  const placeholder = (row: Record<string, unknown>) => row.dataset === "NO-SYSTEM-DATA" && row.case_id === null;
  const realIdentity = (row: Record<string, unknown>) => row.dataset !== "NO-SYSTEM-DATA" && nonEmptyId(row.dataset) &&
    nonEmptyId(row.case_id);
  const placeholders = rows.filter(placeholder);
  const supplied = rows.filter(realIdentity);
  const malformedIdentity = rows.length - placeholders.length - supplied.length;
  const seen = new Set<string>();
  let duplicateIdentity = 0;
  for (const row of [...placeholders, ...supplied]) {
    const key = JSON.stringify([row.dataset, row.case_id, row.metric]);
    if (seen.has(key)) duplicateIdentity += 1;
    seen.add(key);
  }
  const metrics = baselineMetrics.map((metric) => {
    const classes = supplied.filter((row) => row.metric === metric).map(classifyComparisonRow);
    const count = (name: ComparisonRowClass) => classes.filter((item) => item === name).length;
    const compared = count("compared");
    return { metric, rows: classes.length, compared, baseline_missing: count("baseline_missing"),
      system_missing: count("system_missing"), both_missing: count("both_missing"), invalid: count("invalid"),
      coverage: classes.length ? compared / classes.length : null };
  });
  const unknownMetric = supplied.filter((row) => !(baselineMetrics as readonly unknown[]).includes(row.metric)).length;
  const sum = (key: "compared" | "invalid") => metrics.reduce((total, item) => total + item[key], 0);
  return { rows: rows.length, system_rows: supplied.length, placeholder_rows: placeholders.length,
    malformed_identity: malformedIdentity, duplicate_identity: duplicateIdentity,
    mixed_placeholder: placeholders.length > 0 && supplied.length > 0,
    compared: sum("compared"), invalid: sum("invalid"), unknown_metric: unknownMetric, metrics };
}

const nonEmptyId = (value: unknown) => typeof value === "string" && value.trim().length > 0;

// Checks whether the evidence written by `fabric-kpis.mjs apply` shows the live report comparing a reviewed baseline with
// system KPIs. Comparison checks use the comparison rows read back from Fabric, not counts from the source snapshot.
export function assessBaselineReportEvidence(evidence: ReportEvidence) {
  const visual = (title: string) => (evidence.dashboard?.visuals ?? []).find((item) => item?.visual === title);
  const external = (evidence.reconciliation ?? []).find((item) => item?.dataset === "EXTERNAL-BASELINE");
  const roundtrip = (external?.checks ?? []).find((check) => check?.id === comparisonRoundtripCheck);
  const raw = evidence.external_baseline?.comparison_rows;
  const rows = Array.isArray(raw) && raw.every((row) => !!row && typeof row === "object") ? raw as Record<string, unknown>[] : null;
  const comparison = rows ? summariseBaselineComparisonRows(rows) : null;
  const checks = [
    { id: "live-report", passed: nonEmptyId(evidence.workspace?.id) && nonEmptyId(evidence.report?.id),
      detail: "Fabric workspace and report identifiers are recorded" },
    { id: "external-source-published", passed: evidence.synthetic === false && !!evidence.external_baseline,
      detail: "an external source snapshot was published, not only the unconfigured placeholder" },
    { id: "external-reconciliation", passed: external?.passed === true && external?.calculation_version === baselineCalculationVersion,
      detail: `external tables round-tripped under ${baselineCalculationVersion}` },
    { id: "comparison-rows-reconciled", passed: !!rows && roundtrip?.passed === true && roundtrip.actualRows === rows.length,
      detail: "the comparison rows in the evidence are the ones read back from Fabric and reconciled" },
    { id: "system-cases", passed: !!comparison && comparison.system_rows > 0,
      detail: "the published comparison contains supplied system cases, not only the no-system-data placeholder" },
    { id: "per-kpi-accounting", passed: !!comparison && comparison.invalid === 0 && comparison.unknown_metric === 0 &&
        comparison.malformed_identity === 0 && comparison.duplicate_identity === 0 && !comparison.mixed_placeholder &&
        comparison.system_rows + comparison.placeholder_rows === comparison.rows &&
        comparison.metrics.every((item) => item.rows > 0 &&
          item.compared + item.baseline_missing + item.system_missing + item.both_missing === item.rows) &&
        comparison.metrics.reduce((total, item) => total + item.rows, 0) === comparison.system_rows,
      detail: "every reconciled row has a well-formed, unique identity, no placeholder sits beside real rows, and each KPI row is compared or explicitly missing; none is invalid or unclassified" },
    { id: "matched-comparison", passed: !!comparison && comparison.compared > 0,
      detail: "at least one system KPI value is shown beside a baseline value from a matched, admitted comparator" },
    { id: "coverage-visual", passed: visual(baselineVisualTitles.coverage)?.passed === true,
      detail: "the served coverage-by-KPI visual matched its source rows" },
    { id: "comparison-visual", passed: visual(baselineVisualTitles.comparison)?.passed === true,
      detail: "the served baseline-versus-system visual matched its source rows" },
    { id: "stored-report", passed: evidence.dashboard?.stored_report_matches_definition === true,
      detail: "the report Fabric holds is the one whose visuals were checked" },
    { id: "rendered-report", passed: evidence.dashboard?.rendered?.status === "exported",
      detail: "a rendered image is available for human inspection" },
    { id: "run-passed", passed: evidence.passed === true, detail: "every reconciliation and dashboard check in the run passed" },
  ];
  return { evidencePassed: checks.every((check) => check.passed), checks, comparison, ownerGates: [...baselineOwnerGates] };
}
