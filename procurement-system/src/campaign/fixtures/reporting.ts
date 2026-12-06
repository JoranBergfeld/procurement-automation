import type { DatabaseSync } from "node:sqlite";
import type { Effort, Instant, Unit } from "../../officer-workspace/kpis.ts";
import { recordCaseMeasurementFact } from "../../officer-workspace/effort.ts";

function event(instant: string, source: string): Instant {
  return { instant, recordedAt: instant, source };
}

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

// Standalone synthetic calculation inputs for the campaign compatibility adapter and test tooling.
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

export const kpiJourneys = {
  "KPI-001": { side: "buyer" as const, cases: ["KPI001-OPEN-A", "KPI001-OPEN-B", "KPI001-RESTRICTED-A", "KPI001-RESTRICTED-B"] },
  "KPI-002": { side: "supplier" as const, cases: ["KPI002-OPEN-A"] },
};

type DeclaredEffort = { id: string; caseReference: string; subject: string; hours: number; kind: "measured" | "stubbed-estimate";
  source: string; recordedAt: string; supersedes: string | null };

export function journeyKpiEvidence(scenario: "KPI-001" | "KPI-002", declared: DeclaredEffort[],
  complete: { caseReference: string; subject: string; declaredAt: string }[]): Unit[] {
  const journey = kpiJourneys[scenario];
  return syntheticKpiEvidence(scenario).map((unit) => {
    if (!journey.cases.includes(unit.id)) return unit;
    const buyer = journey.side === "buyer";
    const own = declared.filter((report) => report.caseReference === unit.id && (report.subject === "buyer") === buyer);
    const done = complete.find((item) => item.caseReference === unit.id && (item.subject === "buyer") === buyer)?.declaredAt ?? null;
    const subject = buyer ? "buyer" : unit.responses[0]?.id;
    return { ...unit,
      buyerEffortCompleteAt: buyer ? done : unit.buyerEffortCompleteAt,
      responses: buyer ? unit.responses : unit.responses.map((response) => ({ ...response, effortCompleteAt: done })),
      effort: [...unit.effort.filter((item) => (item.subject === "buyer") !== buyer),
        ...(subject ? own.map((report) => ({ id: report.id, subject, hours: report.hours, kind: report.kind,
          source: report.source, recordedAt: report.recordedAt,
          ...(report.supersedes ? { supersedes: report.supersedes } : {}) })) : [])] };
  });
}

export const fabricKpiReconciliationScopes = {
  "kpi-001-separate-timing-metrics": { caseId: "KPI001-OPEN-A", projection: "timing" },
  "kpi-002-missing-buyer-effort-not-zero": { caseId: "KPI002-OPEN-B", projection: "buyer-effort" },
  "kpi-002-missing-supplier-effort-not-zero": { caseId: "KPI002-OPEN-B", projection: "unsubmitted-effort" },
  "kpi-002-missing-initiation-not-publication": { caseId: "KPI002-OPEN-D", projection: "full-flow" },
  "kpi-002-nonpublished-not-substituted": { caseId: "KPI002-BELOW-THRESHOLD", projection: "publication-to-signature" },
} as const;

const missingInitiation = "No case initiation was recorded for this synthetic exercise item; no product case was invented.";
const caseCollision = "A case with this identifier already existed; it was not attributed to the synthetic exercise.";
const factBasis = "synthetic reporting exercise declaration";

function reportingSeedStatements(db: DatabaseSync) {
  return {
    caseInsert: db.prepare("INSERT OR IGNORE INTO cases VALUES (?, 'Synthetic reporting exercise', 'synthetic-reporting-seed', 1, ?)"),
    datasetCase: db.prepare("INSERT OR IGNORE INTO reporting_dataset_cases VALUES (?, ?)"),
    context: db.prepare(`INSERT INTO case_measurement_context VALUES (?, ?, ?, 'procedure', NULL,
      'synthetic-buyer-context', ?, ?, ?)`),
    notice: db.prepare(`INSERT INTO notice_events (case_reference, version, type, actor, details, created_at)
      VALUES (?, 1, 'platform-publication', 'synthetic-reporting-seed', 'synthetic reporting exercise', ?)`),
    award: db.prepare(`INSERT INTO award_decisions (tender_id, award_id, comparison_id, supplier_org, reason, officer, created_at)
      VALUES (?, ?, ?, 'synthetic-reporting-supplier', 'synthetic reporting exercise', 'officer-case-001', ?)`),
    signature: db.prepare("INSERT INTO award_signatures VALUES (?, 'officer-case-001', ?)"),
    response: db.prepare("INSERT INTO reporting_response_observations VALUES (?, ?, ?, ?, ?, ?)"),
    effort: db.prepare(`INSERT INTO effort_reports
      (id, case_reference, subject, hours, kind, activity, source, actor, supersedes, recorded_at)
      VALUES (?, ?, ?, ?, ?, 'synthetic reporting exercise', ?, 'synthetic-reporting-seed', NULL, ?)`),
    complete: db.prepare("INSERT OR IGNORE INTO effort_completeness VALUES (?, ?, 'synthetic-reporting-seed', ?)"),
    unavailable: db.prepare("INSERT OR IGNORE INTO reporting_dataset_unavailable_items VALUES (?, ?, ?, ?, ?, ?)"),
  };
}

/** Seeds one exercise unit as ordinary product records. Returns false when its case identifier is already taken. */
function seedReportingUnit(db: DatabaseSync, s: ReturnType<typeof reportingSeedStatements>,
  scenario: "KPI-001" | "KPI-002", unit: Unit): boolean {
  if (!s.caseInsert.run(unit.id, unit.createdAt).changes) return false;
  s.datasetCase.run(scenario, unit.id);
  const fact = { source: "synthetic reporting exercise", method: "seeded observation",
    actor: "synthetic-reporting-seed", recordedAt: unit.createdAt };
  s.context.run(unit.id, unit.workflow, unit.workflow, unit.workflow === "below-threshold" ? null : 1,
    JSON.stringify({ procedureType: fact, workflow: fact, buyerContext: fact, competitive: fact }), unit.createdAt);
  for (const publication of unit.publications) s.notice.run(unit.id, publication.instant);
  const awardId = `${unit.id}-reporting-award`;
  s.award.run(unit.id, awardId, `${unit.id}-reporting-comparison`, unit.signatureCompleteAt);
  s.signature.run(awardId, unit.signatureCompleteAt);
  const subject = unit.id === "KPI002-OPEN-A" ? "org-amber-pine" : `${unit.id}-reporting-supplier`;
  for (const item of unit.responses) s.response.run(unit.id, subject, item.startedAt, item.submittedAt,
    unit.signatureCompleteAt, "synthetic reporting exercise response observation");
  for (const item of unit.effort) {
    if ((scenario === "KPI-001" && item.subject === "buyer") ||
      (unit.id === "KPI002-OPEN-A" && item.subject !== "buyer")) continue;
    const owner = item.subject === "buyer" ? "buyer" : subject;
    s.effort.run(item.id, unit.id, owner, item.hours, item.kind, item.source, item.recordedAt);
  }
  if (scenario !== "KPI-001" && unit.buyerEffortCompleteAt) s.complete.run(unit.id, "buyer", unit.buyerEffortCompleteAt);
  if (unit.id !== "KPI002-OPEN-A" && unit.responses[0]?.effortCompleteAt)
    s.complete.run(unit.id, subject, unit.responses[0].effortCompleteAt);
  if (unit.id === "KPI002-OPEN-A") {
    db.prepare("INSERT OR IGNORE INTO access_case_resources VALUES (?, 'org-amber-pine', 'Synthetic reporting exercise', 0)").run(unit.id);
    db.prepare("INSERT OR IGNORE INTO access_assignments VALUES ('supplier-amber-pine', 'org-amber-pine', ?, 'view-case', 'active', 'synthetic-reporting-seed')").run(unit.id);
  }
  seedUnitMeasurementFacts(db, unit);
  return true;
}

// Facts the exercise declares but which the product cannot infer: no recorded initiation, no publication duty, and a
// started-response population known to be complete.
function seedUnitMeasurementFacts(db: DatabaseSync, unit: Unit): void {
  const common = { caseReference: unit.id, basis: factBasis, actor: "synthetic-reporting-seed", recordedAt: unit.createdAt };
  if (!unit.initiation.length) recordCaseMeasurementFact(db, { kind: "initiation-unobserved", ...common });
  if (!unit.publicationApplicable) recordCaseMeasurementFact(db, { kind: "publication-applicability", applicable: false, ...common });
  if (!unit.responses.length) recordCaseMeasurementFact(db, { kind: "response-population-complete", completeAt: unit.createdAt, ...common });
}

export function seedReporting(db: DatabaseSync): void {
  const grant = db.prepare("INSERT OR IGNORE INTO workspace_case_permissions VALUES (?, '*', ?, 'active')");
  for (const identity of ["ops-kpi-reader-001", "ops-kpi-reader-002", "programme-owner", "assurance-owner"])
    grant.run(identity, "reporting-kpis");
  for (const identity of ["programme-owner", "assurance-owner"])
    for (const permission of ["reporting-outcomes", "reporting-business-case", "reporting-records"]) grant.run(identity, permission);
  grant.run("assurance-owner", "reporting-audit");

  const dataset = db.prepare("INSERT OR IGNORE INTO reporting_datasets VALUES (?, 'synthetic', ?, ?)");
  const s = reportingSeedStatements(db);
  for (const scenario of ["KPI-001", "KPI-002"] as const) {
    const recordedAt = new Date().toISOString();
    if (!dataset.run(scenario, "Synthetic reporting exercise; selected cases and simulated observation dates", recordedAt).changes) continue;
    for (const unit of syntheticKpiEvidence(scenario))
      if (!seedReportingUnit(db, s, scenario, unit))
        s.unavailable.run(scenario, unit.id, unit.workflow, unit.unit, caseCollision, recordedAt);
  }
}

/**
 * Upgrades workspaces seeded before measurement facts existed: a unit without a recorded initiation becomes a case
 * whose initiation is recorded as unobserved, instead of an unavailable item, and declared facts are added.
 */
export function seedReportingMeasurementFacts(db: DatabaseSync): void {
  const seededDataset = db.prepare("SELECT 1 FROM reporting_datasets WHERE id = ? AND source_kind = 'synthetic'");
  const owned = db.prepare("SELECT 1 FROM cases WHERE reference = ? AND creator = 'synthetic-reporting-seed'");
  const s = reportingSeedStatements(db);
  for (const scenario of ["KPI-001", "KPI-002"] as const) {
    if (!seededDataset.get(scenario)) continue;
    for (const unit of syntheticKpiEvidence(scenario)) {
      const missing = db.prepare(`SELECT reason FROM reporting_dataset_unavailable_items
        WHERE dataset_id = ? AND item_reference = ?`).get(scenario, unit.id);
      if (missing?.reason === missingInitiation && seedReportingUnit(db, s, scenario, unit)) {
        db.prepare("DELETE FROM reporting_dataset_unavailable_items WHERE dataset_id = ? AND item_reference = ?").run(scenario, unit.id);
        continue;
      }
      if (owned.get(unit.id)) seedUnitMeasurementFacts(db, unit);
    }
  }
}

// Campaign tender runs record supplier response effort against the composed need case, which no supplier tender
// links to. The product only accepts effort from an assigned representative, so the synthetic profile assigns one.
export function seedCampaignNeedCaseEffortAccess(db: DatabaseSync): void {
  db.prepare("INSERT OR IGNORE INTO access_case_resources VALUES ('CASE-001-SYNTHETIC', 'org-amber-pine', 'Synthetic campaign need case', 0)").run();
  db.prepare(`INSERT OR IGNORE INTO access_assignments
    VALUES ('supplier-amber-pine', 'org-amber-pine', 'CASE-001-SYNTHETIC', 'view-case', 'active', 'synthetic-reporting-seed')`).run();
}

export function seedReportingUnavailableItems(db: DatabaseSync): void {
  const seededDataset = db.prepare(`SELECT 1 FROM reporting_datasets d
    WHERE d.id = ? AND d.source_kind = 'synthetic' AND EXISTS (
      SELECT 1 FROM reporting_dataset_cases dc JOIN cases c ON c.reference = dc.case_reference
      WHERE dc.dataset_id = d.id AND c.creator = 'synthetic-reporting-seed'
    )`);
  const existing = db.prepare("SELECT 1 FROM reporting_dataset_cases WHERE dataset_id = ? AND case_reference = ?");
  const unavailable = db.prepare("INSERT OR IGNORE INTO reporting_dataset_unavailable_items VALUES (?, ?, ?, ?, ?, ?)");
  for (const scenario of ["KPI-001", "KPI-002"] as const) {
    if (!seededDataset.get(scenario)) continue;
    for (const unit of syntheticKpiEvidence(scenario)) {
      if (!unit.initiation.length && !existing.get(scenario, unit.id))
        unavailable.run(scenario, unit.id, unit.workflow, unit.unit, missingInitiation, new Date().toISOString());
    }
  }
}
