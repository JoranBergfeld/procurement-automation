// Synthetic source registers for the OUTCOME-001/002 and VALUE-001/002 reporting exercises. They are recorded as
// ordinary product register records; the product calculates every report from them and stores no answers.
import type { DatabaseSync } from "node:sqlite";
import { recordSourceRegister, type SourceRecord, type SourceRegister } from "../../reporting/source-registers.ts";

export const OUTCOME_REGISTER_DATASET = "synthetic-outcome-registers";
const sourceTime = "2026-02-01T00:00:00Z";
const scope = "synthetic-local-only";

function record(kind: string, id: string, caseId: string | null, source: string, attributes: Record<string, unknown> = {},
  evidenceRef: string | null = `synthetic-evidence:${id}`): SourceRecord {
  return { id, kind, caseId, source: `synthetic ${source}`, version: "1", occurredAt: sourceTime, recordedAt: sourceTime,
    actorRole: "synthetic observer", evidenceRef, attributes };
}

function outcomeRecords(): SourceRecord[] {
  const records: SourceRecord[] = [];
  const kase = (id: string, caseId: string, workflow: string, buyer: string, population: string, effort: boolean) => {
    records.push(record("case", id, caseId, "case register", { workflow, buyer, competitive: true, challengeable: true, population }));
    if (effort) records.push(record("buyer-effort", `BUYER-EFFORT-${id.slice(5)}`, caseId, "buyer effort", { case: id, hours: 2 }));
  };
  for (const n of [1, 2, 3, 4]) kase(`CASE-OPEN-00${n}`, `OPEN-SYN-00${n}`, "open-procedure", "buyer-north", "outcome", n !== 2);
  kase("CASE-CALL-001", "CALL-SYN-001", "competitive-call-off", "buyer-south", "outcome", true);
  for (const [prefix, statuses] of [
    ["OPEN-001", ["yes", "unknown", "no"]], ["OPEN-003", ["no"]], ["OPEN-004", ["no", "no"]], ["CALL-001", ["no", "unknown"]],
  ] as const) {
    const [kind, number] = prefix.split("-");
    const caseId = `${kind}-SYN-${number}`;
    statuses.forEach((sme, index) => {
      const suffix = `${prefix}-${String.fromCharCode(65 + index)}`;
      records.push(record("bid", `BID-${suffix}`, caseId, "submission register", { bidder: suffix, sme }));
      records.push(record("sme-observation", `SME-${suffix}`, caseId, "SME observation", { bid: `BID-${suffix}`, sme }));
    });
  }
  records.push(record("review", "REVIEW-OPEN-001", "OPEN-SYN-001", "review register", { status: "pending" }));
  records.push(record("review", "REVIEW-OPEN-003", "OPEN-SYN-003", "review register", { status: "not-upheld" }));
  for (const [suffix, outcome] of [["OPEN-001-A", "changed"], ["OPEN-001-B", "pending"], ["OPEN-003-A", "unchanged"],
    ["OPEN-004-A", "unchanged"], ["CALL-001-A", "unchanged"]]) {
    const [kind, number] = suffix.split("-");
    const caseId = `${kind}-SYN-${number}`;
    records.push(record("recommendation", `AGENT-REC-${suffix}`, caseId, "evaluation agent", { outcome }));
    if (outcome !== "pending") records.push(record("recommendation-outcome", `OFFICER-OUTCOME-${suffix}`, caseId,
      "officer decision", { recommendation: `AGENT-REC-${suffix}`, outcome }));
  }
  records.push(record("response", "RESP-OPEN-001-A", "OPEN-SYN-001", "response register", { submitted: true }));
  records.push(record("supplier-effort", "SUPPLIER-EFFORT-OPEN-001-A", "OPEN-SYN-001", "supplier effort", { response: "RESP-OPEN-001-A", hours: 1 }));
  records.push(record("response", "RESP-OPEN-001-B", "OPEN-SYN-001", "response register", { submitted: false }));
  const guard = [1, 2, 3, 4, 5].map((n) => `PROC-GUARD-00${n}`);
  guard.forEach((caseId, i) => kase(`GUARD-CASE-00${i + 1}`, caseId, i === 4 ? "competitive-call-off" : "open-procedure",
    i === 4 ? "buyer-south" : "buyer-north", "guardrail", false));
  const equal = ["pass", "pass", "pass", "pass", "breach"];
  const access = ["pass", "pass", "inconclusive", "missing-evidence", "not-performed"];
  // The register lists the equal-treatment checks first, then the access checks, each in case order.
  guard.forEach((caseId, i) => records.push(record("guardrail-check", `GUARD-EQ-00${i + 1}`, caseId, "equal treatment check",
    { rule: "equal-treatment", applicable: true, result: equal[i] })));
  guard.forEach((caseId, i) => records.push(record("guardrail-check", `GUARD-ACCESS-00${i + 1}`, caseId, "access check",
    { rule: "restricted-access-disclosure", applicable: true, result: access[i] },
    i >= 3 ? null : `synthetic-evidence:GUARD-ACCESS-00${i + 1}`)));
  const audits = ["complete", "complete", "missing", "not-performed", "failed"];
  guard.forEach((caseId, i) => records.push(record("audit-record", `AUDIT-REC-00${i + 1}`, caseId, "audit record", { status: audits[i] })));
  records.push(record("incident", "INC-SYN-SUS-001", guard[2], "incident register", { status: "suspected" }));
  records.push(record("incident", "INC-SYN-CONF-001", guard[4], "incident register", { status: "confirmed" }));
  return records;
}

function businessCaseRegister(id: "VALUE-001" | "VALUE-002"): SourceRegister {
  const a = id === "VALUE-001";
  const includes = ["supervision", "rework", "off-platform work"];
  const first = `${id}-CASE-1`;
  const settings = { workflow: "published-tender", buyerContext: a ? "municipal-A" : "municipal-B", valueBand: "synthetic-band-1",
    period: "synthetic-post-reform-period", reform: "post-reform", registerCalculationVersion: "synthetic-business-case-v1",
    planning: { effortPercentages: [20, 35, 50], adoptionYears: [3, 5, 7], classification: "unweighted illustrative assumptions" },
    illustrativeFreedHours: a ? null : 4,
    limitations: "Fictional local records only; no actual measurement, causal attribution, forecast or established return. Missing effort is not zero." };
  const effort = (recordId: string, caseId: string, hours: number, kind: string, link: Record<string, unknown>) =>
    record(kind === "comparator-effort" ? kind : kind.replace(" ", "-"), recordId, caseId, kind === "comparator-effort" ? "no-agent buyer effort" : kind,
      { hours, includes, ...link });
  const money = (kind: string, recordId: string, euros: number, description: string) =>
    record(kind, recordId, null, "financial record", { euros, description });
  const records: SourceRecord[] = [
    record("case", first, first, "case register"), record("case", `${id}-CASE-2`, `${id}-CASE-2`, "case register"),
    effort(a ? "VALUE-001-BUYER-10H" : "VALUE-002-BUYER-8H", first, a ? 10 : 8, "buyer effort", { case: first }),
    record("response", `${id}-RESPONSE-1`, first, "response register", { submitted: true }),
    effort(a ? "VALUE-001-SUPPLIER-3H" : "VALUE-002-SUPPLIER-2H", first, a ? 3 : 2, "supplier effort", { response: `${id}-RESPONSE-1` }),
    record("response", `${id}-RESPONSE-2`, first, "response register", { submitted: false }),
    ...(a ? [
      effort("VALUE-001-COMPARATOR-14H", "VALUE-001-NO-AGENT-CASE-1", 14, "comparator-effort", { workflow: settings.workflow,
        buyerContext: settings.buyerContext, valueBand: settings.valueBand, period: settings.period, reform: "post-reform",
        agentUse: "none", agentCaseId: first }),
      money("government-spending-avoided", "VALUE-001-BUDGET-100EUR", 100, "avoided external transcription invoice"),
      money("programme-cost", "VALUE-001-COST-250EUR", 250, "incremental programme expenditure"),
    ] : [
      money("contract-price", "VALUE-002-PRICE-1000EUR", 1000, "observed contract price"),
      money("contract-price", "VALUE-002-PRICE-900EUR", 900, "observed contract price"),
    ]),
  ];
  return { datasetId: id, kind: "business-case", scope, settings, records,
    description: `Synthetic business-case source register ${id}; fictional records with simulated dates` };
}

export function seedReportingSourceRegisters(db: DatabaseSync): void {
  const registers: SourceRegister[] = [
    { datasetId: OUTCOME_REGISTER_DATASET, kind: "outcomes", scope, records: outcomeRecords(),
      description: "Synthetic outcome and guardrail source registers; fictional records with simulated dates",
      settings: { populationId: "SYN-OUTCOME-001-POP-1", cutoffId: "SYN-CUTOFF-001", guardrailPopulationId: "SYN-OUTCOME-002-POP-1",
        registerCalculationVersion: "SYNTHETIC-OUTCOME-CALC-001", sourceDescription: "closed synthetic source registers",
        supplierEffortPopulation: "separate-effort-fixture-OPEN-SYN-001" } },
    businessCaseRegister("VALUE-001"), businessCaseRegister("VALUE-002"),
  ];
  const recordedAt = new Date().toISOString();
  const dataset = db.prepare("INSERT OR IGNORE INTO reporting_datasets VALUES (?, 'synthetic', ?, ?)");
  for (const register of registers) {
    dataset.run(register.datasetId, register.description, recordedAt);
    recordSourceRegister(db, register, recordedAt);
  }
}
