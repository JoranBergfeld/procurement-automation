// Campaign-side projections from product reporting views to the field names the reporting contracts use. They only
// select and rename calculated values; every value comes from the product's /reporting/views responses.
type Any = any;
export type Surface = "kpi-view" | "audit-export";
export type ProjectionId = "KPI-001" | "KPI-002" | "OUTCOME-001" | "OUTCOME-002" | "VALUE-001" | "VALUE-002";

const pick = (value: Any, keys: string[]) => Object.fromEntries(keys.filter((key) => Object.hasOwn(value, key)).map((key) => [key, value[key]]));
const mapValues = (value: Record<string, Any> | undefined, project: (item: Any) => unknown) =>
  value && Object.fromEntries(Object.entries(value).map(([key, item]) => [key, project(item)]));

function kpi001(surface: Surface, e: Any) {
  if (surface === "audit-export") return { "source-observation-population": e["source-observation-population"] };
  return {
    "workflow-rollups": mapValues(e["workflow-rollups"], (w) => ({
      applicable_procedures: w.applicable_procedures,
      buyer_effort_hours_per_procedure: pick(w.buyer_effort_hours_per_procedure,
        ["observed_count", "missing_count", "coverage", "total_active_hours", "mean_observed_hours"]),
      supplier_effort_hours_per_started_response: pick(w.supplier_effort_hours_per_started_response,
        ["started_responses", "observed_count", "missing_count", "coverage", "total_active_hours", "mean_observed_hours", "unsubmitted_started_responses"]),
      full_flow_hours: pick(w.full_flow_hours, ["applicable_signed_procedures", "observed_count", "mean", "median", "durations"]),
      publication_to_signature_hours: pick(w.publication_to_signature_hours, ["applicable_published_signed_procedures", "observed_count",
        "mean", "median", "durations", "excluded_no_publication", "excluded_no_signature", "excluded_missing_dates"]),
    })),
    "timing-rows": e["timing-rows"],
  };
}

function kpi002(surface: Surface, e: Any) {
  if (surface === "audit-export") return { "source-observation-states": e["source-observation-states"] };
  return {
    "workflow-rollups": mapValues(e["workflow-rollups"], (w) => {
      const s = w.supplier_effort_hours_per_started_response, p = w.publication_to_signature_hours;
      return {
        eligible_procedures: w.eligible_procedures,
        buyer_effort_hours_per_procedure: pick(w.buyer_effort_hours_per_procedure,
          ["eligible_count", "observed_count", "missing_count", "coverage", "reported_total_hours", "mean_observed_hours"]),
        // Without a started response the product states whether the class is "not-applicable" or "unknown".
        supplier_effort_hours_per_started_response: s.eligible_started_responses === 0
          ? pick(s, ["eligible_started_responses", "observed_count", "missing_count", "coverage", "status", "reported_total_hours", "mean_observed_hours"])
          : pick(s, ["eligible_started_responses", "observed_count", "missing_count", "coverage", "submitted_count", "unsubmitted_started_count",
            "reported_total_hours", "mean_observed_hours"]),
        full_flow_hours: pick(w.full_flow_hours, ["eligible_signed_procedures", "observed_count", "unavailable_missing_initiation", "mean", "median", "durations"]),
        publication_to_signature_hours: p.status === "not-applicable"
          ? pick(p, ["applicable_published_signed_procedures", "observed_count", "excluded_not_applicable_no_publication", "status", "mean", "median", "durations"])
          : pick(p, ["applicable_published_signed_procedures", "observed_count", "mean", "median", "durations", "excluded_no_publication",
            "excluded_no_signature", "excluded_missing_dates", "excluded_not_applicable_no_publication"]),
      };
    }),
    ...pick(e, ["buyer-effort-rows", "unsubmitted-response-effort-rows", "full-flow-rows", "publication-to-signature-rows"]),
  };
}

// A workflow is projected only when it has one buyer context; fractions from several contexts cannot be added.
function byWorkflow(outcomes: Record<string, Record<string, Any>>, project: (workflow: string, noun: string, value: Any) => unknown) {
  const view: Record<string, unknown> = {};
  for (const [workflow, buyers] of Object.entries(outcomes ?? {})) {
    const entries = Object.values(buyers);
    if (entries.length !== 1) return undefined;
    view[workflow] = project(workflow, workflow.includes("call-off") ? "call_offs" : "procedures", entries[0]);
  }
  return view;
}

function outcome001(surface: Surface, r: Any) {
  if (surface === "audit-export") {
    const cases = r.provenance.observations.cases.map((c: Any) => c.caseId);
    return { "source-provenance": { synthetic_population_id: r.population.id, calculation_version: r.registerCalculationVersion,
      cutoff_id: r.population.cutoffId,
      source_event_ids: r.provenance.events.filter((event: Any) => cases.includes(event.caseId)).map((event: Any) => event.id) } };
  }
  const callOffStatuses = [...new Set(Object.entries(r.outcomes as Record<string, Record<string, Any>>)
    .filter(([workflow]) => workflow.includes("call-off"))
    .flatMap(([, buyers]) => Object.values(buyers).flatMap((b: Any) => b.competition.sme.observedStatuses as string[]))
    .filter((status) => status !== "yes" && status !== "no"))];
  const e = r.effort;
  return {
    "competition-sme-by-workflow": byWorkflow(r.outcomes, (_w, noun, { competition: c }) => ({
      [`applicable_competitive_${noun}`]: c.applicable, submitted_distinct_bidders_by_case: c.bidderCountsByCase,
      distinct_submitted_bidders: c.submittedBidders, [`${noun}_with_exactly_one_submitted_bidder`]: c.exactlyOne,
      exactly_one_bidder_fraction: c.exactlyOneFraction, [`zero_bid_${noun}`]: c.zeroBids,
      [`${noun}_with_known_sme_bid`]: c.sme.knownBidCases, [`${noun}_with_unknown_sme_participation`]: c.sme.unknownCases,
      known_sme_participation_fraction: c.sme.participationFraction,
      bidder_sme_status_counts: { yes: c.sme.yes, no: c.sme.no, unknown: c.sme.unknown },
      known_sme_share_of_bidders_with_known_status: c.sme.knownBidderShare, unknown_sme_status_submitted_bidders: c.sme.unknown })),
    // The label shown for a call-off bidder whose SME status is not sourced as yes or no.
    "call-off-unknown-sme-status": callOffStatuses.length === 1 ? callOffStatuses[0] : undefined,
    "disputes-by-workflow": byWorkflow(r.outcomes, (_w, noun, { disputes: d }) => ({ [`challengeable_${noun}`]: d.applicable,
      formal_review_applications: d.applications, [`applications_per_100_challengeable_${noun}`]: d.per100, pending_applications: d.pending,
      resolved_applications: d.resolved, upheld_resolved_applications: d.upheld, unmatched_applications: d.unmatched,
      upheld_share_of_resolved_applications: d.upheldFraction })),
    "evaluation-overrides-by-workflow": byWorkflow(r.outcomes, (_w, _n, { agent: a }) => ({ recommendations: a.recommendations,
      finalized_recommendations: a.finalized, materially_changed_or_rejected_final_decisions: a.changed, pending_recommendations: a.pending,
      missing_outcomes: a.missing, material_change_share_of_finalized_recommendations: a.changedFraction })),
    "effort-coverage": {
      buyer_effort: { applicable_cases: e.buyer.applicable, reported_case_effort_entries: e.buyer.reported,
        missing_case_effort_entries: e.buyer.missing, coverage_fraction: e.buyer.coverage, missing_effort_value: e.buyer.missingValue },
      supplier_effort: { started_responses: e.supplier.started, submitted_responses: e.supplier.submitted,
        not_submitted_responses: e.supplier.notSubmitted, reported_response_effort_entries: e.supplier.reported,
        missing_response_effort_entries: e.supplier.missing, coverage_fraction: e.supplier.coverage, missing_effort_value: e.supplier.missingValue },
    },
  };
}

function outcome002(surface: Surface, r: Any) {
  const g = r.guardrails;
  if (surface === "kpi-view") return { "compliance-assessment-by-rule": mapValues(g.checks, (c) => c.complianceAssessment) };
  const guardCases = r.provenance.observations.guardCases.map((c: Any) => c.caseId);
  return {
    // Coverage and a compliance assessment are shown for a rule only where some applicable checks returned no result.
    "guardrail-check-summary": mapValues(g.checks, (c) => ({
      applicable_checks: c.applicable, results_returned: c.resultsReturned, passes: c.passes, breaches: c.breaches, inconclusive: c.inconclusive,
      missing_evidence: c.missingEvidence, not_performed: c.notPerformed,
      ...(c.resultsReturned < c.applicable ? { coverage_fraction_with_result: c.coverage, compliance_assessment: c.complianceAssessment } : {}) })),
    "audit-record-statuses": { applicable_concluded_case_records: g.audit.applicable, complete_accessible_and_integrity_verified: g.audit.complete,
      missing_or_inaccessible_required_evidence: g.audit.missing, integrity_checks_not_performed: g.audit.notPerformed, integrity_failures: g.audit.failed },
    "incident-statuses": { suspected_incidents: g.incidents.suspected, confirmed_incidents: g.incidents.confirmed,
      suspected_event_ids: g.incidents.suspectedIds, confirmed_event_ids: g.incidents.confirmedIds },
    "source-provenance": { synthetic_guardrail_population_id: r.population.guardrailId,
      source_event_ids: r.provenance.events.filter((event: Any) => guardCases.includes(event.caseId)).map((event: Any) => event.id),
      suspected_event_ids: g.incidents.suspectedIds, confirmed_event_ids: g.incidents.confirmedIds },
  };
}

const sourceOf = (r: Any, kind: string) => r.provenance.records.filter((record: Any) => record.kind === kind).map((record: Any) => record.id);

function value001(surface: Surface, r: Any) {
  if (surface === "audit-export") return { "source-records": { buyer_effort_source: sourceOf(r, "buyer-effort")[0],
    supplier_effort_source: sourceOf(r, "supplier-effort")[0], comparator_source: sourceOf(r, "comparator")[0],
    cash_mechanism_source: sourceOf(r, "government-spending-avoided")[0], programme_cost_source: sourceOf(r, "programme-cost")[0],
    missing_buyer_reports: r.provenance.missing.buyerReports, missing_supplier_reports: r.provenance.missing.supplierReports } };
  const { buyerEffort: b, supplierEffort: s, comparison: c, finance: f, planning: p } = r;
  // The product has no "selected target" field. The flag is false only when the product says the scenarios are neither a
  // forecast nor weighted (so none is selected); true when it says they are a forecast; otherwise it is unavailable.
  const target = p?.forecastOrExpectedReturn === true ? true
    : p?.forecastOrExpectedReturn === false && /\bunweighted\b/.test(p.classification) ? false : undefined;
  return {
    "buyer-effort": { workflow: r.workflow, buyer_context: r.buyerContext, reported_active_hours: b.reportedActiveHours,
      reported_cases: b.reported, applicable_cases: b.applicable, missing_cases: b.missing, coverage_percent: b.coveragePercent },
    "supplier-effort": { reported_active_hours: s.reportedActiveHours, reported_responses: s.reported,
      applicable_started_responses: s.applicableStartedResponses, missing_responses: s.missing, coverage_percent: s.coveragePercent },
    comparison: { agent_case_hours: c.agentCaseHours, no_agent_case_hours: c.noAgentCaseHours, difference_hours: c.differenceHours,
      difference_classification: c.classification, comparator: c.comparator, attribution: c.attribution },
    "financial-view": { currency: f.currency, evidenced_government_spending_avoided: f.evidencedGovernmentSpendingAvoided,
      incremental_programme_cost: f.incrementalProgrammeCost, supplier_effort_in_government_return: f.supplierEffortInGovernmentReturn,
      freed_hours_automatically_cash: f.freedHoursAutomaticallyCash, attribution: f.agentAttribution },
    "planning-assumptions": target === undefined ? undefined : { effort_percentages: p.effortPercentages, adoption_years: p.adoptionYears,
      classification: p.classification, forecast_or_selected_target: target },
    // Everything the ordinary report states, as text, so a claim anywhere in it can be found.
    claims: JSON.stringify(r),
  };
}

function value002(surface: Surface, r: Any) {
  if (surface === "audit-export") return { "source-records": { buyer_effort_source: sourceOf(r, "buyer-effort")[0],
    supplier_effort_source: sourceOf(r, "supplier-effort")[0], price_sources: sourceOf(r, "contract-price"),
    missing_comparator: r.provenance.missing.comparator, missing_programme_cost: r.provenance.missing.programmeCost,
    missing_cash_savings_evidence: r.provenance.missing.cashSavings } };
  const { buyerEffort: b, supplierEffort: s, comparison: c, finance: f, planning: p, priceAnalysis: price } = r;
  return {
    "observed-effort": { workflow: r.workflow, buyer_context: r.buyerContext, buyer_active_hours: b.reportedActiveHours,
      buyer_reported_cases: b.reported, buyer_applicable_cases: b.applicable, buyer_missing_cases: b.missing, buyer_coverage_percent: b.coveragePercent,
      supplier_active_hours: s.reportedActiveHours, supplier_reported_responses: s.reported,
      supplier_applicable_started_responses: s.applicableStartedResponses, supplier_missing_responses: s.missing,
      supplier_coverage_percent: s.coveragePercent },
    "evidence-and-returns": { comparator: c.comparator, incremental_programme_cost: f.incrementalProgrammeCost,
      evidenced_government_cash_savings: f.evidencedGovernmentSpendingAvoided, agent_attribution: f.agentAttribution,
      roi: f.roi, payback: f.payback, npv: f.npv },
    "capacity-illustration": p?.freedHours ? { freed_hours: p.freedHours.hours, classification: p.freedHours.classification,
      automatically_counted_as_cash: p.freedHours.automaticallyCountedAsCash } : undefined,
    "price-analysis": { currency: price.currency, recorded_prices: price.recordedPrices,
      comparable_quantity_and_quality: price.comparableQuantityAndQuality,
      forecast_purchase_price_savings_as_benefit: price.forecastPurchasePriceSavingsAsBenefit, attributable_price_saving: price.attributablePriceSaving },
    claims: JSON.stringify(r),
  };
}

const PROJECTIONS: Record<ProjectionId, (surface: Surface, evidence: Any) => Record<string, unknown>> = {
  "KPI-001": kpi001, "KPI-002": kpi002, "OUTCOME-001": outcome001, "OUTCOME-002": outcome002, "VALUE-001": value001, "VALUE-002": value002,
};

export function projectContractView(id: ProjectionId, surface: Surface, evidence: unknown): Record<string, unknown> | undefined {
  if (evidence === null || typeof evidence !== "object") return undefined;
  try { return PROJECTIONS[id](surface, evidence); } catch { return undefined; }
}
