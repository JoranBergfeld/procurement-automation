// Shows, for each place where a contract view emits a state phrase or flag of its own, that another state yields a
// different value or nothing (oracle/README.md, "Evidence conventions", condition 6).
import { test } from "node:test";
import assert from "node:assert/strict";
import { syntheticKpiEvidence } from "../../src/officer-workspace/kpis.ts";
import { calculateOutcomes, syntheticOutcomes } from "../../src/officer-workspace/outcomes.ts";
import { calculateBusinessCase, syntheticBusinessCase } from "../../src/officer-workspace/business-case.ts";
import { kpiContractViews, outcomeContractViews, valueContractViews } from "../../src/reporting/contract-views.ts";
import { populationView, sourceObservations } from "../../src/reporting/fabric-kpis.ts";

const asOf = "2026-03-01T00:00:00Z";
const rollups = (data) => kpiContractViews("KPI-002", data, asOf)["kpi-view"]["workflow-rollups"];

test("KPI-002 roll-ups say not-applicable only when nothing in the class applies; otherwise they show counts and no status", () => {
  const planted = rollups(syntheticKpiEvidence("KPI-002"));
  assert.equal(planted["below-threshold"].supplier_effort_hours_per_started_response.status, "not-applicable");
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
  const view = (data) => kpiContractViews("KPI-002", data, asOf);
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

test("VALUE-001 planning flag is false only on both product statements, true for a forecast, and otherwise unavailable", () => {
  const report = calculateBusinessCase(syntheticBusinessCase("VALUE-001"));
  const planning = (changes) => valueContractViews("VALUE-001", { ...report, planning: { ...report.planning, ...changes } })["kpi-view"]["planning-assumptions"];
  assert.equal(planning({}).forecast_or_selected_target, false);
  assert.equal(planning({ forecastOrExpectedReturn: true }).forecast_or_selected_target, true);
  assert.equal(planning({ classification: "selected central scenario" }), undefined);
});

test("business-case views repeat what the report says when evidence is present or absent", () => {
  const withEvidence = valueContractViews("VALUE-002", calculateBusinessCase(syntheticBusinessCase("VALUE-001")));
  assert.deepEqual(withEvidence["kpi-view"]["evidence-and-returns"], { comparator: "comparable post-reform without agents", incremental_programme_cost: 250,
    evidenced_government_cash_savings: 100, agent_attribution: "not established", roi: "unknown", payback: "unknown", npv: "unknown" });
  assert.equal(withEvidence["kpi-view"]["capacity-illustration"], undefined, "no illustration recorded means no observation, not a default");
  assert.deepEqual(withEvidence["audit-export"]["source-records"].price_sources, []);
  const without = valueContractViews("VALUE-001", calculateBusinessCase(syntheticBusinessCase("VALUE-002")));
  assert.equal(without["kpi-view"].comparison.attribution, "unknown");
  assert.equal(without["audit-export"]["source-records"].comparator_source, undefined);
});

test("outcome views follow the registers: sourced statuses, split buyer contexts and incomplete checks read differently", () => {
  const view = (id, data) => outcomeContractViews(id, calculateOutcomes(data));
  assert.equal(view("OUTCOME-001", syntheticOutcomes())["kpi-view"]["call-off-unknown-sme-status"], "unknown");
  const sourced = syntheticOutcomes();
  for (const bid of sourced.bids) if (bid.caseId === "CALL-SYN-001") bid.sme = "no";
  const sourcedView = view("OUTCOME-001", sourced)["kpi-view"];
  assert.equal(sourcedView["call-off-unknown-sme-status"], undefined, "no unsourced call-off bidder means nothing to observe");
  assert.equal(sourcedView["competition-sme-by-workflow"]["competitive-call-off"].known_sme_participation_fraction, "0/1");
  const split = syntheticOutcomes();
  split.cases[1].buyer = "buyer-east";
  assert.equal(view("OUTCOME-001", split)["kpi-view"]["competition-sme-by-workflow"], undefined, "two buyer contexts are not merged");

  const summary = view("OUTCOME-002", syntheticOutcomes())["audit-export"]["guardrail-check-summary"];
  assert.equal("compliance_assessment" in summary["equal-treatment"], false);
  assert.deepEqual([summary["restricted-access-disclosure"].coverage_fraction_with_result, summary["restricted-access-disclosure"].compliance_assessment], ["3/5", "unknown"]);
  const partial = syntheticOutcomes();
  partial.checks.find((check) => check.rule === "equal-treatment").result = "not-performed";
  const changed = view("OUTCOME-002", partial)["audit-export"]["guardrail-check-summary"]["equal-treatment"];
  assert.deepEqual([changed.results_returned, changed.not_performed, changed.coverage_fraction_with_result, changed.compliance_assessment], [4, 1, "4/5", "unknown"]);
  const escalated = syntheticOutcomes();
  escalated.incidents[0].status = "confirmed";
  assert.deepEqual(view("OUTCOME-002", escalated)["audit-export"]["incident-statuses"],
    { suspected_incidents: 0, confirmed_incidents: 2, suspected_event_ids: [], confirmed_event_ids: ["INC-SYN-SUS-001", "INC-SYN-CONF-001"] });
});
