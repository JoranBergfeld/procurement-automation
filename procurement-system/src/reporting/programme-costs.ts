import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { ModelBinding, TokenUsage } from "../agent-runtime/inference.ts";
import { isKpiTimestamp } from "../officer-workspace/kpis.ts";
import type { Campaign, CampaignUnit } from "./campaign.ts";

export const programmeCostCategories = [
  "build-labour", "run-operations-labour", "azure", "licences", "onboarding-training", "change-management",
] as const;
type CostCategory = typeof programmeCostCategories[number];
type Period = { from: string; to: string };
type CostEntry = {
  id: string; mode: string; category: CostCategory; amount: number; currency: string;
  source: string; recordedAt: string; period: Period; classification: "actual" | "estimate" | "parameter";
  tags: Record<string, string>;
};
type Rate = {
  id: string; source: string; currency: string; period: Period; binding: ModelBinding;
  inputPerMillion: number; cachedInputPerMillion: number | null; outputPerMillion: number;
};
type Coverage = {
  mode: string; completeCategories: CostCategory[]; inferenceInAzure: "included" | "excluded" | "unknown";
  cohortComplete: boolean; cohortSource: string; inferenceComplete: boolean; inferenceSource: string;
};
export type ProgrammeCostModel = {
  period: Period; currency: string; environment: string; costCenter: string;
  entries: CostEntry[]; rates: Rate[]; coverage: Coverage[];
};
export type CostRun = {
  runId: string; caseReference: string; agent: string; status: string; startedAt: string; completedAt: string;
  model: ModelBinding | null; usage: TokenUsage | null;
  /** Present when the call came from the per-call ledger; absent for run records written before it existed. */
  callId?: string; recovered?: boolean;
  /** The call was journaled but its process stopped before its outcome or usage was known. */
  interrupted?: boolean;
};
export type CostUnit = {
  id: string; caseReference: string; mode: string; workflow: string; unitType: "procedure" | "call-off";
  createdAt: string; telemetryAvailable: boolean; runs: CostRun[];
};

function object(value: unknown, name: string): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error(`${name} must be an object`);
  return value as Record<string, unknown>;
}
function string(value: unknown, name: string): string {
  if (typeof value !== "string" || !value.trim() || value !== value.trim()) throw new Error(`${name} must be a non-empty, trimmed string`);
  return value;
}
function amount(value: unknown, name: string, nonnegative = false): number {
  if (typeof value !== "number" || !Number.isFinite(value) || (nonnegative && value < 0)) throw new Error(`${name} must be a finite${nonnegative ? " non-negative" : ""} number`);
  return value;
}
function array(value: unknown, name: string): unknown[] {
  if (!Array.isArray(value)) throw new Error(`${name} must be an array`);
  return value;
}
function date(value: unknown, name: string): string {
  const result = string(value, name);
  if (!/^\d{4}-\d\d-\d\d$/.test(result) || !Number.isFinite(Date.parse(`${result}T00:00:00Z`)) ||
    new Date(`${result}T00:00:00Z`).toISOString().slice(0, 10) !== result) throw new Error(`${name} must be a valid YYYY-MM-DD date`);
  return result;
}
function period(value: unknown, name: string): Period {
  const data = object(value, name), from = date(data.from, `${name}.from`), to = date(data.to, `${name}.to`);
  if (from > to) throw new Error(`${name} ends before it starts`);
  return { from, to };
}
function instant(value: unknown, name: string): string {
  const result = string(value, name);
  if (!isKpiTimestamp(result)) throw new Error(`${name} must be an offset-qualified timestamp`);
  return result;
}
function category(value: unknown, name: string): CostCategory {
  if (typeof value !== "string" || !programmeCostCategories.some((item) => item === value)) throw new Error(`${name} is not a programme-cost category`);
  return value as CostCategory;
}
function currency(value: unknown, name: string): string {
  const result = string(value, name);
  if (!/^[A-Z]{3}$/.test(result)) throw new Error(`${name} must be a three-letter uppercase currency`);
  return result;
}
function unique(values: string[], name: string): void {
  if (new Set(values).size !== values.length) throw new Error(`${name} must be unique`);
}

// These records are supplied outside the repository. No amount, rate, completeness or cost allocation is assumed.
export function parseProgrammeCostModel(value: unknown): ProgrammeCostModel {
  const data = object(value, "cost model");
  if (data.version !== 1) throw new Error("cost model version must be 1");
  const reportingPeriod = period(data.period, "period"), reportingCurrency = currency(data.currency, "currency");
  const environment = string(data.environment, "environment"), costCenter = string(data.costCenter, "costCenter");
  const entries = array(data.entries, "entries").map((value, index): CostEntry => {
    const name = `entries[${index}]`, entry = object(value, name);
    const entryPeriod = period(entry.period, `${name}.period`), entryCurrency = currency(entry.currency, `${name}.currency`);
    if (entryPeriod.from !== reportingPeriod.from || entryPeriod.to !== reportingPeriod.to) throw new Error(`${name} must cover the entire reporting period`);
    if (entryCurrency !== reportingCurrency) throw new Error(`${name} currency differs from the reporting currency`);
    const classification = entry.classification;
    if (classification !== "actual" && classification !== "estimate" && classification !== "parameter") throw new Error(`${name}.classification is invalid`);
    const rawTags = entry.tags === undefined ? {} : object(entry.tags, `${name}.tags`);
    const tags = Object.fromEntries(Object.entries(rawTags).map(([key, tag]) => [string(key, `${name}.tag key`), string(tag, `${name}.tags.${key}`)]));
    unique(Object.keys(tags).map((key) => key.toLowerCase()), `${name}.tag keys`);
    return { id: string(entry.id, `${name}.id`), mode: string(entry.mode, `${name}.mode`),
      category: category(entry.category, `${name}.category`), amount: amount(entry.amount, `${name}.amount`),
      currency: entryCurrency, source: string(entry.source, `${name}.source`), recordedAt: instant(entry.recordedAt, `${name}.recordedAt`),
      period: entryPeriod, classification, tags };
  });
  unique(entries.map((entry) => entry.id), "Cost entry IDs");
  const rates = array(data.rates, "rates").map((value, index): Rate => {
    const name = `rates[${index}]`, rate = object(value, name), binding = object(rate.binding, `${name}.binding`);
    const rateCurrency = currency(rate.currency, `${name}.currency`);
    if (rateCurrency !== reportingCurrency) throw new Error(`${name} currency differs from the reporting currency`);
    return { id: string(rate.id, `${name}.id`), source: string(rate.source, `${name}.source`), currency: rateCurrency,
      period: period(rate.period, `${name}.period`),
      binding: { provider: string(binding.provider, `${name}.binding.provider`), deployment: string(binding.deployment, `${name}.binding.deployment`),
        modelName: string(binding.modelName, `${name}.binding.modelName`), modelVersion: string(binding.modelVersion, `${name}.binding.modelVersion`),
        endpointHost: string(binding.endpointHost, `${name}.binding.endpointHost`) },
      inputPerMillion: amount(rate.inputPerMillion, `${name}.inputPerMillion`, true),
      cachedInputPerMillion: rate.cachedInputPerMillion === null ? null : amount(rate.cachedInputPerMillion, `${name}.cachedInputPerMillion`, true),
      outputPerMillion: amount(rate.outputPerMillion, `${name}.outputPerMillion`, true) };
  });
  unique(rates.map((rate) => rate.id), "Rate IDs");
  const coverage = array(data.coverage, "coverage").map((value, index): Coverage => {
    const name = `coverage[${index}]`, item = object(value, name), inference = item.inferenceInAzure;
    if (inference !== "included" && inference !== "excluded" && inference !== "unknown") throw new Error(`${name}.inferenceInAzure is invalid`);
    const completeCategories = array(item.completeCategories, `${name}.completeCategories`).map((value) => category(value, `${name}.completeCategories`));
    unique(completeCategories, `${name}.completeCategories`);
    if (typeof item.cohortComplete !== "boolean") throw new Error(`${name}.cohortComplete must be a boolean`);
    if (typeof item.inferenceComplete !== "boolean") throw new Error(`${name}.inferenceComplete must be a boolean`);
    return { mode: string(item.mode, `${name}.mode`), completeCategories, inferenceInAzure: inference,
      cohortComplete: item.cohortComplete, cohortSource: string(item.cohortSource, `${name}.cohortSource`),
      inferenceComplete: item.inferenceComplete, inferenceSource: string(item.inferenceSource, `${name}.inferenceSource`) };
  });
  unique(coverage.map((item) => item.mode), "Coverage modes");
  return { period: reportingPeriod, currency: reportingCurrency, environment, costCenter, entries, rates, coverage };
}

function tokenCount(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}
function storedUsage(value: string | null): TokenUsage | null {
  if (value === null) return null;
  const usage = object(JSON.parse(value), "stored inference usage");
  if (!tokenCount(usage.inputTokens) || !tokenCount(usage.outputTokens) ||
    (usage.cachedInputTokens !== undefined && (!tokenCount(usage.cachedInputTokens) || usage.cachedInputTokens > usage.inputTokens)) ||
    (usage.unmeasuredRetryAttempts !== undefined && !tokenCount(usage.unmeasuredRetryAttempts))) return null;
  return { inputTokens: usage.inputTokens, outputTokens: usage.outputTokens,
    ...(usage.cachedInputTokens === undefined ? {} : { cachedInputTokens: usage.cachedInputTokens }),
    ...(usage.unmeasuredRetryAttempts === undefined ? {} : { unmeasuredRetryAttempts: usage.unmeasuredRetryAttempts }) };
}
function storedBinding(value: string): ModelBinding | null {
  const model = object(JSON.parse(value), "stored model binding");
  const keys = ["provider", "deployment", "modelName", "modelVersion", "endpointHost"] as const;
  if (keys.some((key) => typeof model[key] !== "string" || !model[key])) return null;
  return { provider: String(model.provider), deployment: String(model.deployment), modelName: String(model.modelName),
    modelVersion: String(model.modelVersion), endpointHost: String(model.endpointHost) };
}
function sqlString(value: unknown, name: string): string {
  if (typeof value !== "string") throw new Error(`Invalid ${name} in agent run`);
  return value;
}

// The workspace record is the case-to-run join; operational spans deliberately do not export case identifiers.
// Each provider call comes from the per-call ledger, including calls whose run record was discarded and recovered.
// Runs recorded before the ledger existed have no call rows and are read from the run record instead.
export function readInferenceRuns(db: DatabaseSync, cases: string[]): { available: boolean; runs: CostRun[] } {
  if (!cases.length || cases.some((item) => !item)) throw new Error("At least one case reference is required");
  const table = (name: string) => Boolean(db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(name));
  if (!table("agent_runs")) return { available: false, runs: [] };
  const ledger = table("inference_calls");
  const references = [...new Set(cases)];
  const placeholders = references.map(() => "?").join(",");
  const rows = db.prepare(`SELECT run_id, case_reference, agent_id, status, model_json, usage_json, started_at, completed_at FROM agent_runs
    WHERE case_reference IN (${placeholders})${ledger ? " AND run_id NOT IN (SELECT run_id FROM inference_calls)" : ""}`).all(...references);
  const runs: CostRun[] = rows.map((row) => ({
    runId: sqlString(row.run_id, "run ID"), caseReference: sqlString(row.case_reference, "case reference"),
    agent: sqlString(row.agent_id, "agent ID"), status: sqlString(row.status, "status"),
    startedAt: instant(row.started_at, "agent run started_at"), completedAt: instant(row.completed_at, "agent run completed_at"),
    model: storedBinding(sqlString(row.model_json, "model binding")),
    usage: storedUsage(row.usage_json === null ? null : sqlString(row.usage_json, "usage")),
  }));
  if (ledger) {
    const calls = db.prepare(`SELECT c.call_id, c.run_id, c.case_reference, c.agent_id, c.model_json, c.outcome, c.usage_json, c.started_at,
      c.completed_at, c.recovered_at, r.status FROM inference_calls c LEFT JOIN agent_runs r ON r.run_id = c.run_id
      WHERE c.case_reference IN (${placeholders})`).all(...references);
    for (const row of calls) {
      const startedAt = instant(row.started_at, "inference call started_at");
      runs.push({
        runId: sqlString(row.run_id, "run ID"), callId: sqlString(row.call_id, "call ID"),
        caseReference: sqlString(row.case_reference, "case reference"), agent: sqlString(row.agent_id, "agent ID"),
        // A recovered call has no run record: its operation failed or did not commit after the call.
        status: row.status === null ? "discarded" : sqlString(row.status, "status"), recovered: row.recovered_at !== null,
        // An interrupted call has no known completion, so it is reported at the time it was started.
        startedAt, completedAt: row.completed_at === null ? startedAt : instant(row.completed_at, "inference call completed_at"),
        ...(row.outcome === "interrupted" ? { interrupted: true } : {}),
        model: storedBinding(sqlString(row.model_json, "model binding")),
        usage: storedUsage(row.usage_json === null ? null : sqlString(row.usage_json, "usage")),
      });
    }
  }
  runs.sort((a, b) => a.startedAt.localeCompare(b.startedAt) || a.runId.localeCompare(b.runId) || (a.callId ?? "").localeCompare(b.callId ?? ""));
  return { available: true, runs };
}

function sameBinding(a: ModelBinding, b: ModelBinding): boolean {
  return a.provider === b.provider && a.deployment === b.deployment && a.modelName === b.modelName &&
    a.modelVersion === b.modelVersion && a.endpointHost === b.endpointHost;
}
function day(value: string): string { return new Date(value).toISOString().slice(0, 10); }
function inPeriod(value: string, period: Period): boolean {
  const timestamp = day(value);
  return timestamp >= period.from && timestamp <= period.to;
}
function sum(values: number[]): number {
  const result = values.reduce((total, value) => total + value, 0);
  if (!Number.isFinite(result)) throw new Error("Cost calculation overflow");
  return result;
}

function priceRun(run: CostRun, rates: Rate[]) {
  if (!run.usage) return { amount: null, observedAmount: null, reason: "usage-missing", rate: null };
  if (!run.model) return { amount: null, observedAmount: null, reason: "model-binding-missing", rate: null };
  const matches = rates.filter((rate) => sameBinding(rate.binding, run.model!) && inPeriod(run.startedAt, rate.period));
  if (matches.length > 1) throw new Error(`Overlapping rates for agent run ${run.runId}`);
  const rate = matches[0];
  if (!rate) return { amount: null, observedAmount: null, reason: "rate-missing", rate: null };
  const usage = run.usage;
  const cached = usage.cachedInputTokens;
  if (cached === undefined && usage.inputTokens > 0 && rate.cachedInputPerMillion !== rate.inputPerMillion)
    return { amount: null, observedAmount: null, reason: "cached-token-count-missing", rate: { id: rate.id, source: rate.source } };
  if (cached && rate.cachedInputPerMillion === null)
    return { amount: null, observedAmount: null, reason: "cached-token-rate-missing", rate: { id: rate.id, source: rate.source } };
  const cachedCount = cached ?? 0;
  const calculated = ((usage.inputTokens - cachedCount) * rate.inputPerMillion +
    cachedCount * (rate.cachedInputPerMillion ?? 0) + usage.outputTokens * rate.outputPerMillion) / 1_000_000;
  if (!Number.isFinite(calculated)) throw new Error("Inference price calculation overflow");
  return { amount: usage.unmeasuredRetryAttempts ? null : calculated, observedAmount: calculated,
    reason: usage.unmeasuredRetryAttempts ? "retry-usage-missing" : null, rate: { id: rate.id, source: rate.source } };
}

function inferenceSummary(runs: CostRun[], available: boolean, rates: Rate[], coverage: Coverage | undefined) {
  const attempted = runs.filter((run) => run.status !== "blocked");
  const priced = attempted.map((run) => ({ ...run, price: priceRun(run, rates) }));
  const observed = priced.filter((run) => run.usage !== null);
  const knownAmounts = priced.flatMap((run) => run.price.observedAmount === null ? [] : [run.price.observedAmount]);
  const complete = available && coverage?.inferenceComplete === true && priced.every((run) => run.price.amount !== null);
  return {
    telemetryAvailable: available, captureComplete: available && coverage?.inferenceComplete === true,
    captureSource: coverage?.inferenceSource ?? null, attemptedRuns: attempted.length, usageReportedRuns: observed.length,
    ledgerCalls: attempted.filter((run) => run.callId !== undefined).length,
    recoveredCalls: attempted.filter((run) => run.recovered).length,
    interruptedCalls: attempted.filter((run) => run.interrupted).length,
    runsWithoutCallRecord: attempted.filter((run) => run.callId === undefined).length,
    missingUsageRuns: attempted.length - observed.length, pricedRuns: priced.filter((run) => run.price.amount !== null).length,
    observedInputTokens: observed.length ? sum(observed.map((run) => run.usage!.inputTokens)) : available && !attempted.length ? 0 : null,
    observedOutputTokens: observed.length ? sum(observed.map((run) => run.usage!.outputTokens)) : available && !attempted.length ? 0 : null,
    amount: complete ? sum(priced.map((run) => run.price.amount!)) : null,
    observedAmount: knownAmounts.length ? sum(knownAmounts) : available && !attempted.length ? 0 : null,
    classification: "token-based estimate, not a per-case invoice",
    runs: priced.map((run) => ({ runId: run.runId, ...(run.callId === undefined ? {} : { callId: run.callId, recovered: run.recovered === true }),
      ...(run.interrupted ? { interrupted: true } : {}),
      caseReference: run.caseReference, agent: run.agent, startedAt: run.startedAt,
      status: run.status, usage: run.usage, amount: run.price.amount, observedAmount: run.price.observedAmount,
      reason: run.price.reason, rate: run.price.rate })),
  };
}
function tag(tags: Record<string, string>, name: string): string | undefined {
  return Object.entries(tags).find(([key]) => key.toLowerCase() === name)?.[1];
}
function azureScope(entry: CostEntry, model: ProgrammeCostModel): "included" | "outside-scope" | "missing-tags" {
  if (entry.category !== "azure") return "included";
  const environment = tag(entry.tags, "procurement-environment"), costCenter = tag(entry.tags, "cost-center");
  if ((environment && environment !== model.environment) || (costCenter && costCenter !== model.costCenter)) return "outside-scope";
  if (!environment || !costCenter) return "missing-tags";
  return "included";
}

export function calculateProgrammeCosts(units: CostUnit[], model: ProgrammeCostModel | null, asOf: string, incompleteModes: readonly string[] = []) {
  const cutoff = Date.parse(instant(asOf, "asOf"));
  unique(units.map((unit) => string(unit.id, "unit ID")), "Cost unit IDs");
  const reportUnits = units.filter((unit) => Date.parse(instant(unit.createdAt, "unit createdAt")) <= cutoff).map((unit) => {
    string(unit.caseReference, "unit caseReference");
    string(unit.mode, "unit mode");
    string(unit.workflow, "unit workflow");
    if (unit.unitType !== "procedure" && unit.unitType !== "call-off") throw new Error("Invalid cost unit type");
    if (typeof unit.telemetryAvailable !== "boolean") throw new Error("telemetryAvailable must be a boolean");
    unique(unit.runs.map((run) => string(run.runId, "run ID")), "Run IDs within a unit");
    const runs = unit.runs.filter((run) => {
      string(run.runId, "run ID");
      string(run.caseReference, "run caseReference");
      string(run.agent, "run agent");
      string(run.status, "run status");
      const started = instant(run.startedAt, "run startedAt"), completed = instant(run.completedAt, "run completedAt");
      if (Date.parse(completed) < Date.parse(started)) throw new Error("Agent run completed before it started");
      if (run.usage && (!tokenCount(run.usage.inputTokens) || !tokenCount(run.usage.outputTokens) ||
        (run.usage.cachedInputTokens !== undefined && (!tokenCount(run.usage.cachedInputTokens) || run.usage.cachedInputTokens > run.usage.inputTokens)) ||
        (run.usage.unmeasuredRetryAttempts !== undefined && !tokenCount(run.usage.unmeasuredRetryAttempts)))) throw new Error("Invalid inference usage");
      return Date.parse(completed) <= cutoff && (!model || inPeriod(started, model.period));
    });
    const coverage = model?.coverage.find((item) => item.mode === unit.mode);
    const inference = inferenceSummary(runs, unit.telemetryAvailable, model?.rates ?? [], coverage);
    const agents = [...new Set(runs.filter((run) => run.status !== "blocked").map((run) => run.agent))].sort();
    return { id: unit.id, caseReference: unit.caseReference, mode: unit.mode, workflow: unit.workflow, unitType: unit.unitType,
      createdAt: unit.createdAt, inCohort: !model || inPeriod(unit.createdAt, model.period),
      inference: { ...inference, byAgent: Object.fromEntries(agents.map((agent) =>
        [agent, inferenceSummary(runs.filter((run) => run.agent === agent), unit.telemetryAvailable, model?.rates ?? [], coverage)])) } };
  });
  const cohort = reportUnits.filter((unit) => unit.inCohort);
  const modes = [...new Set(cohort.map((unit) => unit.mode))].sort();
  const entriesAsOf = model?.entries.filter((entry) => Date.parse(entry.recordedAt) <= cutoff) ?? [];
  const unallocated = model ? entriesAsOf.flatMap((entry) => {
    const scope = azureScope(entry, model);
    const reason = scope === "included" ? modes.includes(entry.mode) ? null : "no cases in the allocation cohort" : scope;
    return reason ? [{ ...entry, reason }] : [];
  }) : [];
  const periodClosed = model ? cutoff >= Date.parse(`${model.period.to}T00:00:00Z`) + 86_400_000 : false;
  const datasets = Object.fromEntries(modes.map((mode) => {
    const modeUnits = cohort.filter((unit) => unit.mode === mode);
    const coverage = model?.coverage.find((item) => item.mode === mode);
    const outsideCohortActivity = reportUnits.some((unit) => unit.mode === mode && !unit.inCohort && unit.inference.attemptedRuns > 0);
    const populationIncompleteReasons = [
      ...(!coverage?.cohortComplete ? ["cohort-not-declared-complete"] : []),
      ...(incompleteModes.includes(mode) ? ["campaign-unverified-or-excluded"] : []),
      ...(outsideCohortActivity ? ["activity-outside-cohort"] : []),
      ...(!periodClosed ? ["period-open"] : []),
    ];
    const populationComplete = populationIncompleteReasons.length === 0;
    const entries = model ? entriesAsOf.filter((entry) => entry.mode === mode && azureScope(entry, model) === "included") : [];
    const categories = Object.fromEntries(programmeCostCategories.map((name) => {
      const own = entries.filter((entry) => entry.category === name);
      const missingTags = name === "azure" && unallocated.some((entry) => entry.mode === mode && entry.reason === "missing-tags");
      const laterEntries = model?.entries.some((entry) => entry.mode === mode && entry.category === name &&
        Date.parse(entry.recordedAt) > cutoff && azureScope(entry, model) !== "outside-scope");
      const incompleteReasons = [
        ...(!coverage?.completeCategories.includes(name) ? ["category-not-declared-complete"] : []),
        ...(!own.length ? ["no-scoped-records"] : []),
        ...(missingTags ? ["untagged-azure-records"] : []),
        ...(laterEntries ? ["records-after-cutoff"] : []),
        ...(!periodClosed ? ["period-open"] : []),
      ];
      const complete = incompleteReasons.length === 0;
      return [name, { status: complete ? "declared-complete" : own.length ? "partial" : "unknown",
        amount: own.length ? sum(own.map((entry) => entry.amount)) : null, incompleteReasons, entries: own }];
    }));
    const completeShared = programmeCostCategories.every((name) => categories[name].status === "declared-complete");
    const accounting = coverage?.inferenceInAzure ?? "unknown";
    const workflows = Object.fromEntries([...new Set(modeUnits.map((unit) =>
      unit.unitType === "call-off" ? `${unit.workflow} / call-off` : unit.workflow))].sort().map((workflow) => {
      const group = modeUnits.filter((unit) => (unit.unitType === "call-off" ? `${unit.workflow} / call-off` : unit.workflow) === workflow);
      const sharedAmounts = programmeCostCategories.flatMap((name) => categories[name].amount === null ? [] : [categories[name].amount!]);
      const sharedPerUnit = populationComplete && sharedAmounts.length ? sum(sharedAmounts) / modeUnits.length : null;
      const inferenceComplete = group.every((unit) => unit.inference.amount !== null);
      const inferenceTotal = inferenceComplete ? sum(group.map((unit) => unit.inference.amount!)) : null;
      const inferenceIncluded = accounting === "included";
      const canTotal = populationComplete && completeShared && accounting !== "unknown" && (inferenceIncluded || inferenceComplete);
      const total = canTotal ? sharedPerUnit! * group.length + (inferenceIncluded ? 0 : inferenceTotal!) : null;
      const knownInference = group.flatMap((unit) => unit.inference.observedAmount === null ? [] : [unit.inference.observedAmount]);
      const known = sharedPerUnit === null && (!knownInference.length || accounting !== "excluded") ? null
        : (sharedPerUnit ?? 0) * group.length + (accounting === "excluded" ? sum(knownInference) : 0);
      return [workflow, { units: group.length, currency: model?.currency ?? null,
        amount: total, costPerProcedure: total === null ? null : total / group.length,
        knownComponents: known, inferenceAmount: inferenceTotal, inferenceAccounting: accounting,
        status: total === null ? "incomplete" : "calculated-from-declared-coverage" }];
    }));
    return [mode, { units: modeUnits.length, populationComplete, populationIncompleteReasons,
      outsideCohortActivity, categories, workflows, inferenceInAzure: accounting }];
  }));
  return {
    asOf, period: model?.period ?? null, currency: model?.currency ?? null,
    scope: model ? { environment: model.environment, costCenter: model.costCenter } : null,
    rates: model?.rates ?? [], coverage: model?.coverage ?? [],
    allocationMethod: "Within each mode, divide each scoped period cost equally among cases created in the period; add direct inference only when Azure excludes it.",
    periodClosed, datasets, units: reportUnits, unallocated,
    limitations: [
      "Rate-based inference costs are estimates from provider-reported tokens, not invoiced case charges. Missing usage, cache details, rates or retry usage stay unknown.",
      "Only government agent calls recorded in the workspace are included; synthetic campaign actors, other callers and failed requests without usage may be missing.",
      "Each government agent call is recorded per case and carried into a later checkpoint when its operation is discarded; a complete inference total still requires operator-declared capture completeness because a process stop during a call, a failed recovery or runs recorded before the call ledger can leave calls unrecorded.",
      "Azure rows require both procurement-environment and cost-center tags in the billing record; untagged costs are not assigned.",
      "Mode-specific costs, cohort completeness and category coverage are supplied by the operator, not verified against invoices. Modes must not be added as distinct tenders.",
      "A cohort contains cases created in the period; inference for older cases is shown separately, not allocated to the cohort.",
      "The report does not establish complete programme costs, a no-agent counterfactual, return on investment or production readiness.",
    ],
  };
}

function caseReferences(declared: CampaignUnit): string[] {
  const need = declared.fixtures?.needCase ?? declared.case;
  const limits = declared.fixtures?.limitsTender ?? declared.tenderId ?? need;
  const review = declared.fixtures?.reviewTender ?? limits;
  return [...new Set([need, limits, review])];
}

export function campaignProgrammeCosts(campaign: Campaign, manifestPath: string, model: ProgrammeCostModel | null, asOf: string) {
  const units: CostUnit[] = [];
  const imageUsers = new Map<string, string[]>();
  for (const [index, unit] of campaign.units.entries()) {
    if (unit.excluded || !unit.kpi) continue;
    const declared = campaign.manifest.units[index];
    const path = resolve(dirname(manifestPath), declared.image);
    const digest = createHash("sha256").update(readFileSync(path)).digest("hex");
    if (digest !== unit.image.sha256) throw new Error(`Campaign image changed after verification: ${unit.id}`);
    imageUsers.set(digest, [...(imageUsers.get(digest) ?? []), unit.mode]);
    const db = new DatabaseSync(path, { readOnly: true });
    try {
      const telemetry = readInferenceRuns(db, caseReferences(declared));
      units.push({ id: unit.id, caseReference: unit.case, mode: unit.mode, workflow: unit.workflow, unitType: unit.unitType,
        createdAt: unit.kpi.createdAt, telemetryAvailable: telemetry.available, runs: telemetry.runs });
    } finally { db.close(); }
  }
  const reusedImages = [...imageUsers.values()].filter((modes) => modes.length > 1);
  const incompleteModes = [...new Set([
    ...campaign.units.filter((unit) => unit.excluded || !unit.image.declaredSha256).map((unit) => unit.mode),
    ...reusedImages.flat(),
  ])];
  const report = calculateProgrammeCosts(units, model, asOf, incompleteModes);
  return { campaign: campaign.manifest.campaign, synthetic: true, ...report,
    excludedUnits: campaign.units.filter((unit) => unit.excluded).map((unit) => ({ id: unit.id, mode: unit.mode, reason: unit.excluded })),
    limitations: [...report.limitations, "Workflow comes from the case record when available; the relationship between fixture cases is campaign-declared.",
      ...(reusedImages.length ? ["A workspace image is reused by multiple units; their mode populations are incomplete."] : [])] };
}
