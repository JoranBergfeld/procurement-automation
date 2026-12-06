import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { syntheticCampaign, workspaceImage } from "./fixtures/campaign-export.mjs";
import { campaignBusinessCase, campaignOutcomes, loadCampaign } from "../../src/reporting/campaign.ts";

test("campaign effort reports observed focused time beside self-reports with separate coverage", () => {
  const { directory, manifest } = syntheticCampaign();
  const scriptedUnit = manifest.units.find((unit) => unit.mode === "scripted");
  assert.ok(scriptedUnit);
  const image = new DatabaseSync(join(directory, scriptedUnit.image));
  image.prepare(`INSERT INTO observed_effort VALUES (?, ?, ?, ?, ?, ?, ?, ?)`).run(
    "event-buyer-1", "TENDER-A-SYNTHETIC", "buyer", "officer-case-001", "case-review", null, 60, "2026-12-01T09:45:00Z");
  image.prepare(`INSERT INTO observed_effort VALUES (?, ?, ?, ?, ?, ?, ?, ?)`).run(
    "event-buyer-2", "TENDER-A-SYNTHETIC", "buyer", "officer-case-001", "case-review", null, 30, "2026-12-01T09:46:00Z");
  image.prepare(`INSERT INTO observed_effort VALUES (?, ?, ?, ?, ?, ?, ?, ?)`).run(
    "event-supplier-1", "SYN-LIMIT-001", "org-amber-pine", "supplier-amber-pine", "response-preparation", "v1", 45,
    "2026-12-01T12:15:00Z");
  image.close();
  scriptedUnit.imageSha256 = createHash("sha256").update(readFileSync(join(directory, scriptedUnit.image))).digest("hex");
  writeFileSync(join(directory, "campaign-manifest.json"), JSON.stringify(manifest));

  const campaign = loadCampaign(join(directory, "campaign-manifest.json"));
  const report = campaignOutcomes(campaign);
  assert.deepEqual(report.effort.scripted.observed.buyer,
    { applicable: 2, observed: 1, missing: 1, coverage: "1/2", activeSeconds: 90, activeHours: 0.025,
      byActivity: [{ activity: "case-review", activeSeconds: 90, cases: 1, users: 1 }] });
  assert.deepEqual(report.effort.scripted.observed.supplier, {
    started: 3, observed: 1, missing: 2, coverage: "1/3", activeSeconds: 45, activeHours: 0.0125,
    responseGranularity: "supplier response in the existing campaign population; time is grouped from offer versions",
    byActivity: [{ activity: "response-preparation", activeSeconds: 45, cases: 1, users: 1 }],
    byResponse: [{ case: "TENDER-A-SYNTHETIC", organisation: "org-amber-pine", responseReference: "v1",
      activity: "response-preparation", activeSeconds: 45, users: 1 }],
  });
  const businessCase = campaignBusinessCase(campaign, null);
  const open = businessCase.classes.find((item) => item.mode === "scripted" && item.workflow === "open-procedure");
  assert.deepEqual(open.observedEffort, {
    buyer: { applicable: 1, observed: 1, coveragePercent: 100, activeSeconds: 90, activeHours: 0.025 },
    supplier: { applicableStartedResponses: 2, observed: 1, coveragePercent: 50, activeSeconds: 45, activeHours: 0.0125 },
  });
  assert.equal(open.buyerEffort.reportedActiveHours, 1.5);
  assert.equal(open.supplierEffort.reportedActiveHours, 2);

  const earlier = campaignOutcomes(campaign, "2026-12-01T10:00:00Z");
  assert.equal(earlier.population.byMode.scripted, 1);
  assert.deepEqual([earlier.effort.scripted.observed.buyer.applicable, earlier.effort.scripted.observed.buyer.observed,
    earlier.effort.scripted.observed.buyer.activeSeconds, earlier.effort.scripted.observed.supplier.started], [1, 1, 90, 0]);
  const earlierOpen = campaignBusinessCase(campaign, null, "2026-12-01T10:00:00Z").classes
    .find((item) => item.mode === "scripted" && item.workflow === "open-procedure");
  assert.equal(earlierOpen.observedEffort.supplier.applicableStartedResponses, 0);
});

test("campaign disputes use the case register and suppress rates when coverage is incomplete", () => {
  const { directory, manifestPath, manifest } = syntheticCampaign();
  const image = workspaceImage(directory, "disputes.sqlite", (w) => {
    w.needCase("TENDER-A-SYNTHETIC", "2026-12-01T08:00:00.000Z");
    w.caseContext("TENDER-A-SYNTHETIC", "2026-12-01T08:00:00.000Z",
      { procedure: "open-procedure", buyerType: "local-authority", competitive: true });
    w.sql(`INSERT INTO review_application_events
      (id, case_reference, review_reference, filed_on, applicant_role, decision, status, outcome, evidence_request_ids_json, actor, recorded_at, action)
      VALUES ('R1', 'TENDER-A-SYNTHETIC', 'VAKO-1', '2026-12-01', 'supplier', 'award', 'resolved', 'upheld', '[]', 'officer-case-001', '2026-12-02T00:00:00.000Z', 'created')`);
    w.sql(`INSERT INTO review_application_coverage_events (case_reference, challengeable, complete, actor, recorded_at)
      VALUES ('TENDER-A-SYNTHETIC', 'yes', 'yes', 'officer-case-001', '2026-12-03T00:00:00.000Z')`);
  });
  Object.assign(manifest.units[0], image);
  writeFileSync(manifestPath, JSON.stringify(manifest));
  const report = campaignOutcomes(loadCampaign(manifestPath));
  const dispute = report.outcomes.scripted["open-procedure"]["local-authority"].disputes;
  assert.deepEqual([dispute.applications, dispute.per100, dispute.upheldFraction, dispute.coverage], [1, 100, "1/1", "1/1"]);
  const model = report.outcomes["model-driven"]["open-procedure"]["local-authority"].disputes;
  assert.deepEqual([model.applications, model.per100, model.unknownApplicability], ["unknown", null, 1]);
  const earlier = campaignOutcomes(loadCampaign(manifestPath), "2026-12-02T12:00:00.000Z")
    .outcomes.scripted["open-procedure"]["local-authority"].disputes;
  assert.deepEqual([earlier.applications, earlier.per100], ["unknown", null]);
  // Two workspaces may use the same case reference; each is a distinct campaign unit.
  manifest.units[1].mode = "scripted";
  writeFileSync(manifestPath, JSON.stringify(manifest));
  const mixed = campaignOutcomes(loadCampaign(manifestPath)).outcomes.scripted["open-procedure"]["local-authority"].disputes;
  assert.deepEqual([mixed.population, mixed.observedApplications, mixed.applications, mixed.unknownApplicability, mixed.per100],
    [2, 1, "unknown", 1, null]);
});

test("campaign outcomes keep applicable denominators and unknowns apart by mode, workflow and buyer", () => {
  const report = campaignOutcomes(loadCampaign(syntheticCampaign().manifestPath));
  assert.deepEqual(report.population.byMode, { scripted: 2, "model-driven": 1 });

  const open = report.outcomes.scripted["open-procedure"]["local-authority"];
  assert.deepEqual(open.competition, { applicable: 1, unknownApplicability: 0, directAwardsExcluded: 0,
    bidderCountsByUnit: { "ws-a-scripted": 1 }, submittedBidders: 1, exactlyOne: 1, zeroBids: 0, exactlyOneFraction: "1/1",
    startedNotSubmitted: 1,
    sme: { yes: 1, no: 0, unknown: 0, knownBidUnits: 1, unknownUnits: 0, participationFraction: "1/1", knownBidderShare: "1/1",
      statusSource: "product response reconfirmation; not a register determination" } });
  assert.deepEqual([open.disputes.register, open.disputes.applications, open.disputes.per100], ["present", "unknown", null]);
  // Four runs: one approved and applied, one rejected, one awaiting a decision, one failed.
  const { byAgent, note, ...agent } = open.agent;
  assert.deepEqual(agent, { runs: 4, pendingDecision: 1, approved: 1, rejected: 1, applied: 1, held: 0, failed: 1, blocked: 0,
    finalized: 2, rejectedFraction: "1/2", materiallyChangedAfterApproval: "not-observable", agentComputeSeconds: 4.8 });
  assert.deepEqual(Object.keys(byAgent), ["audit-transparency", "evaluation", "requirement-structuring"]);

  const direct = report.outcomes.scripted["below-threshold"]["regional-authority"].competition;
  assert.deepEqual([direct.applicable, direct.directAwardsExcluded, direct.exactlyOneFraction], [0, 1, "not-applicable"]);
  const model = report.outcomes["model-driven"]["open-procedure"]["local-authority"].competition;
  assert.deepEqual([model.applicable, model.zeroBids, model.exactlyOneFraction, model.sme.participationFraction], [1, 1, "0/1", "0/1"]);

  assert.deepEqual(report.effort.scripted, {
    buyer: { applicable: 2, reported: 2, missing: 0, coverage: "2/2", missingValue: "not-reported-not-zero" },
    supplier: { started: 3, submitted: 2, notSubmitted: 1, reported: 1, missing: 2, coverage: "1/3", missingValue: "not-reported-not-zero" },
    observed: {
      buyer: { applicable: 2, observed: 0, missing: 2, coverage: "0/2", activeSeconds: null, activeHours: null, byActivity: [] },
      supplier: { started: 3, observed: 0, missing: 3, coverage: "0/3", activeSeconds: null, activeHours: null,
        responseGranularity: "supplier response in the existing campaign population; time is grouped from offer versions",
        byActivity: [], byResponse: [] },
    },
  });
  assert.deepEqual(report.effort["model-driven"].buyer.coverage, "0/1");
  assert.deepEqual(report.effort["model-driven"].supplier.coverage, "not-applicable");
});

test("guardrail results, audit evidence and incidents are counted without asserting compliance", () => {
  const report = campaignOutcomes(loadCampaign(syntheticCampaign().manifestPath));
  const summary = (c) => [c.applicable, c.resultsReturned, c.passes, c.breaches, c.missingEvidence, c.notPerformed, c.coverage, c.complianceAssessment];
  const scripted = report.guardrails.scripted.checks, model = report.guardrails["model-driven"].checks;
  assert.deepEqual(summary(scripted["agent-proposal-applied-only-after-human-approval"]), [1, 1, 1, 0, 0, 0, "1/1", "unknown"]);
  // The direct purchase was decided without the officer inspecting the comparison.
  assert.deepEqual(summary(scripted["award-inspected-decided-and-signed-by-human-officer"]), [2, 2, 1, 1, 0, 0, "2/2", "unknown"]);
  assert.deepEqual(summary(scripted["clarifications-sent-to-all-registered-suppliers"]), [1, 1, 1, 0, 0, 0, "1/1", "unknown"]);
  assert.deepEqual(summary(scripted["accepted-submissions-within-deadline"]), [2, 2, 2, 0, 0, 0, "2/2", "unknown"]);
  assert.deepEqual(summary(scripted["restricted-access-disclosure"]), [2, 0, 0, 0, 0, 2, "0/2", "unknown"]);
  // The model-driven run applied a proposal with no approval record and sent a clarification to one of two suppliers.
  assert.deepEqual(summary(model["agent-proposal-applied-only-after-human-approval"]), [1, 1, 0, 1, 0, 0, "1/1", "unknown"]);
  assert.deepEqual(summary(model["clarifications-sent-to-all-registered-suppliers"]), [1, 1, 0, 1, 0, 0, "1/1", "unknown"]);
  assert.deepEqual(summary(model["award-inspected-decided-and-signed-by-human-officer"]), [0, 0, 0, 0, 0, 0, "not-applicable", "unknown"]);

  const { integrityCheck, ...audit } = report.guardrails.scripted.audit;
  assert.deepEqual(audit, { applicableConcludedUnits: 2, complete: 1, missing: 0, notPerformed: 0, failed: 1 });
  assert.equal(report.guardrails["model-driven"].audit.applicableConcludedUnits, 0);
  assert.deepEqual(report.guardrails.scripted.escalations, { total: 1, mandatoryGuardrail: 1, byStatus: { Open: 1 } });
  assert.deepEqual([report.guardrails.scripted.incidents.recorded, report.guardrails.scripted.incidents.confirmed], [0, "unknown"]);
  assert.equal(report.guardrails.scripted.byContext["below-threshold"]["regional-authority"].audit.failed, 1);

  const { provenance, ...ordinary } = report;
  assert.doesNotMatch(JSON.stringify(report), /SYNTH-CONFIDENTIAL|41000/);
  assert.doesNotMatch(JSON.stringify(ordinary), /\bcompliant\b|non-sme/);
  assert.deepEqual(provenance.units.map((u) => [u.id, u.image.sha256 === u.image.declaredSha256]),
    [["ws-a-scripted", true], ["ws-a-model", true], ["ws-c-scripted", true]]);
});

test("the measured business case separates observations, labelled estimates, assumptions and gaps, and leaves returns unknown", () => {
  const campaign = loadCampaign(syntheticCampaign().manifestPath);
  const costs = { source: "Azure Cost Management", retrievedAt: "2026-12-05T00:00:00Z", currency: "EUR",
    period: { from: "2026-12-01", to: "2026-12-05" }, resourceGroups: [{ name: "rg-a", cost: 100 }, { name: "rg-b", cost: 23.45 }], total: 123.45 };
  const report = campaignBusinessCase(campaign, costs);
  const open = report.classes.find((c) => c.mode === "scripted" && c.workflow === "open-procedure");
  assert.equal(open.buyerContext, "local-authority");
  assert.deepEqual(open.buyerEffort, { reportedActiveHours: 1.5, measuredHours: 0.5, labelledEstimateHours: 1, reported: 1, missing: 0,
    coveragePercent: 100, applicable: 1, classification: "observation: self-declared synthetic effort" });
  assert.deepEqual(open.supplierEffort, { reportedActiveHours: 2, measuredHours: 0, labelledEstimateHours: 2, reported: 1, missing: 1,
    coveragePercent: 50, applicableStartedResponses: 2, submitted: 1, unsubmitted: 1, inGovernmentReturn: false,
    classification: "observation: self-declared synthetic effort" });
  assert.deepEqual([open.speed.fullFlowHours.hours, open.speed.publicationToSignatureHours.hours], [[26], [24]]);
  assert.deepEqual([open.comparison.comparator, open.comparison.differenceHours, open.comparison.attribution], ["unknown", "unknown", "unknown"]);
  assert.deepEqual(open.illustrative.freedHoursPerUnit.map((h) => Math.round(h * 1000) / 1000), [0.3, 0.525, 0.75]);
  assert.equal(open.illustrative.automaticallyCountedAsCash, false);

  const model = report.classes.find((c) => c.mode === "model-driven");
  assert.deepEqual([model.buyerEffort.reportedActiveHours, model.buyerEffort.coveragePercent, model.supplierEffort.coveragePercent,
    model.illustrative.freedHoursPerUnit, model.speed.fullFlowHours.excluded], ["unknown", 0, "unknown", "unknown", { "missing-signature": 1 }]);
  const direct = report.classes.find((c) => c.workflow === "below-threshold");
  assert.deepEqual(direct.speed.publicationToSignatureHours, { observed: 0, hours: [], excluded: { "not-applicable": 1 } });

  assert.equal(report.finance.controlledPhaseAzureCost.total, 123.45);
  assert.equal(report.finance.controlledPhaseAzureCost.classification, "observation");
  assert.deepEqual([report.finance.incrementalProgrammeCost, report.finance.evidencedGovernmentCashSavings, report.finance.agentAttribution,
    report.finance.roi, report.finance.payback, report.finance.npv, report.finance.freedHoursAutomaticallyCash],
  ["unknown", "unknown", "unknown", "unknown", "unknown", "unknown", false]);
  assert.deepEqual([report.planning.effortPercentages, report.planning.adoptionYears, report.planning.classification, report.planning.forecastOrExpectedReturn],
    [[20, 35, 50], [3, 5, 7], "unweighted illustrative assumptions", false]);
  assert.deepEqual([report.nationalExtrapolation.performed, report.nationalExtrapolation.measuredProcurementClasses], [false, []]);
  assert.deepEqual(report.stopSignals.guardrailBreachesObserved, 3);
  assert.match(report.conclusion, /^Further controlled work\./);
  assert.doesNotMatch(JSON.stringify(report), /41000|SYNTH-CONFIDENTIAL|positive return established/);

  const withoutCosts = campaignBusinessCase(campaign, null);
  assert.equal(withoutCosts.finance.controlledPhaseAzureCost, "unknown");
  assert.ok(withoutCosts.register.gaps.includes("Controlled-phase Azure cost actuals"));
});

test("manifest flags alone cannot establish a no-agent comparison", () => {
  const { directory, manifestPath, manifest } = syntheticCampaign();
  const reference = "TENDER-D-SYNTHETIC", at = "2026-12-03T08:00:00.000Z";
  const image = workspaceImage(directory, "direct-agent.sqlite", (w) => {
    w.needCase(reference, at);
    w.caseContext(reference, at, { procedure: "below-threshold", buyerType: "regional-authority", competitive: false });
    w.effort(reference, "buyer", 1.5, "stubbed-estimate", at);
    w.effortComplete(reference, "buyer", at);
  });
  manifest.units.push({ ...manifest.units[2], ...image, workspace: "ws-c-agent", case: reference,
    fixtures: { needCase: reference, limitsTender: null, reviewTender: null } });
  manifest.units[2].agentAssisted = false;
  writeFileSync(manifestPath, JSON.stringify(manifest));
  const direct = campaignBusinessCase(loadCampaign(manifestPath), null).classes.find((c) => c.workflow === "below-threshold");
  // Neither image records assignment, so the declared flags cannot establish a comparator.
  assert.deepEqual([direct.comparison.agentRunMeanHours, direct.comparison.noAgentRunMeanHours, direct.comparison.differenceHours,
    direct.comparison.classification, direct.comparison.attribution], ["unknown", "unknown", "unknown", "descriptive capacity, not cash", "unknown"]);
  assert.equal(direct.comparison.comparator, "unknown");
});

test("a run with no offer stage has unobserved bids, which is unknown competition and never zero bids", () => {
  const { manifestPath, manifest } = syntheticCampaign();
  manifest.units[1].fixtures.limitsTender = null;
  writeFileSync(manifestPath, JSON.stringify(manifest));
  const report = campaignOutcomes(loadCampaign(manifestPath));
  const competition = report.outcomes["model-driven"]["open-procedure"]["local-authority"].competition;
  assert.deepEqual([competition.applicable, competition.unknownApplicability, competition.zeroBids, competition.exactlyOneFraction,
    competition.sme.participationFraction], [0, 1, 0, "unknown", "unknown"]);
  assert.ok(report.limitations.some((line) => /no offer stage/.test(line)));
});

test("a run the campaign declares incomplete has unknown competition, never zero bids", () => {
  const { manifestPath, manifest } = syntheticCampaign();
  manifest.units[1].journeyStatus = "incomplete";
  writeFileSync(manifestPath, JSON.stringify(manifest));
  const competition = campaignOutcomes(loadCampaign(manifestPath)).outcomes["model-driven"]["open-procedure"]["local-authority"].competition;
  assert.deepEqual([competition.applicable, competition.unknownApplicability, competition.zeroBids, competition.exactlyOneFraction],
    [0, 1, 0, "unknown"]);
});
