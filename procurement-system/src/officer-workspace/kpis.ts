// This module consumes only synthetic, explicitly scoped measurement evidence.
export type Instant = { instant: string; recordedAt: string; source: string };
export type Effort = { id: string; subject: string; hours: number; kind: "measured" | "stubbed-estimate";
  source: string; recordedAt: string; supersedes?: string };
export type Response = { id: string; startedAt: string; submittedAt: string | null; effortCompleteAt: string | null };
export type Unit = { id: string; workflow: string; unit: "procedure" | "call-off"; createdAt: string;
  buyerEffortCompleteAt: string | null; signatureCompleteAt: string | null; publicationApplicable: boolean | null;
  initiation: Instant[]; publications: Instant[]; signatures: Instant[];
  responses: Response[]; effort: Effort[] };

export function isKpiTimestamp(value: string): boolean {
  return /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?(?:Z|[+-]\d\d:\d\d)$/.test(value) && Number.isFinite(Date.parse(value));
}
const timestamp = (value: string): number => {
  if (!isKpiTimestamp(value)) {
    throw new Error("An offset-qualified timestamp is required");
  }
  return Date.parse(value);
};
const stats = (values: number[]) => {
  const durations = [...values].sort((a, b) => a - b);
  const n = durations.length;
  return { durations, observed: n, mean: n ? durations.reduce((a, b) => a + b, 0) / n : null,
    median: n ? (durations[Math.floor((n - 1) / 2)] + durations[Math.floor(n / 2)]) / 2 : null };
};
const sum = (values: number[]) => values.reduce((a, b) => a + b, 0);

function activeEffort(unit: Unit, asOf: number) {
  const all = unit.effort.filter((r) => timestamp(r.recordedAt) <= asOf);
  const ids = new Set<string>(), replaced = new Set<string>();
  for (const r of all) {
    if (!r.id || ids.has(r.id) || !r.source || !Number.isFinite(r.hours) || r.hours < 0 ||
      !["measured", "stubbed-estimate"].includes(r.kind) ||
      (r.subject !== "buyer" && !unit.responses.some((s) => s.id === r.subject))) throw new Error("Invalid effort evidence");
    if (r.supersedes) {
      const prior = all.find((p) => p.id === r.supersedes);
      if (!prior || prior.subject !== r.subject || timestamp(prior.recordedAt) > timestamp(r.recordedAt) ||
        replaced.has(prior.id) || prior.id === r.id) throw new Error("Invalid correction");
      replaced.add(prior.id);
    }
    ids.add(r.id);
  }
  // Corrections must form an acyclic chain.
  for (const r of all) {
    let current: Effort | undefined = r;
    const seen = new Set<string>();
    while (current?.supersedes) {
      if (seen.has(current.id)) throw new Error("Cyclic correction");
      seen.add(current.id);
      current = all.find((p) => p.id === current!.supersedes);
    }
  }
  return all.map((r) => ({ id: r.id, subject: r.subject, hours: r.hours, kind: r.kind,
    source: r.source, recordedAt: r.recordedAt, ...(r.supersedes ? { supersedes: r.supersedes } : {}),
    active: !replaced.has(r.id) }));
}

function effortFor(reports: ReturnType<typeof activeEffort>, subject: string, complete: boolean) {
  const scoped = reports.filter((r) => r.subject === subject);
  const active = scoped.filter((r) => r.active);
  const measured = sum(active.filter((r) => r.kind === "measured").map((r) => r.hours));
  const estimated = sum(active.filter((r) => r.kind === "stubbed-estimate").map((r) => r.hours));
  return { status: complete && active.length ? "observed" : active.length ? "partial" : "missing",
    hours: complete && active.length ? measured + estimated : null,
    measuredHours: active.length ? measured : null, estimatedHours: active.length ? estimated : null, reports: scoped };
}
function observed(events: Instant[], asOf: number, last = false) {
  const available = events.filter((e) => timestamp(e.recordedAt) <= asOf && timestamp(e.instant) <= asOf)
    .map((e) => ({ instant: e.instant, recordedAt: e.recordedAt, source: e.source }))
    .sort((a, b) => timestamp(a.instant) - timestamp(b.instant));
  return (last ? available.at(-1) : available[0]) ?? null;
}
function elapsed(start: Instant | null, end: Instant | null, applicable: boolean | null) {
  if (applicable === false) return { status: "not-applicable", hours: null };
  if (applicable === null) return { status: "unknown-applicability", hours: null };
  if (!end) return { status: "missing-signature", hours: null };
  if (!start) return { status: "missing-start", hours: null };
  const hours = (timestamp(end.instant) - timestamp(start.instant)) / 3600000;
  return hours < 0 ? { status: "invalid-order", hours: null } : { status: "observed", hours };
}

export function calculateKpis(evidence: Unit[], asOf: string) {
  const cutoff = timestamp(asOf);
  const units = evidence.filter((u) => timestamp(u.createdAt) <= cutoff).map((u) => {
    const reports = activeEffort(u, cutoff);
    const initiation = observed(u.initiation, cutoff);
    const publication = observed(u.publications, cutoff);
    const latestObservedSignature = observed(u.signatures, cutoff, true);
    const signature = u.signatureCompleteAt && timestamp(u.signatureCompleteAt) <= cutoff ? latestObservedSignature : null;
    const responses = u.responses.filter((r) => timestamp(r.startedAt) <= cutoff).map((r) => ({
      id: r.id, startedAt: r.startedAt, submitted: r.submittedAt !== null && timestamp(r.submittedAt) <= cutoff,
      effort: effortFor(reports, r.id, r.effortCompleteAt !== null && timestamp(r.effortCompleteAt) <= cutoff),
    }));
    return { id: u.id, workflow: u.workflow, unit: u.unit, createdAt: u.createdAt, initiation, publication, signature,
      latestObservedSignature, signatureCompleteAt: signature ? u.signatureCompleteAt : null,
      publicationApplicable: u.publicationApplicable,
      buyer: effortFor(reports, "buyer", u.buyerEffortCompleteAt !== null && timestamp(u.buyerEffortCompleteAt) <= cutoff),
      responses, fullFlow: elapsed(initiation, signature, true),
      publicationToSignature: elapsed(publication, signature, u.publicationApplicable) };
  });
  const groups: Record<string, typeof units> = {};
  for (const u of units) {
    const key = u.unit === "procedure" ? u.workflow : `${u.workflow} / call-off`;
    (groups[key] ??= []).push(u);
  }
  const workflows = Object.fromEntries(Object.entries(groups).map(([key, group]) => {
    const buyer = group.map((u) => u.buyer);
    const responses = group.flatMap((u) => u.responses);
    const aggregate = (items: typeof buyer) => {
      const valid = items.filter((x) => x.hours !== null);
      return { eligible: items.length, observed: valid.length, missing: items.length - valid.length,
        partial: items.filter((x) => x.status === "partial").length,
        coverage: items.length ? valid.length / items.length : null,
        totalHours: valid.length ? sum(valid.map((x) => x.hours!)) : null,
        meanHours: valid.length ? sum(valid.map((x) => x.hours!)) / valid.length : null,
        measuredHours: valid.length ? sum(valid.map((x) => x.measuredHours!)) : null,
        estimatedHours: valid.length ? sum(valid.map((x) => x.estimatedHours!)) : null,
        withEstimates: valid.filter((x) => x.reports.some((r) => r.active && r.kind === "stubbed-estimate")).length };
    };
    const full = group.map((u) => u.fullFlow), pub = group.map((u) => u.publicationToSignature);
    return [key, { unit: group[0].unit, units: group.length, buyer: aggregate(buyer),
      supplier: { ...aggregate(responses.map((r) => r.effort)), started: responses.length,
        submitted: responses.filter((r) => r.submitted).length, unsubmitted: responses.filter((r) => !r.submitted).length },
      fullFlow: { ...stats(full.flatMap((x) => x.hours === null ? [] : [x.hours])),
        eligibleSigned: group.filter((u) => u.signature).length,
        missingInitiation: full.filter((x) => x.status === "missing-start").length,
        missingSignature: full.filter((x) => x.status === "missing-signature").length,
        invalidOrder: full.filter((x) => x.status === "invalid-order").length },
      publicationToSignature: { ...stats(pub.flatMap((x) => x.hours === null ? [] : [x.hours])),
        applicablePublishedSigned: group.filter((u) => u.publicationApplicable === true && u.publication && u.signature).length,
        notApplicable: pub.filter((x) => x.status === "not-applicable").length,
        unknownApplicability: pub.filter((x) => x.status === "unknown-applicability").length,
        missingPublication: pub.filter((x) => x.status === "missing-start").length,
        missingSignature: pub.filter((x) => x.status === "missing-signature").length,
        invalidOrder: pub.filter((x) => x.status === "invalid-order").length } }] as const;
  }));
  return { asOf, calculationVersion: "synthetic-kpi-v1", scope: "synthetic-local-only", workflows, units };
}

function event(instant: string, source: string): Instant { return { instant, recordedAt: instant, source }; }
function fixture(id: string, workflow: string, initiation: string | null, publication: string | null,
  signature: string, buyer: number[] | null, supplier: number | null | undefined, submitted = true): Unit {
  const sources = (value: string | null, name: string) => value ? [event(value, `synthetic ${name}`)] : [];
  const effort: Effort[] = [];
  for (const [index, hours] of (buyer ?? []).entries()) effort.push({ id: `${id}-buyer-${index}`, subject: "buyer",
    hours, kind: "measured", source: "synthetic buyer report", recordedAt: signature });
  if (supplier != null) effort.push({ id: `${id}-supplier`, subject: "response-1", hours: supplier, kind: "measured",
    source: "synthetic supplier report", recordedAt: signature });
  return { id, workflow, unit: "procedure", createdAt: initiation ?? publication ?? signature,
    buyerEffortCompleteAt: buyer !== null ? signature : null, signatureCompleteAt: signature, publicationApplicable: publication !== null,
    initiation: sources(initiation, "initiation"), publications: sources(publication, "platform-publication"),
    signatures: sources(signature, "last required signature"),
    responses: supplier === undefined ? [] : [{ id: "response-1", startedAt: initiation ?? publication ?? signature,
      submittedAt: submitted ? signature : null, effortCompleteAt: supplier !== null ? signature : null }], effort };
}

export function syntheticKpiEvidence(scenario: "KPI-001" | "KPI-002"): Unit[] {
  if (scenario === "KPI-001") return [
    fixture("KPI001-OPEN-A", "open-procedure", "2026-01-05T09:00:00+02:00", "2026-01-06T09:00:00+02:00", "2026-01-08T09:00:00+02:00", [1.5, 0.5], 2),
    fixture("KPI001-OPEN-B", "open-procedure", "2026-01-10T09:00:00+02:00", "2026-01-12T09:00:00+02:00", "2026-01-13T21:00:00+02:00", [1, 1.5], 3),
    fixture("KPI001-RESTRICTED-A", "restricted-procedure", "2026-01-21T09:00:00+02:00", "2026-01-21T15:00:00+02:00", "2026-01-24T15:00:00+02:00", [3, 1], 1.5),
    fixture("KPI001-RESTRICTED-B", "restricted-procedure", "2026-01-25T00:00:00+02:00", "2026-01-26T00:00:00+02:00", "2026-01-27T12:00:00+02:00", [1.5, 0.5], 2.5),
  ];
  return [
    fixture("KPI002-OPEN-A", "open-procedure", "2026-01-05T09:00:00+02:00", "2026-01-06T09:00:00+02:00", "2026-01-08T09:00:00+02:00", [1.5], 1.5),
    fixture("KPI002-OPEN-B", "open-procedure", "2026-01-10T09:00:00+02:00", "2026-01-11T09:00:00+02:00", "2026-01-13T21:00:00+02:00", null, null, false),
    fixture("KPI002-OPEN-D", "open-procedure", null, "2026-01-15T09:00:00+02:00", "2026-01-17T09:00:00+02:00", [2.5], 2.5),
    fixture("KPI002-BELOW-THRESHOLD", "below-threshold", "2026-01-20T09:00:00+02:00", null, "2026-01-21T09:00:00+02:00", [2.5], undefined),
  ];
}

// Contract journeys record part of the effort through the workspace. The planted fixture supplies the timing events
// and the other side's effort; the journey side's reports come only from what the actor declared.
export const kpiJourneys = {
  "KPI-001": { side: "buyer" as const, cases: ["KPI001-OPEN-A", "KPI001-OPEN-B", "KPI001-RESTRICTED-A", "KPI001-RESTRICTED-B"] },
  "KPI-002": { side: "supplier" as const, cases: ["KPI002-OPEN-A"] },
};
export const kpiFixtureCases = new Set((["KPI-001", "KPI-002"] as const).flatMap((s) => syntheticKpiEvidence(s).map((u) => u.id)));
export type DeclaredEffort = { id: string; caseReference: string; subject: string; hours: number; kind: "measured" | "stubbed-estimate";
  source: string; recordedAt: string; supersedes: string | null };

export function journeyKpiEvidence(scenario: "KPI-001" | "KPI-002", declared: DeclaredEffort[],
  complete: { caseReference: string; subject: string; declaredAt: string }[]): Unit[] {
  const journey = kpiJourneys[scenario];
  return syntheticKpiEvidence(scenario).map((unit) => {
    if (!journey.cases.includes(unit.id)) return unit;
    const buyer = journey.side === "buyer";
    const own = declared.filter((r) => r.caseReference === unit.id && (r.subject === "buyer") === buyer);
    const done = complete.find((c) => c.caseReference === unit.id && (c.subject === "buyer") === buyer)?.declaredAt ?? null;
    // The fixture has one started response per case; a supplier's declared effort belongs to it.
    const subject = buyer ? "buyer" : unit.responses[0]?.id;
    return { ...unit,
      buyerEffortCompleteAt: buyer ? done : unit.buyerEffortCompleteAt,
      responses: buyer ? unit.responses : unit.responses.map((r) => ({ ...r, effortCompleteAt: done })),
      effort: [...unit.effort.filter((e) => (e.subject === "buyer") !== buyer),
        ...(subject ? own.map((r) => ({ id: r.id, subject, hours: r.hours, kind: r.kind, source: r.source, recordedAt: r.recordedAt,
          ...(r.supersedes ? { supersedes: r.supersedes } : {}) })) : [])] };
  });
}
