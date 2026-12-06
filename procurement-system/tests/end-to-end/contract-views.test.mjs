// Shows, for each place where a contract view emits a state phrase or flag of its own, that another state yields a
// different value or nothing (oracle/README.md, "Evidence conventions", condition 6).
import { test } from "node:test";
import assert from "node:assert/strict";
import { syntheticKpiEvidence } from "../../src/campaign/fixtures/reporting.ts";
import { DatabaseSync } from "node:sqlite";
import { initializeWorkspace } from "../../src/storage/initialize.ts";
import { recordSourceRegister, sourceRegisterReport } from "../../src/reporting/source-registers.ts";
import { projectContractView } from "../../src/campaign/reporting-projections.ts";
import { calculateOutcomes } from "../../src/officer-workspace/outcomes.ts";
import { calculateBusinessCase } from "../../src/officer-workspace/business-case.ts";
import { kpiReportingViews, outcomeReportingViews, businessCaseReportingViews } from "../../src/reporting/views.ts";
import { populationView, sourceObservations } from "../../src/reporting/fabric-kpis.ts";
import { recordedReportingFixture } from "./fixtures/recorded-reporting.mjs";

const asOf = "2026-03-01T00:00:00Z";
const rollups = (data) => kpiReportingViews(data, asOf)["kpi-view"]["workflow-rollups"];

test("KPI-002 roll-ups distinguish unknown response coverage and not-applicable publication", () => {
  const planted = rollups(syntheticKpiEvidence("KPI-002"));
  assert.equal(planted["below-threshold"].supplier_effort_hours_per_started_response.status, "unknown");
  assert.equal(planted["below-threshold"].publication_to_signature_hours.status, "not-applicable");
  assert.equal("status" in planted["open-procedure"].supplier_effort_hours_per_started_response, false);
  assert.equal("status" in planted["open-procedure"].publication_to_signature_hours, false);
  assert.equal(planted["open-procedure"].full_flow_hours.unavailable_missing_initiation, 1);
  assert.equal("unavailable_missing_initiation" in planted["below-threshold"].full_flow_hours, false);

  // The non-published purchase gets a started, unsubmitted response, and its class gains a published, signed procedure.
  const data = syntheticKpiEvidence("KPI-002");
  data[3].responses.push({ id: "response-1", startedAt: "2026-01-20T10:00:00+02:00", submittedAt: null, effortCompleteAt: null });
  data.push({ ...structuredClone(data[0]), id: "KPI002-BELOW-PUBLISHED", workflow: "below-threshold" });
  const changed = rollups(data)["below-threshold"];
  const supplier = changed.supplier_effort_hours_per_started_response, interval = changed.publication_to_signature_hours;
  assert.equal("status" in supplier, false);
  assert.deepEqual([supplier.eligible_started_responses, supplier.submitted_count, supplier.unsubmitted_started_count, supplier.missing_count], [2, 1, 1, 1]);
  assert.equal("status" in interval, false);
  assert.deepEqual([interval.applicable_published_signed_procedures, interval.durations, interval.excluded_not_applicable_no_publication,
    interval.excluded_no_publication], [1, [48], 1, 0]);
});

test("KPI-002 states and rows repeat the product's recorded statuses: missing, not applicable, unknown and observed stay distinct", () => {
  const view = (data) => kpiReportingViews(data, asOf);
  const planted = view(syntheticKpiEvidence("KPI-002"));
  assert.deepEqual(Object.keys(planted["audit-export"]["source-observation-states"]).sort(), ["KPI002-BELOW-THRESHOLD", "KPI002-OPEN-B", "KPI002-OPEN-D"]);
  assert.deepEqual(planted["kpi-view"]["full-flow-rows"]["KPI002-OPEN-D"], { status: "unavailable", hours: null });

  const data = syntheticKpiEvidence("KPI-002");
  data[0].publications = [];              // published workflow, but no publication observed
  data[2].initiation = [{ instant: "2026-01-14T09:00:00+02:00", recordedAt: "2026-01-14T09:00:00+02:00", source: "synthetic initiation" }];
  data[3].publicationApplicable = null;   // not known whether publication applies
  data[1].effort.push({ id: "late-report", subject: "buyer", hours: 0, kind: "measured", source: "synthetic buyer report", recordedAt: "2026-01-14T00:00:00+02:00" });
  data[1].buyerEffortCompleteAt = "2026-01-14T00:00:00+02:00";
  const changed = view(data), states = changed["audit-export"]["source-observation-states"];
  assert.deepEqual(states["KPI002-OPEN-A"], { publication: { status: "missing", instant: null } });
  assert.equal(states["KPI002-OPEN-D"], undefined, "an observed initiation is not listed");
  assert.equal(states["KPI002-BELOW-THRESHOLD"], undefined, "unknown applicability is neither missing nor not applicable");
  assert.deepEqual(states["KPI002-OPEN-B"], { started_unsubmitted_supplier_response_effort: { status: "missing", hours: null } });
  // A reported zero is an observation of zero, which is exactly what the contract's forbidden check must be able to see.
  assert.deepEqual(changed["kpi-view"]["buyer-effort-rows"]["KPI002-OPEN-B"], { status: "observed", hours: 0 });
  assert.deepEqual(changed["kpi-view"]["full-flow-rows"]["KPI002-OPEN-D"], { status: "observed", hours: 72 });
  assert.deepEqual(changed["kpi-view"]["publication-to-signature-rows"]["KPI002-BELOW-THRESHOLD"], { status: "unknown-applicability", hours: null });
});

test("KPI-001 population flags are false when a timestamp has no offset or effort is attributed to a response that was not started", () => {
  const rows = sourceObservations("KPI-001", syntheticKpiEvidence("KPI-001"));
  assert.deepEqual([populationView(rows).all_timestamps_retain_offsets, populationView(rows).buyer_and_supplier_effort_are_separate], [true, true]);
  const stripped = rows.map((r) => r.observation_type === "initiation" ? { ...r, instant: String(r.instant).slice(0, 19) } : r);
  assert.equal(populationView(stripped).all_timestamps_retain_offsets, false);
  const misattributed = rows.map((r) => r.observation_type === "supplier-effort" ? { ...r, subject: "response-9" } : r);
  assert.equal(populationView(misattributed).buyer_and_supplier_effort_are_separate, false);
  assert.equal(populationView(rows.filter((r) => r.observation_type !== "buyer-effort")).buyer_effort_report_count, 0);
});

test("business-case views preserve selected product observations and unknown returns", () => {
  const { db, evidence } = recordedReportingFixture();
  try {
    const report = calculateBusinessCase(evidence(["CASE-100"]));
    const view = businessCaseReportingViews(report);
    assert.equal(view["kpi-view"]["buyer-effort"].reportedActiveHours, 10);
    assert.equal(view["kpi-view"]["supplier-effort"].reportedActiveHours, 3);
    assert.equal(view["kpi-view"].comparison.attribution, "unknown");
    assert.equal(view["kpi-view"]["financial-view"].roi, "unknown");
    assert.equal(view["audit-export"]["source-records"].buyer_effort_source, undefined,
      "multiple buyer records cannot be represented as one source");
    assert.equal(view["audit-export"]["source-records"].supplier_effort_source, "supplier-measured");
    assert.doesNotMatch(JSON.stringify(view), /CASE-200|private bid/);
  } finally { db.close(); }
});

test("outcome views expose recorded observations without asserting unknown completeness or incidents", () => {
  const { db, evidence } = recordedReportingFixture();
  try {
    const report = calculateOutcomes(evidence(["CASE-100", "CASE-200"]));
    const view = outcomeReportingViews(report);
    const competition = view["kpi-view"]["outcomes-by-workflow-and-buyer"]["open-procedure"]["unknown-buyer-context"].competition;
    assert.equal(competition.observedAcceptedBidders, 1);
    assert.equal(competition.exactlyOne, "unknown");
    const guardrails = outcomeReportingViews(report);
    assert.equal(guardrails["kpi-view"]["compliance-assessment-by-rule"]["restricted-access-disclosure"], "unknown");
    assert.equal(guardrails["audit-export"]["incident-statuses"].confirmed, "unknown");
    assert.equal(guardrails["audit-export"]["source-provenance"].units.length, 2);
  } finally { db.close(); }
});

test("register reports and their contract projections change when the recorded source records change", () => {
  const db = new DatabaseSync(":memory:");
  try {
    initializeWorkspace(db, "empty");
    const at = "2026-02-01T00:00:00Z";
    const rec = (kind, id, caseId, attributes = {}, recordedAt = at) => ({ id, kind, caseId, source: "test register", version: "1",
      occurredAt: recordedAt, recordedAt, actorRole: "observer", evidenceRef: null, attributes });
    const register = (datasetId, kind, records, settings = {}) => {
      db.prepare("INSERT INTO reporting_datasets VALUES (?, 'synthetic', 'test', ?)").run(datasetId, at);
      assert.equal(recordSourceRegister(db, { datasetId, kind, scope: "test", description: "test", settings, records }, at), true);
    };
    const callOff = (sme) => [rec("case", "C1", "CALL-1", { population: "outcome", workflow: "competitive-call-off", buyer: "b",
      competitive: true, challengeable: true }), rec("bid", "B1", "CALL-1", { bidder: "x" }),
      ...(sme === "unknown" ? [] : [rec("sme-observation", "S1", "CALL-1", { bid: "B1", sme })])];
    register("calls-unknown", "outcomes", callOff("unknown"));
    register("calls-known", "outcomes", callOff("no"));
    const status = (id) => projectContractView("OUTCOME-001", "kpi-view", sourceRegisterReport(db, id, at, false))["call-off-unknown-sme-status"];
    assert.equal(status("calls-unknown"), "unknown");
    assert.equal(status("calls-known"), undefined);

    const settings = { workflow: "w", buyerContext: "b", valueBand: "v", period: "p", reform: "post-reform" };
    const effort = (kind, id, caseId, hours, link, recordedAt) => rec(kind, id, caseId, { hours, includes: [], ...link }, recordedAt);
    const comparator = { workflow: "w", buyerContext: "b", valueBand: "v", period: "p", reform: "post-reform", agentUse: "none", agentCaseId: "A" };
    register("value", "business-case", [rec("case", "A", "A"), effort("buyer-effort", "E1", "A", 10, { case: "A" }),
      effort("comparator-effort", "E2", "N", 14, comparator, "2026-02-10T00:00:00Z")], settings);
    const comparison = (asOf) => projectContractView("VALUE-001", "kpi-view", sourceRegisterReport(db, "value", asOf, false)).comparison;
    assert.deepEqual([comparison("2026-02-10T00:00:00Z").attribution, comparison("2026-02-10T00:00:00Z").difference_hours], ["not established", 4]);
    assert.equal(comparison(at).attribution, "unknown", "a comparator recorded after as_of is not used");
    assert.equal(sourceRegisterReport(db, "value", at, false).provenance, undefined, "the ordinary report omits provenance");
  } finally { db.close(); }
});
test("contract-view projections surface a malformed report instead of treating it as missing evidence", async () => {
  const { ProjectionInputInvalid } = await import("../../src/campaign/reporting-projections.ts");
  const invalid = (fn, path) => assert.throws(fn, (error) => error instanceof ProjectionInputInvalid && error.path === path);
  invalid(() => projectContractView("OUTCOME-002", "kpi-view", null), "");
  invalid(() => projectContractView("OUTCOME-002", "kpi-view", { outcomes: {}, population: {}, effort: { buyer: {}, supplier: {} },
    guardrails: { checks: { R1: "pass" }, audit: {}, incidents: {} } }), "guardrails.checks.R1");
  invalid(() => projectContractView("VALUE-001", "audit-export", { buyerEffort: {}, supplierEffort: {}, comparison: {}, finance: {},
    priceAnalysis: {}, planning: null, provenance: { records: "none", missing: {} } }), "provenance.records");
  invalid(() => projectContractView("KPI-001", "kpi-view", { "workflow-rollups": { open: { full_flow_hours: {} } } }),
    "workflow-rollups.open.buyer_effort_hours_per_procedure");
});
