// Read-only views in the shape the approved reporting contracts name: field names and which fields appear follow
// each contract's view; every value is computed here from the calculators' output. Nothing is taken from a
// contract's expected values. A view that cannot be derived is left out, so its check stays inconclusive.
import type { DatabaseSync } from "node:sqlite";
import { declaredEffort } from "../officer-workspace/effort.ts";
import { calculateKpis, journeyKpiEvidence, kpiJourneys, type Unit } from "../officer-workspace/kpis.ts";
import { calculateOutcomes, syntheticOutcomes } from "../officer-workspace/outcomes.ts";
import { calculateBusinessCase, syntheticBusinessCase } from "../officer-workspace/business-case.ts";
import { populationView, sourceObservations, timingStatus } from "./fabric-kpis.ts";

export const contractViewIds = ["KPI-001", "KPI-002", "OUTCOME-001", "OUTCOME-002", "VALUE-001", "VALUE-002"] as const;
export type ContractViewId = typeof contractViewIds[number];
export type ContractViews = { "kpi-view": Record<string, unknown>; "audit-export": Record<string, unknown> };

// Ratios are shown to ten decimal places.
const ratio = (value: number | null) => value === null ? null : Math.round(value * 1e10) / 1e10;

function kpi001(evidence: Unit[], asOf: string): ContractViews {
  const report = calculateKpis(evidence, asOf);
  const rollups = Object.fromEntries(Object.entries(report.workflows).map(([workflow, w]) => [workflow, {
    applicable_procedures: w.units,
    buyer_effort_hours_per_procedure: { observed_count: w.buyer.observed, missing_count: w.buyer.missing, coverage: ratio(w.buyer.coverage),
      total_active_hours: w.buyer.totalHours, mean_observed_hours: w.buyer.meanHours },
    supplier_effort_hours_per_started_response: { started_responses: w.supplier.started, observed_count: w.supplier.observed,
      missing_count: w.supplier.missing, coverage: ratio(w.supplier.coverage), total_active_hours: w.supplier.totalHours,
      mean_observed_hours: w.supplier.meanHours, unsubmitted_started_responses: w.supplier.unsubmitted },
    full_flow_hours: { applicable_signed_procedures: w.fullFlow.eligibleSigned, observed_count: w.fullFlow.observed,
      mean: w.fullFlow.mean, median: w.fullFlow.median, durations: w.fullFlow.durations },
    publication_to_signature_hours: { applicable_published_signed_procedures: w.publicationToSignature.applicablePublishedSigned,
      observed_count: w.publicationToSignature.observed, mean: w.publicationToSignature.mean, median: w.publicationToSignature.median,
      durations: w.publicationToSignature.durations, excluded_no_publication: w.publicationToSignature.missingPublication,
      excluded_no_signature: w.publicationToSignature.missingSignature, excluded_missing_dates: w.publicationToSignature.invalidOrder },
  }]));
  return {
    "kpi-view": { "workflow-rollups": rollups, "timing-rows": Object.fromEntries(report.units.map((u) => [u.id,
      { full_flow_hours: u.fullFlow.hours, publication_to_signature_hours: u.publicationToSignature.hours }])) },
    "audit-export": { "source-observation-population": populationView(sourceObservations("KPI-001", evidence)) },
  };
}

function kpi002(evidence: Unit[], asOf: string): ContractViews {
  const report = calculateKpis(evidence, asOf);
  const rollups = Object.fromEntries(Object.entries(report.workflows).map(([workflow, w]) => {
    const p = w.publicationToSignature;
    return [workflow, {
      eligible_procedures: w.units,
      buyer_effort_hours_per_procedure: { eligible_count: w.buyer.eligible, observed_count: w.buyer.observed, missing_count: w.buyer.missing,
        coverage: ratio(w.buyer.coverage), reported_total_hours: w.buyer.totalHours, mean_observed_hours: w.buyer.meanHours },
      // With no started response the metric does not apply: it carries a status instead of submission counts.
      supplier_effort_hours_per_started_response: w.supplier.started === 0
        ? { eligible_started_responses: 0, observed_count: w.supplier.observed, missing_count: w.supplier.missing, coverage: ratio(w.supplier.coverage),
          status: "not-applicable", reported_total_hours: w.supplier.totalHours, mean_observed_hours: w.supplier.meanHours }
        : { eligible_started_responses: w.supplier.started, observed_count: w.supplier.observed, missing_count: w.supplier.missing,
          coverage: ratio(w.supplier.coverage), submitted_count: w.supplier.submitted, unsubmitted_started_count: w.supplier.unsubmitted,
          reported_total_hours: w.supplier.totalHours, mean_observed_hours: w.supplier.meanHours },
      // A missing-initiation count appears only when it explains a gap between signed and observed procedures.
      full_flow_hours: { eligible_signed_procedures: w.fullFlow.eligibleSigned, observed_count: w.fullFlow.observed,
        ...(w.fullFlow.missingInitiation ? { unavailable_missing_initiation: w.fullFlow.missingInitiation } : {}),
        mean: w.fullFlow.mean, median: w.fullFlow.median, durations: w.fullFlow.durations },
      // Where no procedure in the class is published, the interval does not apply and only that exclusion is shown.
      publication_to_signature_hours: p.notApplicable === w.units
        ? { applicable_published_signed_procedures: p.applicablePublishedSigned, observed_count: p.observed,
          excluded_not_applicable_no_publication: p.notApplicable, status: "not-applicable", mean: p.mean, median: p.median, durations: p.durations }
        : { applicable_published_signed_procedures: p.applicablePublishedSigned, observed_count: p.observed, mean: p.mean, median: p.median,
          durations: p.durations, excluded_no_publication: p.missingPublication, excluded_no_signature: p.missingSignature,
          excluded_missing_dates: p.invalidOrder, ...(p.notApplicable ? { excluded_not_applicable_no_publication: p.notApplicable } : {}) },
    }];
  }));
  const row = (item: { status: string; hours: number | null }) => ({ status: item.status, hours: item.hours });
  const timing = (item: { status: string; hours: number | null }) => ({ status: timingStatus(item.status), hours: item.hours });
  const unsubmitted = (u: typeof report.units[number]) => u.responses.filter((r) => !r.submitted);
  // The audit projection lists, per case, only the source observations that are missing or not applicable.
  const states: Record<string, Record<string, unknown>> = {};
  for (const u of report.units) {
    const state: Record<string, unknown> = {};
    if (u.buyer.status === "missing") state.buyer_effort = row(u.buyer);
    for (const r of u.responses) if (r.effort.status === "missing")
      state[`started_${r.submitted ? "submitted" : "unsubmitted"}_supplier_response_effort`] = row(r.effort);
    if (!u.initiation) state.initiation = { status: "missing", instant: null };
    if (u.publicationApplicable === false) state.publication = { status: "not-applicable", instant: null };
    else if (u.publicationApplicable === true && !u.publication) state.publication = { status: "missing", instant: null };
    if (Object.keys(state).length) states[u.id] = state;
  }
  return {
    "kpi-view": {
      "workflow-rollups": rollups,
      "buyer-effort-rows": Object.fromEntries(report.units.map((u) => [u.id, row(u.buyer)])),
      "unsubmitted-response-effort-rows": Object.fromEntries(report.units.filter((u) => unsubmitted(u).length === 1)
        .map((u) => [u.id, row(unsubmitted(u)[0].effort)])),
      "full-flow-rows": Object.fromEntries(report.units.map((u) => [u.id, timing(u.fullFlow)])),
      "publication-to-signature-rows": Object.fromEntries(report.units.map((u) => [u.id, timing(u.publicationToSignature)])),
    },
    "audit-export": { "source-observation-states": states },
  };
}

type Outcomes = ReturnType<typeof calculateOutcomes>;
// A workflow is projected only when it has one buyer context; fractions from several contexts cannot be added.
function byWorkflow(report: Outcomes, project: (workflow: string, buyer: string, noun: string, value: any) => unknown) {
  const view: Record<string, unknown> = {};
  for (const [workflow, buyers] of Object.entries(report.outcomes)) {
    const entries = Object.entries(buyers);
    if (entries.length !== 1) return undefined;
    view[workflow] = project(workflow, entries[0][0], workflow.includes("call-off") ? "call_offs" : "procedures", entries[0][1]);
  }
  return view;
}

function outcome001(report: Outcomes): ContractViews {
  const seen = report.provenance.observations;
  const callOffStatuses = [...new Set(seen.bids.filter((b) => seen.cases.some((c) => c.caseId === b.caseId && c.workflow.includes("call-off")) &&
    b.sme !== "yes" && b.sme !== "no").map((b) => b.sme))];
  const present = <T>(values: (T | null)[]) => values.filter((v): v is T => v !== null);
  return {
    "kpi-view": {
      "competition-sme-by-workflow": byWorkflow(report, (workflow, buyer, noun, { competition: c }) => {
        const cases = seen.cases.filter((x) => x.workflow === workflow && x.buyer === buyer && x.competitive === true).map((x) => x.caseId);
        return { [`applicable_competitive_${noun}`]: c.applicable,
          submitted_distinct_bidders_by_case: Object.fromEntries(cases.map((id, i) => [id, c.bidderCounts[i]])),
          distinct_submitted_bidders: c.submittedBidders, [`${noun}_with_exactly_one_submitted_bidder`]: c.exactlyOne,
          exactly_one_bidder_fraction: c.exactlyOneFraction, [`zero_bid_${noun}`]: c.zeroBids,
          [`${noun}_with_known_sme_bid`]: c.sme.knownBidCases, [`${noun}_with_unknown_sme_participation`]: c.sme.unknownCases,
          known_sme_participation_fraction: c.sme.participationFraction,
          bidder_sme_status_counts: { yes: c.sme.yes, no: c.sme.no, unknown: c.sme.unknown },
          known_sme_share_of_bidders_with_known_status: c.sme.knownBidderShare, unknown_sme_status_submitted_bidders: c.sme.unknown };
      }),
      // The label shown for a call-off bidder whose SME status is not sourced as yes or no.
      "call-off-unknown-sme-status": callOffStatuses.length === 1 ? callOffStatuses[0] : undefined,
      "disputes-by-workflow": byWorkflow(report, (_w, _b, noun, { disputes: d }) => ({ [`challengeable_${noun}`]: d.applicable,
        formal_review_applications: d.applications, [`applications_per_100_challengeable_${noun}`]: d.per100, pending_applications: d.pending,
        resolved_applications: d.resolved, upheld_resolved_applications: d.upheld, unmatched_applications: d.unmatched,
        upheld_share_of_resolved_applications: d.upheldFraction })),
      "evaluation-overrides-by-workflow": byWorkflow(report, (_w, _b, _n, { agent: a }) => ({ recommendations: a.recommendations,
        finalized_recommendations: a.finalized, materially_changed_or_rejected_final_decisions: a.changed, pending_recommendations: a.pending,
        missing_outcomes: a.missing, material_change_share_of_finalized_recommendations: a.changedFraction })),
      "effort-coverage": {
        buyer_effort: { applicable_cases: report.effort.buyer.applicable, reported_case_effort_entries: report.effort.buyer.reported,
          missing_case_effort_entries: report.effort.buyer.missing, coverage_fraction: report.effort.buyer.coverage,
          missing_effort_value: report.effort.buyer.missingValue },
        supplier_effort: { started_responses: report.effort.supplier.started, submitted_responses: report.effort.supplier.submitted,
          not_submitted_responses: report.effort.supplier.notSubmitted, reported_response_effort_entries: report.effort.supplier.reported,
          missing_response_effort_entries: report.effort.supplier.missing, coverage_fraction: report.effort.supplier.coverage,
          missing_effort_value: report.effort.supplier.missingValue },
      },
    },
    "audit-export": { "source-provenance": { synthetic_population_id: report.population.id, calculation_version: report.calculationVersion,
      cutoff_id: report.population.cutoffId,
      source_event_ids: [...seen.cases.map((c) => c.id), ...seen.bids.map((b) => b.id), ...seen.bids.map((b) => b.smeEventId),
        ...seen.reviews.map((r) => r.id), ...seen.recommendations.map((r) => r.id), ...present(seen.recommendations.map((r) => r.outcomeEventId)),
        ...present(seen.cases.map((c) => c.buyerEffortId)), ...seen.responses.map((r) => r.id), ...present(seen.responses.map((r) => r.effortId))] } },
  };
}

function outcome002(report: Outcomes): ContractViews {
  const { guardrails } = report, seen = report.provenance.observations;
  const rules = [...new Set(seen.checks.map((c) => c.rule))];
  return {
    "kpi-view": { "compliance-assessment-by-rule": Object.fromEntries(Object.entries(guardrails.checks).map(([rule, c]) => [rule, c.complianceAssessment])) },
    "audit-export": {
      // Coverage and a compliance assessment are shown for a rule only where some applicable checks returned no result.
      "guardrail-check-summary": Object.fromEntries(Object.entries(guardrails.checks).map(([rule, c]) => [rule, {
        applicable_checks: c.applicable, results_returned: c.resultsReturned, passes: c.passes, breaches: c.breaches, inconclusive: c.inconclusive,
        missing_evidence: c.missingEvidence, not_performed: c.notPerformed,
        ...(c.resultsReturned < c.applicable ? { coverage_fraction_with_result: c.coverage, compliance_assessment: c.complianceAssessment } : {}) }])),
      "audit-record-statuses": { applicable_concluded_case_records: guardrails.audit.applicable,
        complete_accessible_and_integrity_verified: guardrails.audit.complete, missing_or_inaccessible_required_evidence: guardrails.audit.missing,
        integrity_checks_not_performed: guardrails.audit.notPerformed, integrity_failures: guardrails.audit.failed },
      "incident-statuses": { suspected_incidents: guardrails.incidents.suspected, confirmed_incidents: guardrails.incidents.confirmed,
        suspected_event_ids: guardrails.incidents.suspectedIds, confirmed_event_ids: guardrails.incidents.confirmedIds },
      "source-provenance": { synthetic_guardrail_population_id: report.population.guardrailId,
        source_event_ids: [...rules.flatMap((rule) => seen.checks.filter((c) => c.rule === rule).map((c) => c.id)),
          ...seen.audits.map((a) => a.id), ...seen.incidents.map((i) => i.id)],
        suspected_event_ids: guardrails.incidents.suspectedIds, confirmed_event_ids: guardrails.incidents.confirmedIds },
    },
  };
}

type BusinessCase = ReturnType<typeof calculateBusinessCase>;
const sourceOf = (report: BusinessCase, kind: string) => report.provenance.records.filter((r) => r.kind === kind).map((r) => r.id);
// Everything the ordinary view states, as text, so a claim anywhere in it can be found.
const claims = ({ provenance: _provenance, ...ordinary }: BusinessCase) => JSON.stringify(ordinary);

function value001(report: BusinessCase): ContractViews {
  const { buyerEffort: b, supplierEffort: s, comparison: c, finance: f, planning: p } = report;
  return {
    "kpi-view": {
      "buyer-effort": { workflow: report.workflow, buyer_context: report.buyerContext, reported_active_hours: b.reportedActiveHours,
        reported_cases: b.reported, applicable_cases: b.applicable, missing_cases: b.missing, coverage_percent: b.coveragePercent },
      "supplier-effort": { reported_active_hours: s.reportedActiveHours, reported_responses: s.reported,
        applicable_started_responses: s.applicableStartedResponses, missing_responses: s.missing, coverage_percent: s.coveragePercent },
      comparison: { agent_case_hours: c.agentCaseHours, no_agent_case_hours: c.noAgentCaseHours, difference_hours: c.differenceHours,
        difference_classification: c.classification, comparator: c.comparator, attribution: c.attribution },
      "financial-view": { currency: f.currency, evidenced_government_spending_avoided: f.evidencedGovernmentSpendingAvoided,
        incremental_programme_cost: f.incrementalProgrammeCost, supplier_effort_in_government_return: f.supplierEffortInGovernmentReturn,
        freed_hours_automatically_cash: f.freedHoursAutomaticallyCash, attribution: f.agentAttribution },
      "planning-assumptions": { effort_percentages: p.effortPercentages, adoption_years: p.adoptionYears, classification: p.classification,
        forecast_or_selected_target: p.forecastOrExpectedReturn },
      claims: claims(report),
    },
    "audit-export": { "source-records": { buyer_effort_source: sourceOf(report, "buyer-effort")[0], supplier_effort_source: sourceOf(report, "supplier-effort")[0],
      comparator_source: sourceOf(report, "comparator")[0], cash_mechanism_source: sourceOf(report, "government-spending-avoided")[0],
      programme_cost_source: sourceOf(report, "programme-cost")[0], missing_buyer_reports: report.provenance.missing.buyerReports,
      missing_supplier_reports: report.provenance.missing.supplierReports } },
  };
}

function value002(report: BusinessCase): ContractViews {
  const { buyerEffort: b, supplierEffort: s, comparison: c, finance: f, planning: p, priceAnalysis: price } = report;
  return {
    "kpi-view": {
      "observed-effort": { workflow: report.workflow, buyer_context: report.buyerContext, buyer_active_hours: b.reportedActiveHours,
        buyer_reported_cases: b.reported, buyer_applicable_cases: b.applicable, buyer_missing_cases: b.missing, buyer_coverage_percent: b.coveragePercent,
        supplier_active_hours: s.reportedActiveHours, supplier_reported_responses: s.reported,
        supplier_applicable_started_responses: s.applicableStartedResponses, supplier_missing_responses: s.missing,
        supplier_coverage_percent: s.coveragePercent },
      "evidence-and-returns": { comparator: c.comparator, incremental_programme_cost: f.incrementalProgrammeCost,
        evidenced_government_cash_savings: f.evidencedGovernmentSpendingAvoided, agent_attribution: f.agentAttribution,
        roi: f.roi, payback: f.payback, npv: f.npv },
      "capacity-illustration": p.freedHours ? { freed_hours: p.freedHours.hours, classification: p.freedHours.classification,
        automatically_counted_as_cash: p.freedHours.automaticallyCountedAsCash } : undefined,
      "price-analysis": { currency: price.currency, recorded_prices: price.recordedPrices,
        comparable_quantity_and_quality: price.comparableQuantityAndQuality,
        forecast_purchase_price_savings_as_benefit: price.forecastPurchasePriceSavingsAsBenefit, attributable_price_saving: price.attributablePriceSaving },
      claims: claims(report),
    },
    "audit-export": { "source-records": { buyer_effort_source: sourceOf(report, "buyer-effort")[0], supplier_effort_source: sourceOf(report, "supplier-effort")[0],
      price_sources: sourceOf(report, "contract-price"), missing_comparator: report.provenance.missing.comparator,
      missing_programme_cost: report.provenance.missing.programmeCost, missing_cash_savings_evidence: report.provenance.missing.cashSavings } },
  };
}

export function contractViews(db: DatabaseSync, id: ContractViewId, asOf: string): ContractViews {
  if (id === "KPI-001" || id === "KPI-002") {
    // Timing events and the other side's effort are planted; the journey side's effort is what was declared in this workspace.
    const { reports, complete } = declaredEffort(db, kpiJourneys[id].cases);
    const evidence = journeyKpiEvidence(id, reports, complete);
    return id === "KPI-001" ? kpi001(evidence, asOf) : kpi002(evidence, asOf);
  }
  if (id === "OUTCOME-001") return outcome001(calculateOutcomes(syntheticOutcomes()));
  if (id === "OUTCOME-002") return outcome002(calculateOutcomes(syntheticOutcomes()));
  return id === "VALUE-001" ? value001(calculateBusinessCase(syntheticBusinessCase(id))) : value002(calculateBusinessCase(syntheticBusinessCase(id)));
}
