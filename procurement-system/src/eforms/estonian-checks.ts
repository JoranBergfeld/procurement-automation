// Hand-encoded Estonian Public Procurement Act (Riigihangete seadus, RHS) procedure checks.
// Each check cites its provision. The figures come from the working translations in
// docs/research/eforms-publication.md §2.1; no legal review has been performed. A check that cannot be
// decided from the encoded rule and the supplied facts is inconclusive, never a pass.

export const estonianRuleset = {
  id: "ee-rhs-procedure-checks",
  version: "2026-11-01.1",
  law: "Riigihangete seadus (RHS), consolidated text RT I, 03.07.2026, 7, in force from 2026-11-01",
  law_url: "https://www.riigiteataja.ee/akt/103072026007",
  research: "docs/research/eforms-publication.md",
  legal_review: "not performed",
} as const;

// Applicable rules that are not encoded. They are reported with every result and are never counted as passed.
export const estonianKnownGaps = [
  "The Estonian eForms field matrix (which EU-optional fields the register makes mandatory or unused, RHS § 181(5)) is not published in machine-readable form and is not checked.",
  "Whether the threshold marking under RHS § 45(6) is correct for the estimated value is not checked; threshold amounts are not encoded.",
  "The contract-category-specific open-procedure minimum under RHS § 93 is not encoded; only what holds under every listed minimum is decided.",
  "Publication sequencing against the register and the Publications Office (RHS § 82(1^1)) is not checked; the legal status of platform availability is unresolved.",
  "Any additional validation applied by the register (RHR) is unknown and is not checked.",
] as const;

export type ProcedureFacts = {
  procedure?: string;
  contractNature?: "supplies" | "services" | "works";
  thresholdOrVoluntaryTedFlag?: boolean;
  // Dispatch to the Publications Office (open procedure) or submission to the register (simple procurement).
  dispatchDate?: string;
  tenderDeadline?: string;
  // A prior information notice or urgency is relied on to shorten the open-procedure deadline.
  reducedDeadlineBasis?: boolean;
};

export type EstonianCheck = {
  id: string;
  source: string;
  requirement: string;
  status: "pass" | "failed" | "inconclusive" | "not-applicable";
  detail: string;
};

function daysBetween(from: string | undefined, to: string | undefined): number | null {
  const pattern = /^\d{4}-\d{2}-\d{2}$/;
  if (!from || !to || !pattern.test(from) || !pattern.test(to)) return null;
  const days = (Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000;
  return Number.isInteger(days) ? days : null;
}

type Outcome = Pick<EstonianCheck, "status" | "detail">;
const outcome = (status: EstonianCheck["status"], detail: string): Outcome => ({ status, detail });

function openProcedureDeadline(facts: ProcedureFacts, days: number | null): Outcome {
  if (facts.procedure !== "open") return outcome("not-applicable", "The procedure is not an open procedure.");
  if (days === null || typeof facts.reducedDeadlineBasis !== "boolean") {
    return outcome("inconclusive", "The dispatch date, tender deadline or deadline-reduction basis is not supplied.");
  }
  const [lowest, highest] = facts.reducedDeadlineBasis ? [15, 25] : [30, 45];
  if (days < lowest) return outcome("failed", `${days} days is shorter than every listed minimum (${lowest} days is the shortest).`);
  if (days >= highest) return outcome("pass", `${days} days meets every listed minimum (${highest} days is the longest).`);
  return outcome("inconclusive", `${days} days is between the listed minimums (${lowest} and ${highest} days); the category-specific minimum is not encoded.`);
}

function simpleProcurementDeadline(facts: ProcedureFacts, days: number | null): Outcome {
  if (facts.procedure !== "simple-procurement") return outcome("not-applicable", "The procedure is not a simple procurement.");
  const minimum = facts.contractNature === "works" ? 25 : facts.contractNature ? 15 : null;
  if (days === null || minimum === null) return outcome("inconclusive", "The submission date, tender deadline or contract nature is not supplied.");
  return days >= minimum
    ? outcome("pass", `${days} days meets the ${minimum}-day minimum for ${facts.contractNature}.`)
    : outcome("failed", `${days} days is shorter than the ${minimum}-day minimum for ${facts.contractNature}.`);
}

export function evaluateEstonianChecks(facts: ProcedureFacts): EstonianCheck[] {
  const days = daysBetween(facts.dispatchDate, facts.tenderDeadline);
  const checks: EstonianCheck[] = [
    {
      id: "EE-RHS-45-6-THRESHOLD-MARKING",
      source: "RHS § 45(6)",
      requirement: "The opening notice marks whether the value reaches the international threshold or voluntary transmission to the Publications Office is requested.",
      ...(typeof facts.thresholdOrVoluntaryTedFlag === "boolean"
        ? outcome("pass", `The marking is set (${facts.thresholdOrVoluntaryTedFlag ? "yes" : "no"}). Its correctness for the estimated value is not checked.`)
        : outcome("inconclusive", "The marking is not supplied.")),
    },
    {
      id: "EE-RHS-93-OPEN-PROCEDURE-DEADLINE",
      source: "RHS § 93",
      requirement: "Open-procedure minimum tender deadlines of 30, 35 or 45 days (15 or 25 days with a prior information notice or urgency) run from dispatch of the notice to the Publications Office.",
      ...openProcedureDeadline(facts, days),
    },
    {
      id: "EE-RHS-125-SIMPLE-PROCUREMENT-DEADLINE",
      source: "RHS § 125",
      requirement: "A simple-procurement tender deadline is at least 15 days (supplies or services) or 25 days (works) from submission of the notice to the register.",
      ...simpleProcurementDeadline(facts, days),
    },
  ];
  if (facts.procedure !== "open" && facts.procedure !== "simple-procurement") {
    checks.push({
      id: "EE-RHS-DEADLINE-RULE-NOT-ENCODED",
      source: "RHS §§ 93, 125 (no sourced rule encoded for this procedure type)",
      requirement: "A sourced minimum-deadline rule must exist for the procedure type before its deadline can be checked.",
      ...outcome("inconclusive", facts.procedure ? `No sourced deadline rule is encoded for procedure type "${facts.procedure}".` : "The procedure type is not supplied."),
    });
  }
  return checks;
}
