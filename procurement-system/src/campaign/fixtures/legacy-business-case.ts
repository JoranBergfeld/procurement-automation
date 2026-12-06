// Closed fictional reporting fixtures, separate from operational stores and outcome snapshots.
export const businessCaseSnapshotAsOf = "2026-03-01T00:00:00Z";
type RecordSource = { id: string; source: string; version: string; recordedAt: string; evidenceRef: string };
type Effort = RecordSource & { hours: number; includes: string[] };
type Money = RecordSource & { euros: number; description: string };
type Case = { id: string; effort: Effort | null };
type Response = { id: string; caseId: string; submitted: boolean; effort: Effort | null };
type Comparator = { workflow: string; buyerContext: string; valueBand: string; period: string;
  reform: string; agentUse: string; caseId: string; agentCaseId: string; effort: Effort };
type Evidence = { workflow: string; buyerContext: string; valueBand: string; period: string; reform: string;
  cases: Case[]; responses: Response[]; comparator: Comparator | null; cash: Money | null; cost: Money | null;
  prices: Money[]; illustrativeFreedHours: number | null };
type FixtureId = "VALUE-001" | "VALUE-002";

function source(id: string, sourceName: string): RecordSource {
  return { id, source: `synthetic ${sourceName}`, version: "1", recordedAt: "2026-02-01T00:00:00Z",
    evidenceRef: `synthetic-evidence:${id}` };
}
function effort(id: string, hours: number, kind: string): Effort {
  return { ...source(id, kind), hours, includes: ["supervision", "rework", "off-platform work"] };
}
function money(id: string, euros: number, description: string): Money {
  return { ...source(id, "financial record"), euros, description };
}

export function syntheticBusinessCase(id: FixtureId): Evidence {
  const a = id === "VALUE-001";
  const buyerContext = a ? "municipal-A" : "municipal-B";
  const workflow = "published-tender";
  const valueBand = "synthetic-band-1";
  const period = "synthetic-post-reform-period";
  const first = `${id}-CASE-1`;
  return {
    workflow, buyerContext, valueBand, period, reform: "post-reform",
    cases: [{ id: first, effort: effort(a ? "VALUE-001-BUYER-10H" : "VALUE-002-BUYER-8H", a ? 10 : 8, "buyer effort") },
      { id: `${id}-CASE-2`, effort: null }],
    responses: [{ id: `${id}-RESPONSE-1`, caseId: first, submitted: true,
      effort: effort(a ? "VALUE-001-SUPPLIER-3H" : "VALUE-002-SUPPLIER-2H", a ? 3 : 2, "supplier effort") },
    { id: `${id}-RESPONSE-2`, caseId: first, submitted: false, effort: null }],
    comparator: a ? { workflow, buyerContext, valueBand, period, reform: "post-reform", agentUse: "none",
      caseId: "VALUE-001-NO-AGENT-CASE-1", agentCaseId: first,
      effort: effort("VALUE-001-COMPARATOR-14H", 14, "no-agent buyer effort") } : null,
    cash: a ? money("VALUE-001-BUDGET-100EUR", 100, "avoided external transcription invoice") : null,
    cost: a ? money("VALUE-001-COST-250EUR", 250, "incremental programme expenditure") : null,
    prices: a ? [] : [money("VALUE-002-PRICE-1000EUR", 1000, "observed contract price"),
      money("VALUE-002-PRICE-900EUR", 900, "observed contract price")],
    illustrativeFreedHours: a ? null : 4,
  };
}

function effortSummary(reports: (Effort | null)[]) {
  const known = reports.filter((r): r is Effort => r !== null);
  return { reportedActiveHours: known.length ? known.reduce((sum, r) => sum + r.hours, 0) : "unknown" as const,
    reported: known.length, missing: reports.length - known.length,
    coveragePercent: reports.length ? 100 * known.length / reports.length : "unknown" as const };
}

export function calculateBusinessCase(data: Evidence) {
  const buyer = effortSummary(data.cases.map((c) => c.effort));
  const supplier = effortSummary(data.responses.map((r) => r.effort));
  const c = data.comparator;
  const matchedCase = c && data.cases.find((item) => item.id === c.agentCaseId);
  const comparable = !!(c && matchedCase?.effort && c.workflow === data.workflow && c.buyerContext === data.buyerContext &&
    c.valueBand === data.valueBand && c.period === data.period && c.reform === "post-reform" &&
    data.reform === "post-reform" && c.agentUse === "none");
  const records = [
    ...data.cases.flatMap((item) => item.effort ? [{ ...item.effort, caseId: item.id, kind: "buyer-effort" }] : []),
    ...data.responses.flatMap((item) => item.effort ? [{ ...item.effort, caseId: item.caseId, responseId: item.id, kind: "supplier-effort" }] : []),
    ...(c ? [{ ...c.effort, workflow: c.workflow, buyerContext: c.buyerContext, valueBand: c.valueBand,
      period: c.period, reform: c.reform, agentUse: c.agentUse, caseId: c.caseId, agentCaseId: c.agentCaseId, kind: "comparator" }] : []),
    ...(data.cash ? [{ ...data.cash, kind: "government-spending-avoided" }] : []),
    ...(data.cost ? [{ ...data.cost, kind: "programme-cost" }] : []),
    ...data.prices.map((price) => ({ ...price, kind: "contract-price" })),
  ];
  return {
    scope: "synthetic-local-only", asOf: businessCaseSnapshotAsOf, calculationVersion: "synthetic-business-case-v1",
    workflow: data.workflow, buyerContext: data.buyerContext, valueBand: data.valueBand, period: data.period,
    buyerEffort: { reportedActiveHours: buyer.reportedActiveHours, reported: buyer.reported, applicable: data.cases.length,
      missing: buyer.missing, coveragePercent: buyer.coveragePercent },
    supplierEffort: { reportedActiveHours: supplier.reportedActiveHours, reported: supplier.reported,
      applicableStartedResponses: data.responses.length, missing: supplier.missing, coveragePercent: supplier.coveragePercent,
      submitted: data.responses.filter((r) => r.submitted).length, unsubmitted: data.responses.filter((r) => !r.submitted).length },
    comparison: { agentCaseHours: comparable ? matchedCase!.effort!.hours : "unknown",
      noAgentCaseHours: comparable ? c!.effort.hours : "unknown",
      differenceHours: comparable ? c!.effort.hours - matchedCase!.effort!.hours : "unknown",
      comparator: comparable ? "comparable post-reform without agents" : "unknown",
      classification: "descriptive capacity, not cash", attribution: comparable ? "not established" : "unknown" },
    finance: { currency: "EUR", evidencedGovernmentSpendingAvoided: data.cash?.euros ?? "unknown",
      incrementalProgrammeCost: data.cost?.euros ?? "unknown", supplierEffortInGovernmentReturn: false,
      freedHoursAutomaticallyCash: false, agentAttribution: comparable ? "not established" : "unknown", roi: "unknown", payback: "unknown", npv: "unknown" },
    priceAnalysis: { currency: "EUR", recordedPrices: data.prices.map((p) => p.euros),
      comparableQuantityAndQuality: "unknown", forecastPurchasePriceSavingsAsBenefit: false, attributablePriceSaving: "unknown" },
    planning: { effortPercentages: [20, 35, 50], adoptionYears: [3, 5, 7],
      classification: "unweighted illustrative assumptions", forecastOrExpectedReturn: false,
      freedHours: data.illustrativeFreedHours === null ? null : { hours: data.illustrativeFreedHours,
        classification: "illustrative assumption", automaticallyCountedAsCash: false } },
    limitations: "Fictional local records only; no actual measurement, causal attribution, forecast or established return. Missing effort is not zero.",
    provenance: { workflow: data.workflow, buyerContext: data.buyerContext, valueBand: data.valueBand, period: data.period,
      cases: data.cases.map((item) => ({ id: item.id, effortId: item.effort?.id ?? null })),
      responses: data.responses.map((item) => ({ id: item.id, caseId: item.caseId, submitted: item.submitted, effortId: item.effort?.id ?? null })),
      records, missing: { buyerReports: buyer.missing, supplierReports: supplier.missing, comparator: !comparable,
        programmeCost: data.cost === null, cashSavings: data.cash === null } },
  };
}
