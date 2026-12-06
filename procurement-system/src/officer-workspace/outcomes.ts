import { calculateKpis } from "./kpis.ts";
import { disputeSummary } from "./review-applications.ts";
import type { WorkspaceReportingEvidence } from "../reporting/campaign.ts";

const ratio = (count: number, total: number) => total ? `${count}/${total}` : "not-applicable";

export function calculateOutcomes(evidence: WorkspaceReportingEvidence) {
  const kpis = calculateKpis(evidence.units.map((unit) => unit.kpi), evidence.asOf);
  const measured = new Map(kpis.units.map((unit) => [unit.id, unit]));
  const groups = new Map<string, typeof evidence.units>();
  for (const unit of evidence.units) {
    const workflow = unit.kpi.unit === "procedure" ? unit.kpi.workflow : `${unit.kpi.workflow} / ${unit.kpi.unit}`;
    const key = JSON.stringify([workflow, unit.buyerContext]);
    groups.set(key, [...(groups.get(key) ?? []), unit]);
  }
  const outcomes: Record<string, Record<string, unknown>> = {};
  for (const [key, units] of groups) {
    const [workflow, buyer] = JSON.parse(key) as [string, string];
    const observed = units.flatMap((unit) => {
      const latest = new Map(unit.acceptedSubmissions.map((bid) => [bid.organisation, bid]));
      return [...latest.values()];
    });
    const competitive = units.filter((unit) => unit.competitive === true).length;
    const unknownCompetition = units.filter((unit) => unit.competitive === null).length;
    const applicable = competitive || unknownCompetition ? "unknown" : "not-applicable";
    const snapshot = { applications: units.flatMap((unit) => unit.applications), coverage: units.flatMap((unit) => unit.coverage) };
    (outcomes[workflow] ??= {})[buyer] = {
      units: units.length,
      competition: {
        applicable: competitive, unknownApplicability: unknownCompetition,
        directAwardsExcluded: units.filter((unit) => unit.competitive === false).length,
        observedAcceptedBidders: observed.length,
        exactlyOne: applicable, zeroBids: applicable, exactlyOneFraction: applicable,
        sme: { observedYes: observed.filter((bid) => bid.sme === "yes").length,
          observedNo: observed.filter((bid) => bid.sme === "no").length,
          observedUnknown: observed.filter((bid) => bid.sme === "unknown").length,
          participationFraction: applicable, statusSource: "response-specific supplier declaration, where recorded" },
        coverage: "unknown",
        note: "Accepted submissions are observed actions, not a complete bidder population; withdrawal and coverage are not established.",
      },
      disputes: { ...disputeSummary(units.map((unit) => unit.kpi.id), snapshot),
        note: "Challengeability and register completeness are recorded declarations, not legal determinations." },
      agent: { recommendations: "unknown", materiallyChangedAfterApproval: "not-observable" },
    };
  }
  const buyers = kpis.units.map((unit) => unit.buyer);
  const responses = kpis.units.flatMap((unit) => unit.responses);
  const reported = (items: { hours: number | null }[]) => items.filter((item) => item.hours !== null).length;
  const buyerReported = reported(buyers), supplierReported = reported(responses.map((response) => response.effort));
  const concluded = kpis.units.filter((unit) => unit.signature !== null).length;
  const registerUnits = evidence.units.filter((unit) => unit.applications.length || unit.coverage.length);
  const disputeRegister = {
    asOf: evidence.asOf,
    ...disputeSummary(registerUnits.map((unit) => unit.kpi.id), {
      applications: registerUnits.flatMap((unit) => unit.applications),
      coverage: registerUnits.flatMap((unit) => unit.coverage),
    }),
    populationBasis: "selected cases with register activity or coverage declarations; other cases are not assessed",
  };
  return {
    asOf: evidence.asOf, profile: evidence.profile, scope: "workspace-product-records", calculationVersion: "recorded-outcomes-v1",
    source: "selected workspace case, measurement, submission and review-application records",
    population: { cases: kpis.units.length }, outcomes, disputeRegister,
    effort: {
      buyer: { applicable: buyers.length, reported: buyerReported, missing: buyers.length - buyerReported,
        coverage: ratio(buyerReported, buyers.length), missingValue: "not-reported-not-zero" },
      supplier: { started: responses.length, submitted: responses.filter((response) => response.submitted).length,
        notSubmitted: responses.filter((response) => !response.submitted).length, reported: supplierReported,
        missing: responses.length - supplierReported, coverage: ratio(supplierReported, responses.length),
        missingValue: "not-reported-not-zero" },
    },
    guardrails: {
      checks: { "restricted-access-disclosure": { applicable: "unknown", unknownApplicability: kpis.units.length,
        resultsReturned: 0, passes: "unknown", breaches: "unknown", inconclusive: "unknown",
        missingEvidence: "unknown", notPerformed: kpis.units.length, coverage: "unknown", complianceAssessment: "unknown" } },
      audit: { applicableConcludedCases: concluded, complete: "unknown", missing: "unknown",
        notPerformed: "unknown", failed: "unknown" },
      incidents: { recorded: "unknown", suspected: "unknown", confirmed: "unknown",
        note: "The incident register has no case association or suspected/confirmed classification." },
    },
    limitations: [
      "Competition coverage, case-scoped incident classification and compliance are not established.",
      "A simulated award signature is not proof of a legally effective contract or case closure.",
      "A started response without an observed accepted submission is not proof that no submission occurred elsewhere.",
      "The selected workspace profile does not authorize real-user operation.",
    ],
    provenance: { units: evidence.units.filter((unit) => measured.has(unit.kpi.id)).map((unit) => ({
      case: unit.kpi.id, caseContext: unit.caseContext, acceptedSubmissions: unit.acceptedSubmissions,
      responseSources: unit.responseSources,
      effortReportIds: unit.kpi.effort.map((item) => item.id),
      reviewApplicationIds: unit.applications.map((item) => item.id),
      coverage: unit.coverage.map((item) => ({ challengeable: item.challengeable, complete: item.complete, recordedAt: item.recorded_at })),
    })) },
  };
}
