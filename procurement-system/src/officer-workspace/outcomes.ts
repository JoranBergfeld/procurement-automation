// A closed synthetic snapshot, not an adapter to the operational case stores.
export const outcomeSnapshotAsOf = "2026-03-01T00:00:00Z";
const sourceTime = "2026-02-01T00:00:00Z";
const ratio = (n: number, d: number) => d ? `${n}/${d}` : "not-applicable";
type Applicability = boolean | null;
type Source = { id: string; source: string; version: string; occurredAt: string; recordedAt: string; caseId: string; actorRole: string; evidenceRef: string | null };
type Case = Source & { workflow: string; buyer: string; competitive: Applicability; challengeable: Applicability; buyerEffort: Source | null };
type Bid = Source & { bidder: string; sme: "yes" | "no" | "unknown"; smeEvent: Source };
type Review = Source & { status: "pending" | "upheld" | "not-upheld"; workflow?: string; buyer?: string };
type Recommendation = Source & { outcome: "changed" | "unchanged" | "pending" | "missing"; outcomeEvent: Source | null };
type Response = Source & { submitted: boolean; effort: Source | null };
type Check = Source & { rule: string; applicable: Applicability; result: "pass" | "breach" | "inconclusive" | "missing-evidence" | "not-performed" };
type Audit = Source & { status: "complete" | "missing" | "not-performed" | "failed" };
type Incident = Source & { status: "suspected" | "confirmed" };
type Evidence = { cases: Case[]; bids: Bid[]; reviews: Review[]; recommendations: Recommendation[];
  responses: Response[]; guardCases: Case[]; checks: Check[]; audits: Audit[]; incidents: Incident[] };

function event(id: string, caseId: string, source: string): Source {
  return { id, caseId, source: `synthetic ${source}`, version: "1", occurredAt: sourceTime, recordedAt: sourceTime,
    actorRole: "synthetic observer", evidenceRef: `synthetic-evidence:${id}` };
}
function fixtureCase(id: string, caseId: string, workflow: string, buyer: string, effort = false): Case {
  return { ...event(id, caseId, "case register"), workflow, buyer, competitive: true, challengeable: true,
    buyerEffort: effort ? event(`BUYER-EFFORT-${id.slice(5)}`, caseId, "buyer effort") : null };
}

export function syntheticOutcomes(): Evidence {
  const cases = [1, 2, 3, 4].map((n) => fixtureCase(`CASE-OPEN-00${n}`, `OPEN-SYN-00${n}`,
    "open-procedure", "buyer-north", n !== 2));
  cases.push(fixtureCase("CASE-CALL-001", "CALL-SYN-001", "competitive-call-off", "buyer-south", true));
  const bids: Bid[] = [];
  for (const [prefix, statuses] of [
    ["OPEN-001", ["yes", "unknown", "no"]], ["OPEN-003", ["no"]], ["OPEN-004", ["no", "no"]],
    ["CALL-001", ["no", "unknown"]],
  ] as const) {
    const [kind, number] = prefix.split("-");
    const caseId = `${kind}-SYN-${number}`;
    statuses.forEach((sme, index) => {
      const suffix = `${prefix}-${String.fromCharCode(65 + index)}`;
      bids.push({ ...event(`BID-${suffix}`, caseId, "submission register"), bidder: suffix, sme,
        smeEvent: event(`SME-${suffix}`, caseId, "SME observation") });
    });
  }
  const reviews: Review[] = [
    { ...event("REVIEW-OPEN-001", "OPEN-SYN-001", "review register"), status: "pending" },
    { ...event("REVIEW-OPEN-003", "OPEN-SYN-003", "review register"), status: "not-upheld" },
  ];
  const recommendations: Recommendation[] = [
    ["OPEN-001-A", "changed"], ["OPEN-001-B", "pending"], ["OPEN-003-A", "unchanged"],
    ["OPEN-004-A", "unchanged"], ["CALL-001-A", "unchanged"],
  ].map(([suffix, outcome]) => {
    const [kind, number] = suffix.split("-");
    const caseId = `${kind}-SYN-${number}`;
    return { ...event(`AGENT-REC-${suffix}`, caseId, "evaluation agent"), outcome: outcome as Recommendation["outcome"],
      outcomeEvent: outcome === "pending" ? null : event(`OFFICER-OUTCOME-${suffix}`, caseId, "officer decision") };
  });
  const responses: Response[] = [
    { ...event("RESP-OPEN-001-A", "OPEN-SYN-001", "response register"), submitted: true,
      effort: event("SUPPLIER-EFFORT-OPEN-001-A", "OPEN-SYN-001", "supplier effort") },
    { ...event("RESP-OPEN-001-B", "OPEN-SYN-001", "response register"), submitted: false, effort: null },
  ];
  const guardCases = [1, 2, 3, 4, 5].map((n) => fixtureCase(`GUARD-CASE-00${n}`, `PROC-GUARD-00${n}`,
    n === 5 ? "competitive-call-off" : "open-procedure", n === 5 ? "buyer-south" : "buyer-north"));
  const checks: Check[] = [];
  const equal: Check["result"][] = ["pass", "pass", "pass", "pass", "breach"];
  const access: Check["result"][] = ["pass", "pass", "inconclusive", "missing-evidence", "not-performed"];
  // The register lists the equal-treatment checks first, then the access checks, each in case order.
  guardCases.forEach((c, i) => checks.push({ ...event(`GUARD-EQ-00${i + 1}`, c.caseId, "equal treatment check"),
    rule: "equal-treatment", applicable: true, result: equal[i] }));
  guardCases.forEach((c, i) => checks.push({ ...event(`GUARD-ACCESS-00${i + 1}`, c.caseId, "access check"),
    evidenceRef: i >= 3 ? null : `synthetic-evidence:GUARD-ACCESS-00${i + 1}`,
    rule: "restricted-access-disclosure", applicable: true, result: access[i] }));
  const auditStatuses: Audit["status"][] = ["complete", "complete", "missing", "not-performed", "failed"];
  const audits = guardCases.map((c, i) => ({ ...event(`AUDIT-REC-00${i + 1}`, c.caseId, "audit record"), status: auditStatuses[i] }));
  const incidents: Incident[] = [
    { ...event("INC-SYN-SUS-001", guardCases[2].caseId, "incident register"), status: "suspected" },
    { ...event("INC-SYN-CONF-001", guardCases[4].caseId, "incident register"), status: "confirmed" },
  ];
  return { cases, bids, reviews, recommendations, responses, guardCases, checks, audits, incidents };
}

function checkSummary(checks: Check[]) {
  const applicable = checks.filter((c) => c.applicable === true);
  const count = (result: Check["result"]) => applicable.filter((c) => c.result === result).length;
  const resultsReturned = count("pass") + count("breach") + count("inconclusive");
  return { applicable: applicable.length, unknownApplicability: checks.filter((c) => c.applicable === null).length,
    resultsReturned, passes: count("pass"), breaches: count("breach"), inconclusive: count("inconclusive"),
    missingEvidence: count("missing-evidence"), notPerformed: count("not-performed"),
    coverage: ratio(resultsReturned, applicable.length), complianceAssessment: "unknown" };
}

export function calculateOutcomes(data: Evidence) {
  const outcomes: Record<string, Record<string, unknown>> = {};
  for (const c of data.cases) {
    (outcomes[c.workflow] ??= {})[c.buyer] = null;
  }
  for (const [workflow, buyers] of Object.entries(outcomes)) for (const buyer of Object.keys(buyers)) {
    const cases = data.cases.filter((c) => c.workflow === workflow && c.buyer === buyer);
    const competitive = cases.filter((c) => c.competitive === true);
    const challengeable = cases.filter((c) => c.challengeable === true);
    const unknownCompetition = cases.filter((c) => c.competitive === null).length;
    const unknownChallengeable = cases.filter((c) => c.challengeable === null).length;
    const byCase = competitive.map((c) => {
      const unique = new Map(data.bids.filter((b) => b.caseId === c.caseId).map((b) => [b.bidder, b]));
      return [...unique.values()];
    });
    const bids = byCase.flat();
    const yes = bids.filter((b) => b.sme === "yes").length;
    const no = bids.filter((b) => b.sme === "no").length;
    const unknown = bids.filter((b) => b.sme === "unknown").length;
    const knownBidCases = byCase.filter((bs) => bs.some((b) => b.sme === "yes")).length;
    const unknownCases = byCase.filter((bs) => !bs.some((b) => b.sme === "yes") && bs.some((b) => b.sme === "unknown")).length;
    const reviews = data.reviews.filter((r) => challengeable.some((c) => c.caseId === r.caseId));
    const resolved = reviews.filter((r) => r.status !== "pending");
    const upheld = resolved.filter((r) => r.status === "upheld").length;
    const recs = data.recommendations.filter((r) => cases.some((c) => c.caseId === r.caseId));
    const finalized = recs.filter((r) => r.outcome === "changed" || r.outcome === "unchanged");
    const changed = finalized.filter((r) => r.outcome === "changed").length;
    buyers[buyer] = {
      competition: { applicable: competitive.length, unknownApplicability: unknownCompetition,
        bidderCounts: byCase.map((bs) => bs.length), submittedBidders: bids.length,
        exactlyOne: byCase.filter((bs) => bs.length === 1).length, zeroBids: byCase.filter((bs) => bs.length === 0).length,
        exactlyOneFraction: unknownCompetition ? "unknown" : ratio(byCase.filter((bs) => bs.length === 1).length, competitive.length),
        sme: { yes, no, unknown, knownBidCases, unknownCases,
          participationFraction: unknownCases || unknownCompetition ? "unknown" : ratio(knownBidCases, competitive.length), knownBidderShare: ratio(yes, yes + no) } },
      disputes: { applicable: challengeable.length, unknownApplicability: unknownChallengeable,
        applications: reviews.length, per100: challengeable.length && !unknownChallengeable ? 100 * reviews.length / challengeable.length : null,
        pending: reviews.length - resolved.length, resolved: resolved.length, upheld,
        unmatched: data.reviews.filter((r) => !data.cases.some((c) => c.caseId === r.caseId) &&
          r.workflow === workflow && r.buyer === buyer).length, upheldFraction: ratio(upheld, resolved.length) },
      agent: { recommendations: recs.length, finalized: finalized.length, changed,
        pending: recs.filter((r) => r.outcome === "pending").length, missing: recs.filter((r) => r.outcome === "missing").length,
        changedFraction: ratio(changed, finalized.length) },
    };
  }
  const buyerReported = data.cases.filter((c) => c.buyerEffort).length;
  const supplierReported = data.responses.filter((r) => r.effort).length;
  const rules = [...new Set(data.checks.map((c) => c.rule))];
  const summaries = (checks: Check[]) => Object.fromEntries(rules.map((r) => [r, checkSummary(checks.filter((c) => c.rule === r))]));
  const auditSummary = (audits: Audit[]) => {
    const count = (s: Audit["status"]) => audits.filter((a) => a.status === s).length;
    return { applicable: audits.length, complete: count("complete"), missing: count("missing"),
      notPerformed: count("not-performed"), failed: count("failed") };
  };
  const incidentSummary = (incidents: Incident[]) => {
    const suspected = incidents.filter((i) => i.status === "suspected");
    const confirmed = incidents.filter((i) => i.status === "confirmed");
    return { suspected: suspected.length, confirmed: confirmed.length,
      suspectedIds: suspected.map((i) => i.id), confirmedIds: confirmed.map((i) => i.id) };
  };
  const guardByContext: Record<string, Record<string, unknown>> = {};
  for (const c of data.guardCases) {
    const buyers = guardByContext[c.workflow] ??= {};
    const ids = data.guardCases.filter((g) => g.workflow === c.workflow && g.buyer === c.buyer).map((g) => g.caseId);
    buyers[c.buyer] = { checks: summaries(data.checks.filter((check) => ids.includes(check.caseId))),
      audit: auditSummary(data.audits.filter((a) => ids.includes(a.caseId))),
      incidents: incidentSummary(data.incidents.filter((i) => ids.includes(i.caseId))) };
  }
  const events: Source[] = [
    ...data.cases, ...data.bids, ...data.bids.map((b) => b.smeEvent), ...data.reviews, ...data.recommendations,
    ...data.recommendations.flatMap((r) => r.outcomeEvent ? [r.outcomeEvent] : []),
    ...data.cases.flatMap((c) => c.buyerEffort ? [c.buyerEffort] : []), ...data.responses,
    ...data.responses.flatMap((r) => r.effort ? [r.effort] : []),
    ...data.checks, ...data.audits, ...data.incidents,
  ].map(({ id, caseId, source, version, occurredAt, recordedAt, actorRole, evidenceRef }) =>
    ({ id, caseId, source, version, occurredAt, recordedAt, actorRole, evidenceRef }));
  return {
    asOf: outcomeSnapshotAsOf, calculationVersion: "SYNTHETIC-OUTCOME-CALC-001", scope: "synthetic-local-only",
    source: "closed synthetic source registers",
    population: { id: "SYN-OUTCOME-001-POP-1", cutoffId: "SYN-CUTOFF-001", cases: data.cases.length,
      guardrailId: "SYN-OUTCOME-002-POP-1", guardrailCases: data.guardCases.length },
    outcomes, unmatchedApplications: data.reviews.filter((r) => !data.cases.some((c) => c.caseId === r.caseId)).length,
    effort: { buyer: { applicable: data.cases.length, reported: buyerReported, missing: data.cases.length - buyerReported,
      coverage: ratio(buyerReported, data.cases.length), missingValue: "not-reported-not-zero" },
    supplier: { population: "separate-effort-fixture-OPEN-SYN-001",
      started: data.responses.length, submitted: data.responses.filter((r) => r.submitted).length,
      notSubmitted: data.responses.filter((r) => !r.submitted).length, reported: supplierReported,
      missing: data.responses.length - supplierReported, coverage: ratio(supplierReported, data.responses.length), missingValue: "not-reported-not-zero" } },
    guardrails: { checks: summaries(data.checks), byContext: guardByContext,
      audit: auditSummary(data.audits), incidents: incidentSummary(data.incidents) },
    provenance: { events, observations: {
      cases: data.cases.map(({ id, caseId, workflow, buyer, competitive, challengeable, buyerEffort }) =>
        ({ id, caseId, workflow, buyer, competitive, challengeable, buyerEffortId: buyerEffort?.id ?? null })),
      bids: data.bids.map(({ id, caseId, bidder, sme, smeEvent }) => ({ id, caseId, bidder, sme, smeEventId: smeEvent.id })),
      reviews: data.reviews.map(({ id, caseId, status, workflow, buyer }) => ({ id, caseId, status, workflow, buyer })),
      recommendations: data.recommendations.map(({ id, caseId, outcome, outcomeEvent }) =>
        ({ id, caseId, outcome, outcomeEventId: outcomeEvent?.id ?? null })),
      responses: data.responses.map(({ id, caseId, submitted, effort }) => ({ id, caseId, submitted, effortId: effort?.id ?? null })),
      guardCases: data.guardCases.map(({ caseId, workflow, buyer }) => ({ caseId, workflow, buyer })),
      checks: data.checks.map(({ id, caseId, rule, applicable, result }) => ({ id, caseId, rule, applicable, result })),
      audits: data.audits.map(({ id, caseId, status }) => ({ id, caseId, status })),
      incidents: data.incidents.map(({ id, caseId, status }) => ({ id, caseId, status })),
    } },
  };
}
