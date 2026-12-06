import type { DatabaseSync } from "node:sqlite";
import { calculateKpis, type Unit } from "../officer-workspace/kpis.ts";
import { calculateOutcomes } from "../officer-workspace/outcomes.ts";
import { calculateBusinessCase } from "../officer-workspace/business-case.ts";
import { workspaceReportingEvidence } from "./campaign.ts";
import { deriveTables, populationView, sourceObservations, type Row } from "./fabric-kpis.ts";

export type ReportingViewKind = "kpis" | "outcomes" | "business-case";
export type ReportingViews = { "kpi-view": Record<string, unknown>; "audit-export": Record<string, unknown> };
const ratio = (value: number | null) => value === null ? null : Math.round(value * 1e10) / 1e10;

export function kpiReportingViews(evidence: Unit[], asOf: string): ReportingViews {
  const report = calculateKpis(evidence, asOf);
  const rollups = Object.fromEntries(Object.entries(report.workflows).map(([workflow, w]) => {
    const p = w.publicationToSignature;
    return [workflow, {
      applicable_procedures: w.units, eligible_procedures: w.units,
      buyer_effort_hours_per_procedure: { eligible_count: w.buyer.eligible, observed_count: w.buyer.observed,
        missing_count: w.buyer.missing, coverage: ratio(w.buyer.coverage), total_active_hours: w.buyer.totalHours,
        reported_total_hours: w.buyer.totalHours, mean_observed_hours: w.buyer.meanHours },
      supplier_effort_hours_per_started_response: { started_responses: w.supplier.started,
        eligible_started_responses: w.supplier.started, observed_count: w.supplier.observed, missing_count: w.supplier.missing,
        coverage: ratio(w.supplier.coverage), total_active_hours: w.supplier.totalHours,
        reported_total_hours: w.supplier.totalHours, mean_observed_hours: w.supplier.meanHours,
        submitted_count: w.supplier.submitted, unsubmitted_started_responses: w.supplier.unsubmitted,
        unsubmitted_started_count: w.supplier.unsubmitted, ...(w.supplier.started === 0
          ? { status: w.supplier.populationComplete ? "not-applicable" : "unknown" } : {}) },
      full_flow_hours: { applicable_signed_procedures: w.fullFlow.eligibleSigned, eligible_signed_procedures: w.fullFlow.eligibleSigned,
        observed_count: w.fullFlow.observed, ...(w.fullFlow.missingInitiation ? { unavailable_missing_initiation: w.fullFlow.missingInitiation } : {}),
        mean: w.fullFlow.mean, median: w.fullFlow.median, durations: w.fullFlow.durations },
      publication_to_signature_hours: { applicable_published_signed_procedures: p.applicablePublishedSigned,
        observed_count: p.observed, mean: p.mean, median: p.median, durations: p.durations,
        excluded_no_publication: p.missingPublication, excluded_no_signature: p.missingSignature,
        excluded_missing_dates: p.invalidOrder, excluded_unknown_applicability: p.unknownApplicability,
        unknown_applicability: p.unknownApplicability,
        ...(p.notApplicable ? { excluded_not_applicable_no_publication: p.notApplicable } : {}),
        ...(w.units > 0 && p.notApplicable === w.units ? { status: "not-applicable" } : {}) },
    }];
  }));
  const metrics = deriveTables("selected-report", evidence, asOf).unit_metrics;
  const hours = (row: Row) => ({ status: row.status, hours: row.hours });
  const byCase = (metric: string, keep: (row: Row) => boolean = () => true) => {
    const rows: Record<string, Row[]> = {};
    for (const row of metrics) if (row.metric === metric && keep(row)) (rows[String(row.case_id)] ??= []).push(row);
    return Object.fromEntries(Object.entries(rows).filter(([, own]) => own.length === 1).map(([id, own]) => [id, hours(own[0])]));
  };
  const states: Record<string, Record<string, unknown>> = {};
  for (const row of metrics) {
    if (row.status !== "missing" && row.status !== "not-applicable") continue;
    const key = row.metric === "buyer-effort" ? "buyer_effort"
      : row.metric === "supplier-effort" ? `started_${row.submitted ? "submitted" : "unsubmitted"}_supplier_response_effort`
        : row.metric === "initiation" || row.metric === "publication" ? row.metric : null;
    if (key) (states[String(row.case_id)] ??= {})[key] = row.metric === "initiation" || row.metric === "publication"
      ? { status: row.status, instant: row.instant } : hours(row);
  }
  return {
    "kpi-view": { "workflow-rollups": rollups, "timing-rows": Object.fromEntries(report.units.map((unit) => [unit.id,
      { full_flow_hours: unit.fullFlow.hours, publication_to_signature_hours: unit.publicationToSignature.hours }])),
      "buyer-effort-rows": byCase("buyer-effort"),
      "unsubmitted-response-effort-rows": byCase("supplier-effort", (row) => row.submitted === false),
      "full-flow-rows": byCase("full-flow"), "publication-to-signature-rows": byCase("publication-to-signature") },
    "audit-export": { "source-observation-population": populationView(sourceObservations("selected-report", evidence)),
      "source-observation-states": states },
  };
}

export function outcomeReportingViews(report: ReturnType<typeof calculateOutcomes>): ReportingViews {
  return { "kpi-view": { "outcomes-by-workflow-and-buyer": report.outcomes, "effort-coverage": report.effort,
    "compliance-assessment-by-rule": Object.fromEntries(Object.entries(report.guardrails.checks)
      .map(([rule, check]) => [rule, check.complianceAssessment])) },
  "audit-export": { "guardrail-check-summary": report.guardrails.checks, "audit-record-statuses": report.guardrails.audit,
    "incident-statuses": report.guardrails.incidents, "source-provenance": report.provenance } };
}

export function businessCaseReportingViews(report: ReturnType<typeof calculateBusinessCase>): ReportingViews {
  const group = report.classes.length === 1 ? report.classes[0] : undefined;
  const { provenance: _provenance, ...ordinary } = report;
  const oneSource = (kind: string) => {
    const records = report.provenance.records.filter((record) => record.kind === kind && record.active);
    return records.length === 1 ? records[0].id : undefined;
  };
  return {
    "kpi-view": {
      ...(group ? { "buyer-effort": group.buyerEffort, "supplier-effort": group.supplierEffort,
        "observed-effort": { workflow: group.workflow, buyer_context: group.buyerContext,
          buyer_active_hours: group.buyerEffort.reportedActiveHours, supplier_active_hours: group.supplierEffort.reportedActiveHours } } : {}),
      comparison: report.comparison, "financial-view": report.finance, "evidence-and-returns": report.finance,
      "price-analysis": report.priceAnalysis, claims: JSON.stringify(ordinary),
    },
    "audit-export": { "source-records": { buyer_effort_source: oneSource("buyer-effort"),
      supplier_effort_source: oneSource("supplier-effort"), ...report.provenance.missing } },
  };
}

export function reportingViews(db: DatabaseSync, kind: ReportingViewKind, asOf: string, references: string[]): ReportingViews {
  const evidence = workspaceReportingEvidence(db, references, asOf);
  if (kind === "kpis") return kpiReportingViews(evidence.units.map((unit) => unit.kpi), asOf);
  if (kind === "outcomes") return outcomeReportingViews(calculateOutcomes(evidence));
  return businessCaseReportingViews(calculateBusinessCase(evidence));
}
