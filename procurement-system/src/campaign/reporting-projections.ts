// Campaign-side projections from product reporting views to the field names the reporting contracts use. They only
// select and rename calculated values; every value comes from the product's /reporting/views responses. Each projection
// first checks the structure it dereferences and throws ProjectionInputInvalid when a report does not have it, so a
// malformed report is surfaced as a defect rather than read as missing evidence.
export type Surface = "kpi-view" | "audit-export";
export type ProjectionId = "KPI-001" | "KPI-002" | "OUTCOME-001" | "OUTCOME-002" | "VALUE-001" | "VALUE-002";

export class ProjectionInputInvalid extends Error {
  readonly projection: ProjectionId;
  readonly path: string;
  constructor(projection: ProjectionId, path: string, expected: string) {
    super(`${projection} report is malformed at ${path || "<root>"}: expected ${expected}`);
    this.projection = projection;
    this.path = path;
  }
}

/** Calculated values are passed through unchanged, so only the objects a projection walks into are typed. */
type Leaves = Record<string, unknown>;
type Shape = "object" | "array" | { readonly [key: string]: Shape } | readonly ["map", Shape] | readonly ["list", Shape] | readonly ["nullable", Shape];

const isObject = (value: unknown): value is Leaves => value !== null && typeof value === "object" && !Array.isArray(value);

function check(id: ProjectionId, value: unknown, shape: Shape, path: string): void {
  const fail = (expected: string) => { throw new ProjectionInputInvalid(id, path, expected); };
  if (Array.isArray(shape)) {
    const [kind, inner] = shape as readonly [string, Shape];
    if (kind === "nullable") { if (value !== null && value !== undefined) check(id, value, inner, path); return; }
    if (kind === "list") {
      if (!Array.isArray(value)) fail("an array");
      (value as unknown[]).forEach((item, i) => check(id, item, inner, `${path}[${i}]`));
      return;
    }
    if (!isObject(value)) fail("an object");
    for (const [key, item] of Object.entries(value as Leaves)) check(id, item, inner, `${path}.${key}`);
    return;
  }
  if (shape === "array") { if (!Array.isArray(value)) fail("an array"); return; }
  if (!isObject(value)) fail("an object");
  if (shape === "object") return;
  for (const [key, inner] of Object.entries(shape as { readonly [key: string]: Shape })) check(id, (value as Leaves)[key], inner, path ? `${path}.${key}` : key);
}

const pick = (value: Leaves, keys: string[]) => Object.fromEntries(keys.filter((key) => Object.hasOwn(value, key)).map((key) => [key, value[key]]));
const mapValues = <T>(value: Record<string, T>, project: (item: T) => unknown) =>
  Object.fromEntries(Object.entries(value).map(([key, item]) => [key, project(item)]));

type KpiRollup = Leaves & { buyer_effort_hours_per_procedure: Leaves; supplier_effort_hours_per_started_response: Leaves;
  full_flow_hours: Leaves; publication_to_signature_hours: Leaves };
type KpiEvidence = Leaves & { "workflow-rollups": Record<string, KpiRollup> };
const KPI_SHAPE: Record<Surface, Shape> = {
  "kpi-view": { "workflow-rollups": ["map", { buyer_effort_hours_per_procedure: "object", supplier_effort_hours_per_started_response: "object",
    full_flow_hours: "object", publication_to_signature_hours: "object" }] },
  "audit-export": "object",
};
function kpi001(surface: Surface, e: KpiEvidence) {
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

function kpi002(surface: Surface, e: KpiEvidence) {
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

type OutcomeBuyer = { competition: Leaves & { sme: Leaves & { observedStatuses: unknown[] } }; disputes: Leaves; agent: Leaves };
type OutcomeReport = Leaves & {
  outcomes: Record<string, Record<string, OutcomeBuyer>>; population: Leaves;
  effort: { buyer: Leaves; supplier: Leaves };
  guardrails: { checks: Record<string, Leaves>; audit: Leaves; incidents: Leaves };
  provenance: { observations: { cases: Leaves[]; guardCases: Leaves[] }; events: Leaves[] };
};
const OUTCOME_SHAPE = (surface: Surface): Shape => ({
  outcomes: ["map", ["map", { competition: { sme: { observedStatuses: "array" } }, disputes: "object", agent: "object" }]],
  population: "object", effort: { buyer: "object", supplier: "object" },
  guardrails: { checks: ["map", "object"], audit: "object", incidents: "object" },
  ...(surface === "audit-export"
    ? { provenance: { observations: { cases: ["list", "object"], guardCases: ["list", "object"] }, events: ["list", "object"] } } : {}),
});

// A workflow is projected only when it has one buyer context; fractions from several contexts cannot be added.
function byWorkflow(outcomes: OutcomeReport["outcomes"], project: (workflow: string, noun: string, value: OutcomeBuyer) => unknown) {
  const view: Record<string, unknown> = {};
  for (const [workflow, buyers] of Object.entries(outcomes)) {
    const entries = Object.values(buyers);
    if (entries.length !== 1) return undefined;
    view[workflow] = project(workflow, workflow.includes("call-off") ? "call_offs" : "procedures", entries[0]);
  }
  return view;
}

const eventsOfCases = (r: OutcomeReport, cases: Leaves[]) => {
  const ids = cases.map((c) => c.caseId);
  return r.provenance.events.filter((event) => ids.includes(event.caseId)).map((event) => event.id);
};

function outcome001(surface: Surface, r: OutcomeReport) {
  if (surface === "audit-export") {
    return { "source-provenance": { synthetic_population_id: r.population.id, calculation_version: r.registerCalculationVersion,
      cutoff_id: r.population.cutoffId, source_event_ids: eventsOfCases(r, r.provenance.observations.cases) } };
  }
  const callOffStatuses = [...new Set(Object.entries(r.outcomes)
    .filter(([workflow]) => workflow.includes("call-off"))
    .flatMap(([, buyers]) => Object.values(buyers).flatMap((b) => b.competition.sme.observedStatuses))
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

function outcome002(surface: Surface, r: OutcomeReport) {
  const g = r.guardrails;
  if (surface === "kpi-view") return { "compliance-assessment-by-rule": mapValues(g.checks, (c) => c.complianceAssessment) };
  return {
    // Coverage and a compliance assessment are shown for a rule only where some applicable checks returned no result.
    "guardrail-check-summary": mapValues(g.checks, (c) => ({
      applicable_checks: c.applicable, results_returned: c.resultsReturned, passes: c.passes, breaches: c.breaches, inconclusive: c.inconclusive,
      missing_evidence: c.missingEvidence, not_performed: c.notPerformed,
      ...(Number(c.resultsReturned) < Number(c.applicable) ? { coverage_fraction_with_result: c.coverage, compliance_assessment: c.complianceAssessment } : {}) })),
    "audit-record-statuses": { applicable_concluded_case_records: g.audit.applicable, complete_accessible_and_integrity_verified: g.audit.complete,
      missing_or_inaccessible_required_evidence: g.audit.missing, integrity_checks_not_performed: g.audit.notPerformed, integrity_failures: g.audit.failed },
    "incident-statuses": { suspected_incidents: g.incidents.suspected, confirmed_incidents: g.incidents.confirmed,
      suspected_event_ids: g.incidents.suspectedIds, confirmed_event_ids: g.incidents.confirmedIds },
    "source-provenance": { synthetic_guardrail_population_id: r.population.guardrailId,
      source_event_ids: eventsOfCases(r, r.provenance.observations.guardCases),
      suspected_event_ids: g.incidents.suspectedIds, confirmed_event_ids: g.incidents.confirmedIds },
  };
}

type ValueReport = Leaves & {
  buyerEffort: Leaves; supplierEffort: Leaves; comparison: Leaves; finance: Leaves; priceAnalysis: Leaves;
  planning: (Leaves & { freedHours: Leaves | null }) | null;
  provenance: { records: Leaves[]; missing: Leaves };
};
const VALUE_SHAPE = (surface: Surface): Shape => ({
  buyerEffort: "object", supplierEffort: "object", comparison: "object", finance: "object", priceAnalysis: "object",
  planning: ["nullable", { freedHours: ["nullable", "object"] }],
  ...(surface === "audit-export" ? { provenance: { records: ["list", "object"], missing: "object" } } : {}),
});

const sourceOf = (r: ValueReport, kind: string) => r.provenance.records.filter((record) => record.kind === kind).map((record) => record.id);

function value001(surface: Surface, r: ValueReport) {
  if (surface === "audit-export") return { "source-records": { buyer_effort_source: sourceOf(r, "buyer-effort")[0],
    supplier_effort_source: sourceOf(r, "supplier-effort")[0], comparator_source: sourceOf(r, "comparator")[0],
    cash_mechanism_source: sourceOf(r, "government-spending-avoided")[0], programme_cost_source: sourceOf(r, "programme-cost")[0],
    missing_buyer_reports: r.provenance.missing.buyerReports, missing_supplier_reports: r.provenance.missing.supplierReports } };
  const { buyerEffort: b, supplierEffort: s, comparison: c, finance: f, planning: p } = r;
  // The product has no "selected target" field. The flag is false only when the product says the scenarios are neither a
  // forecast nor weighted (so none is selected); true when it says they are a forecast; otherwise it is unavailable.
  const target = p?.forecastOrExpectedReturn === true ? true
    : p?.forecastOrExpectedReturn === false && typeof p.classification === "string" && /\bunweighted\b/.test(p.classification)
      ? false : undefined;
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
    "planning-assumptions": target === undefined || !p ? undefined : { effort_percentages: p.effortPercentages, adoption_years: p.adoptionYears,
      classification: p.classification, forecast_or_selected_target: target },
    // Everything the ordinary report states, as text, so a claim anywhere in it can be found.
    claims: JSON.stringify(r),
  };
}

function value002(surface: Surface, r: ValueReport) {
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

const PROJECTIONS: { [K in ProjectionId]: { shape: (surface: Surface) => Shape; project: (surface: Surface, evidence: never) => Record<string, unknown> } } = {
  "KPI-001": { shape: (surface) => KPI_SHAPE[surface], project: kpi001 },
  "KPI-002": { shape: (surface) => KPI_SHAPE[surface], project: kpi002 },
  "OUTCOME-001": { shape: OUTCOME_SHAPE, project: outcome001 }, "OUTCOME-002": { shape: OUTCOME_SHAPE, project: outcome002 },
  "VALUE-001": { shape: VALUE_SHAPE, project: value001 }, "VALUE-002": { shape: VALUE_SHAPE, project: value002 },
};

/** Projects a product report's evidence; throws ProjectionInputInvalid when the evidence lacks the structure read. */
export function projectContractView(id: ProjectionId, surface: Surface, evidence: unknown): Record<string, unknown> {
  const projection = PROJECTIONS[id];
  check(id, evidence, projection.shape(surface), "");
  return (projection.project as (surface: Surface, evidence: unknown) => Record<string, unknown>)(surface, evidence);
}
