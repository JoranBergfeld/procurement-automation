import { createHash } from "node:crypto";
import { baselineMetrics, baselineStartDate, compareExternalBaseline, hasCompleteMatchDimensions, type BaselineSnapshot, type SystemCase } from "./external-baseline.ts";
import { coerceRow, toParquet, type FabricPort, type Row } from "./fabric-kpis.ts";

export type BaselineTables = Record<"external_baseline_observations" | "external_baseline_coverage" | "external_baseline_comparisons", Row[]>;

export function baselineFabricTables(snapshot: BaselineSnapshot | null, systems: SystemCase[], fallbackAsOf: string): BaselineTables {
  const fallback: BaselineSnapshot = { asOf: fallbackAsOf, source: { id: "not-configured", url: "not-configured", licence: "not-established" }, records: [] };
  const data = snapshot ?? fallback;
  const comparisons: Row[] = compareExternalBaseline(data, systems).map((row, seq) => ({
    seq, ...row, ...(snapshot ? {} : { as_of: null, source: null, source_url: null, source_licence: null,
      source_licence_url: null, source_query: null, source_version: null, publication_date_basis: null,
      baseline_eligible: null, baseline_observed: null,
      baseline_unknown_applicability: null, matched_records: null, no_agent_sourced: null, no_agent_unknown: null,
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
      agent_use: record.agentUse, agent_use_evidence: record.agentUseEvidence ?? null, metric,
      eligibility: item?.eligibility ?? "unknown", value: item?.value ?? null, definition: item?.definition ?? null };
  })).map((row, seq) => ({ ...row, seq }));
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
      status: snapshot ? definitions.length > 1 ? "mixed source definitions; value withheld" : "external candidates; no-agent status and reform timing may be unverified"
        : "external baseline not configured" };
  });
  if (!comparisons.length) {
    for (const [seq, metric] of baselineMetrics.entries()) comparisons.push({
      seq, dataset: "NO-SYSTEM-DATA", case_id: null, metric, as_of: snapshot?.asOf ?? null, system_as_of: null,
      calculation_version: "external-baseline-v1", context_source: null, system_publication_date: null,
      system_initiation_date: null, system_source_record_id: null, system_agent_assisted: null, source: snapshot?.source.id ?? null,
      source_url: snapshot?.source.url ?? null, source_licence: snapshot?.source.licence ?? null,
      source_licence_url: snapshot?.source.licenceUrl ?? null, source_query: snapshot?.source.query ?? null,
      source_version: snapshot?.source.version ?? null, publication_date_basis: snapshot?.source.publicationDateBasis ?? null,
      procedure_type: null, value_band: null, contract_nature: null, buyer_type: null, period: null,
      system_value: null, system_eligible: null, system_observed: null, system_coverage: null, system_definition: null,
      baseline_value: null, baseline_eligible: null, baseline_observed: null, baseline_unknown_applicability: null,
      baseline_coverage: null, baseline_definition: null, definition_status: "definition comparison unavailable",
      matched_records: null, no_agent_sourced: null, no_agent_unknown: null, match_status: "no system data supplied",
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
