import { calculateKpis } from "./kpis.ts";
import type { WorkspaceReportingEvidence } from "../reporting/campaign.ts";

export function calculateBusinessCase(evidence: WorkspaceReportingEvidence) {
  const report = calculateKpis(evidence.units.map((unit) => unit.kpi), evidence.asOf);
  const measured = new Map(report.units.map((unit) => [unit.id, unit]));
  const groups = new Map<string, typeof evidence.units>();
  for (const unit of evidence.units) {
    const key = JSON.stringify([unit.kpi.workflow, unit.kpi.unit, unit.buyerContext]);
    groups.set(key, [...(groups.get(key) ?? []), unit]);
  }
  const classes = [...groups].map(([key, units]) => {
    const [workflow, unitType, buyerContext] = JSON.parse(key) as [string, string, string];
    const items = units.map((unit) => measured.get(unit.kpi.id)!).filter(Boolean);
    const buyer = items.map((unit) => unit.buyer), responses = items.flatMap((unit) => unit.responses);
    const summary = (values: typeof buyer) => {
      const observed = values.filter((value) => value.hours !== null);
      return {
        reportedActiveHours: observed.length ? observed.reduce((sum, value) => sum + value.hours!, 0) : "unknown" as const,
        measuredHours: observed.length ? observed.reduce((sum, value) => sum + value.measuredHours!, 0) : "unknown" as const,
        estimatedHours: observed.length ? observed.reduce((sum, value) => sum + value.estimatedHours!, 0) : "unknown" as const,
        reported: observed.length, missing: values.length - observed.length,
        coveragePercent: values.length ? 100 * observed.length / values.length : "unknown" as const,
      };
    };
    return {
      workflow, unitType, buyerContext, cases: items.length,
      buyerEffort: { ...summary(buyer), applicable: buyer.length },
      supplierEffort: { ...summary(responses.map((response) => response.effort)),
        applicableStartedResponses: responses.length, submitted: responses.filter((response) => response.submitted).length,
        unsubmitted: responses.filter((response) => !response.submitted).length },
    };
  });
  const effortRecords = report.units.flatMap((unit) => [
    ...unit.buyer.reports.map((record) => ({ ...record, caseId: unit.id, kind: "buyer-effort" })),
    ...unit.responses.flatMap((response) => response.effort.reports.map((record) =>
      ({ ...record, caseId: unit.id, responseId: response.id, kind: "supplier-effort" }))),
  ]);
  return {
    asOf: evidence.asOf, profile: evidence.profile, scope: "workspace-product-records", calculationVersion: "recorded-business-case-v1",
    classes,
    comparison: { comparator: "unknown", agentCaseHours: "unknown", noAgentCaseHours: "unknown",
      differenceHours: "unknown", classification: "descriptive capacity, not cash", attribution: "unknown" },
    finance: { currency: "unknown", evidencedGovernmentSpendingAvoided: "unknown", incrementalProgrammeCost: "unknown",
      supplierEffortInGovernmentReturn: false, freedHoursAutomaticallyCash: false, agentAttribution: "unknown",
      roi: "unknown", payback: "unknown", npv: "unknown" },
    priceAnalysis: { recordedPrices: "unknown", comparableQuantityAndQuality: "unknown",
      forecastPurchasePriceSavingsAsBenefit: false, attributablePriceSaving: "unknown" },
    planning: { classification: "not-configured", effortPercentages: [] as number[], adoptionYears: [] as number[],
      forecastOrExpectedReturn: false, freedHours: null },
    limitations: [
      "Effort is explicitly declared; estimates are reported separately and missing effort is not zero.",
      "A started response without an observed accepted submission is not proof that no submission occurred elsewhere.",
      "A comparable no-agent case, programme costs, cash savings and returns have not been established by these records.",
      "The selected workspace profile does not authorize real-user operation.",
    ],
    provenance: { records: effortRecords, cases: report.units.map((unit) => ({ id: unit.id })),
      missing: { buyerReports: classes.reduce((sum, group) => sum + group.buyerEffort.missing, 0),
        supplierReports: classes.reduce((sum, group) => sum + group.supplierEffort.missing, 0),
        comparator: true, programmeCost: true, cashSavings: true } },
  };
}
