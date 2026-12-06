// Public-source observations are candidates, not evidence that agents were absent or caused a result.
import { isKpiTimestamp } from "../officer-workspace/kpis.ts";

export const baselineMetrics = [
  "publication-to-signature-hours", "bids", "sme-bids", "sme-participation", "review-applications",
  "buyer-effort-hours", "supplier-effort-hours",
] as const;
export type BaselineMetric = typeof baselineMetrics[number];
export type MatchDimensions = {
  procedureType: string | null;
  valueBand: string | null;
  contractNature: string | null;
  buyerType: string | null;
  period: string | null;
};
export type ExternalMeasurement = {
  value: number | null;
  eligibility: "eligible" | "ineligible" | "unknown";
  definition: string;
};
export type ExternalRecord = {
  id: string;
  reference: string;
  publicationDate: string;
  initiationDate?: string | null;
  dimensions: MatchDimensions;
  agentUse: "unknown" | "none";
  agentUseEvidence?: string;
  // A recorded review of this record under a named method. It admits the record only when that method is agreed
  // (see agreedCohortReviewMethods). It is a measurement input, not data-use, reuse or legal approval; source ingestion never sets it.
  cohortReview?: CohortReview;
  metrics: Partial<Record<BaselineMetric, ExternalMeasurement>>;
};
export const cohortReviewCriteria = ["no-agent-status", "original-start", "comparable-measures"] as const;
export type CohortReviewCriterion = typeof cohortReviewCriteria[number];
// `confirmed` lists the criteria the reviewer confirmed; `comparableMetrics` the KPIs whose public definition was judged
// comparable with the system definition. A record supplies a baseline value only for those KPIs.
export type CohortReview = { reviewedAt: string; methodId: string; methodVersion: string; reference: string;
  confirmed: CohortReviewCriterion[]; comparableMetrics: BaselineMetric[] };
// An agreed review method names the decision record that agreed it and must require every cohort criterion.
export type CohortReviewMethod = { id: string; version: string; agreedAt: string; decisionRecord: string;
  criteria: readonly CohortReviewCriterion[] };
// No review method or comparability criteria have been agreed (docs/decisions/public-data-no-agent-baseline.md).
// While this list is empty every public record, reviewed or not, stays a candidate and baseline_* values stay blank.
// Adding a method is an owner decision: record it in docs/decisions first, then add it here through review.
export const agreedCohortReviewMethods: readonly CohortReviewMethod[] = Object.freeze([]);
export type BaselineSnapshot = {
  asOf: string;
  source: { id: string; url: string; licence: string; licenceUrl?: string; query?: string; version?: string;
    publicationDateBasis?: string };
  records: ExternalRecord[];
};
export type SystemMeasurement = { value: number | null; eligible: number; observed: number; definition: string };
export type SystemCase = {
  id: string;
  dataset: string;
  asOf?: string;
  contextSource?: string;
  publicationDate: string | null;
  initiationDate?: string | null;
  dimensions: MatchDimensions;
  agentAssisted: boolean | null;
  sourceRecordId?: string;
  metrics: Partial<Record<BaselineMetric, SystemMeasurement>>;
};

export const baselineStartDate = "2026-11-01";
// v2: baseline_* columns use comparators reviewed under an agreed method only; candidate_* columns carry every matched
// public record, reviewed or not.
export const baselineCalculationVersion = "external-baseline-v2";
const dimensions: (keyof MatchDimensions)[] = ["procedureType", "valueBand", "contractNature", "buyerType", "period"];
const boundaries = [0, 50000, 100000, 150000, 250000, 500000, 1000000, 5000000];

export function periodForDate(value: string | null): string | null {
  if (!value || !/^\d{4}-\d\d-\d\d$/.test(value)) return null;
  const parsed = new Date(`${value}T00:00:00Z`);
  if (!Number.isFinite(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== value) return null;
  return `${value.slice(0, 4)}-Q${Math.ceil(Number(value.slice(5, 7)) / 3)}`;
}

// Statistical bands of estimated EUR value, not legal procurement thresholds.
export function valueBand(value: number | null): string | null {
  if (value === null || !Number.isFinite(value) || value < 0) return null;
  const lower = boundaries.findLast((n) => value >= n)!;
  const upper = boundaries.find((n) => n > value);
  return `EUR:${lower}-${upper ?? "plus"}`;
}

const known = (value: string | null) => !!value && !["unknown", "unspecified"].includes(value.trim().toLowerCase());
const validNumber = (value: number | null) => value === null || (Number.isFinite(value) && value >= 0);

export function hasCompleteMatchDimensions(value: MatchDimensions, publicationDate: string | null): boolean {
  const period = periodForDate(publicationDate);
  return !!period && value.period === period && dimensions.every((field) => known(value[field]));
}

const nonEmpty = (value: unknown): value is string => typeof value === "string" && !!value.trim();
const decisionRecordPattern = /^docs\/decisions\/[a-z0-9-]+\.md$/;

// Rejects a method that does not cite a decision record or does not require every cohort criterion.
export function validateCohortReviewMethods(methods: readonly CohortReviewMethod[]): readonly CohortReviewMethod[] {
  if (!Array.isArray(methods)) throw new Error("Cohort review methods must be a list");
  const keys = new Set<string>();
  for (const method of methods) {
    if (!method || !nonEmpty(method.id) || !nonEmpty(method.version) || !isKpiTimestamp(method.agreedAt) ||
      !nonEmpty(method.decisionRecord) || !decisionRecordPattern.test(method.decisionRecord) || !Array.isArray(method.criteria) ||
      !cohortReviewCriteria.every((criterion) => method.criteria.includes(criterion)) ||
      (method.criteria as readonly unknown[]).some((criterion) => !(cohortReviewCriteria as readonly unknown[]).includes(criterion)))
      throw new Error(`Cohort review method ${method?.id ?? "?"} must cite a decision record and require every cohort criterion`);
    const key = `${method.id}@${method.version}`;
    if (keys.has(key)) throw new Error(`Duplicate cohort review method ${key}`);
    keys.add(key);
  }
  return methods;
}

function agreedMethodFor(review: CohortReview, methods: readonly CohortReviewMethod[]) {
  return methods.find((method) => method.id === review.methodId && method.version === review.methodVersion &&
    new Date(review.reviewedAt).getTime() >= new Date(method.agreedAt).getTime());
}

// A record is a verified comparator only with sourced no-agent status, a known post-reform start and a review under an
// agreed method that confirmed every criterion the method requires. With a metric, that KPI must also be confirmed comparable.
export function isVerifiedComparator(record: ExternalRecord, metric?: BaselineMetric,
  methods: readonly CohortReviewMethod[] = agreedCohortReviewMethods): boolean {
  const review = record.cohortReview;
  if (record.agentUse !== "none" || !record.agentUseEvidence || !record.initiationDate ||
    record.initiationDate < baselineStartDate || !review) return false;
  const method = agreedMethodFor(review, methods);
  return !!method && method.criteria.every((criterion) => review.confirmed.includes(criterion)) &&
    (metric === undefined || review.comparableMetrics.includes(metric));
}

type Observation = ExternalMeasurement | undefined;
export function summariseObservations(observations: Observation[], systemDefinition: string | null | undefined) {
  const eligible = observations.filter((item) => item?.eligibility === "eligible");
  const observed = eligible.filter((item): item is ExternalMeasurement => item?.value !== null && item?.value !== undefined);
  const definitions = [...new Set(observed.map((item) => item.definition))];
  const definition = definitions.length === 1 ? definitions[0] : null;
  return {
    value: definition && observed.length ? observed.reduce((sum, item) => sum + item.value!, 0) / observed.length : null,
    eligible: eligible.length, observed: observed.length,
    unknown: observations.length - eligible.length - observations.filter((item) => item?.eligibility === "ineligible").length,
    coverage: eligible.length ? observed.length / eligible.length : null, definition,
    definitionStatus: definitions.length > 1 ? "mixed source definitions; value withheld"
      : !systemDefinition || !definition ? "definition comparison unavailable"
        : systemDefinition === definition ? "same labelled definition; comparability unverified"
          : "different definitions; not directly comparable",
  };
}

function validate(snapshot: BaselineSnapshot, systems: SystemCase[]) {
  if (!snapshot || typeof snapshot !== "object" || !snapshot.source || !Array.isArray(snapshot.records))
    throw new Error("Invalid external baseline snapshot");
  if (!isKpiTimestamp(snapshot.asOf)) throw new Error("Baseline as-of must be an offset-qualified timestamp");
  if (typeof snapshot.source.id !== "string" || !snapshot.source.id || typeof snapshot.source.url !== "string" || !snapshot.source.url ||
    typeof snapshot.source.licence !== "string" || !snapshot.source.licence) throw new Error("Baseline source, URL and licence are required");
  for (const field of ["licenceUrl", "query", "version", "publicationDateBasis"] as const) {
    const value = snapshot.source[field];
    if (value !== undefined && (typeof value !== "string" || !value.trim())) throw new Error(`Invalid baseline source ${field}`);
  }
  const ids = new Set<string>();
  for (const record of snapshot.records) {
    if (!record || typeof record.id !== "string" || !record.id || typeof record.reference !== "string" || !record.reference || ids.has(record.id))
      throw new Error(`Missing or duplicate baseline record ID: ${record?.id}`);
    ids.add(record.id);
    if (!periodForDate(record.publicationDate)) throw new Error(`Invalid publication date for ${record.id}`);
    if (record.initiationDate !== undefined && record.initiationDate !== null &&
      (typeof record.initiationDate !== "string" || !periodForDate(record.initiationDate)))
      throw new Error(`Invalid initiation date for ${record.id}`);
    if (!["none", "unknown"].includes(record.agentUse) ||
      (record.agentUseEvidence !== undefined && (typeof record.agentUseEvidence !== "string" || !record.agentUseEvidence.trim())) ||
      (record.agentUse === "none" && !record.agentUseEvidence))
      throw new Error(`No-agent status for ${record.id} needs sourced evidence`);
    if (record.cohortReview !== undefined) {
      const review = record.cohortReview;
      const uniqueSubset = (items: unknown, allowed: readonly string[]) => Array.isArray(items) &&
        items.every((item) => allowed.includes(item)) && new Set(items).size === items.length;
      if (!review || typeof review !== "object" || !isKpiTimestamp(review.reviewedAt) ||
        new Date(review.reviewedAt).getTime() > new Date(snapshot.asOf).getTime() ||
        !nonEmpty(review.methodId) || !nonEmpty(review.methodVersion) || !nonEmpty(review.reference) ||
        !uniqueSubset(review.confirmed, cohortReviewCriteria) || !uniqueSubset(review.comparableMetrics, baselineMetrics))
        throw new Error(`Invalid cohort review for ${record.id}`);
      if (record.agentUse !== "none" || !record.initiationDate)
        throw new Error(`A cohort review for ${record.id} needs sourced no-agent status and a known initiation date`);
    }
    if (!record.dimensions || typeof record.dimensions !== "object" || !record.metrics || typeof record.metrics !== "object" || Array.isArray(record.metrics))
      throw new Error(`Invalid baseline dimensions or measurements for ${record.id}`);
    for (const field of dimensions) if (record.dimensions[field] !== null && typeof record.dimensions[field] !== "string")
      throw new Error(`Invalid baseline dimension ${field} for ${record.id}`);
    for (const [key, metric] of Object.entries(record.metrics)) {
      if (!baselineMetrics.some((candidate) => candidate === key) || !metric || typeof metric.definition !== "string" ||
        !metric.definition || !["eligible", "ineligible", "unknown"].includes(metric.eligibility) ||
        !validNumber(metric.value)) throw new Error(`Invalid baseline measurement for ${record.id}`);
    }
  }
  for (const unit of systems) {
    if (!unit.id || !unit.dataset) throw new Error("A system case ID and dataset are required");
    if (![true, false, null].includes(unit.agentAssisted)) throw new Error(`Invalid agent-assistance status for ${unit.id}`);
    if (!unit.dimensions || typeof unit.dimensions !== "object" || !unit.metrics || typeof unit.metrics !== "object")
      throw new Error(`Invalid system dimensions or measurements for ${unit.id}`);
    for (const field of dimensions) if (unit.dimensions[field] !== null && typeof unit.dimensions[field] !== "string")
      throw new Error(`Invalid system dimension ${field} for ${unit.id}`);
    for (const [key, metric] of Object.entries(unit.metrics)) {
      if (!baselineMetrics.some((candidate) => candidate === key) || !metric || typeof metric.definition !== "string" ||
        !metric.definition || !validNumber(metric.value) || !Number.isInteger(metric.eligible) ||
        !Number.isInteger(metric.observed) || metric.eligible < 0 || metric.observed < 0 || metric.observed > metric.eligible ||
        (metric.value !== null && metric.observed === 0)) throw new Error(`Invalid system measurement for ${unit.id}`);
    }
  }
}

export function compareExternalBaseline(snapshot: BaselineSnapshot, systems: SystemCase[],
  reviewMethods: readonly CohortReviewMethod[] = agreedCohortReviewMethods) {
  validate(snapshot, systems);
  validateCohortReviewMethods(reviewMethods);
  const cutoff = new Date(snapshot.asOf).toISOString().slice(0, 10);
  return systems.flatMap((unit) => {
    const missing = dimensions.filter((field) => !known(unit.dimensions[field]));
    const datePeriod = periodForDate(unit.publicationDate);
    const systemInPeriod = !!datePeriod && unit.publicationDate! >= baselineStartDate && unit.publicationDate! <= cutoff &&
      unit.dimensions.period === datePeriod && (!unit.initiationDate ||
        (!!periodForDate(unit.initiationDate) && unit.initiationDate >= baselineStartDate && unit.initiationDate <= cutoff));
    const comparableContext = unit.agentAssisted === true && !missing.length && systemInPeriod;
    const matched = comparableContext ? snapshot.records.filter((record) => {
      const period = periodForDate(record.publicationDate);
      return record.id !== unit.id && record.id !== unit.sourceRecordId && record.publicationDate >= baselineStartDate &&
        record.publicationDate <= cutoff && (!record.initiationDate ||
          (record.initiationDate >= baselineStartDate && record.initiationDate <= cutoff)) && period === record.dimensions.period &&
        hasCompleteMatchDimensions(record.dimensions, record.publicationDate) &&
        dimensions.every((field) => record.dimensions[field] === unit.dimensions[field]);
    }) : [];
    const sourced = matched.filter((r) => r.agentUse === "none").length;
    const unknown = matched.length - sourced;
    const verified = matched.filter((record) => isVerifiedComparator(record, undefined, reviewMethods));
    const status = unit.agentAssisted !== true ? "system agent assistance not confirmed"
      : missing.length ? `missing system dimensions: ${missing.join(", ")}`
        : !systemInPeriod ? "system publication outside post-reform as-of period or period inconsistent"
          : !matched.length ? "no matching public records"
            : !reviewMethods.length ? "external candidates only; no cohort review method agreed, so no baseline value"
              : !verified.length ? "external candidates only; no comparator reviewed under an agreed method, so no baseline value"
                : verified.length < matched.length ? "baseline from reviewed no-agent comparators; other candidates excluded"
                  : "baseline from reviewed no-agent comparators; residual confounding not excluded";
    return baselineMetrics.map((metric) => {
      const system = unit.metrics[metric];
      const candidate = summariseObservations(matched.map((record) => record.metrics[metric]), system?.definition);
      const baseline = summariseObservations(verified.filter((record) => isVerifiedComparator(record, metric, reviewMethods))
        .map((record) => record.metrics[metric]), system?.definition);
      return {
        dataset: unit.dataset, case_id: unit.id, metric, as_of: snapshot.asOf, calculation_version: baselineCalculationVersion,
        system_as_of: unit.asOf ?? null, context_source: unit.contextSource ?? null,
        system_publication_date: unit.publicationDate, system_initiation_date: unit.initiationDate ?? null,
        system_source_record_id: unit.sourceRecordId ?? null, system_agent_assisted: unit.agentAssisted,
        source: snapshot.source.id, source_url: snapshot.source.url, source_licence: snapshot.source.licence,
        source_licence_url: snapshot.source.licenceUrl ?? null, source_query: snapshot.source.query ?? null,
        source_version: snapshot.source.version ?? null, publication_date_basis: snapshot.source.publicationDateBasis ?? null,
        procedure_type: unit.dimensions.procedureType, value_band: unit.dimensions.valueBand,
        contract_nature: unit.dimensions.contractNature, buyer_type: unit.dimensions.buyerType, period: unit.dimensions.period,
        system_value: system?.value ?? null, system_eligible: system?.eligible ?? null,
        system_observed: system?.observed ?? null,
        system_coverage: system?.eligible ? system.observed / system.eligible : null,
        system_definition: system?.definition ?? null,
        baseline_value: baseline.value, baseline_eligible: comparableContext ? baseline.eligible : null,
        baseline_observed: comparableContext ? baseline.observed : null,
        baseline_unknown_applicability: comparableContext ? baseline.unknown : null, baseline_coverage: baseline.coverage,
        baseline_definition: baseline.definition, definition_status: baseline.definitionStatus,
        candidate_value: candidate.value, candidate_eligible: comparableContext ? candidate.eligible : null,
        candidate_observed: comparableContext ? candidate.observed : null,
        candidate_unknown_applicability: comparableContext ? candidate.unknown : null, candidate_coverage: candidate.coverage,
        candidate_definition: candidate.definition, candidate_definition_status: candidate.definitionStatus,
        matched_records: comparableContext ? matched.length : null, verified_comparators: comparableContext ? verified.length : null,
        no_agent_sourced: comparableContext ? sourced : null, no_agent_unknown: comparableContext ? unknown : null, match_status: status,
      };
    });
  });
}
