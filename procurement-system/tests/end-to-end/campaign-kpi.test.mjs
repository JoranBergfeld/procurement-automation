import { test } from "node:test";
import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { syntheticCampaign } from "./fixtures/campaign-export.mjs";
import { campaignKpis, loadCampaign } from "../../src/reporting/campaign.ts";
import { compareWithRecompute, recomputeCampaignKpis } from "../../src/reporting/campaign-recompute.ts";

test("campaign KPIs come from the exported workspace images, separately for scripted and model-driven runs", () => {
  const { manifestPath } = syntheticCampaign();
  const report = campaignKpis(loadCampaign(manifestPath));
  assert.equal(report.asOf, "2026-12-04T00:00:00Z");
  assert.deepEqual(Object.keys(report.datasets).sort(), ["model-driven", "scripted"]);

  const open = report.datasets.scripted.workflows["open-procedure"];
  // Buyer: 3 h estimate corrected to 1 h, plus 0.5 h measured, declared complete.
  assert.deepEqual([open.units, open.buyer.observed, open.buyer.totalHours, open.buyer.measuredHours, open.buyer.estimatedHours, open.buyer.withEstimates],
    [1, 1, 1.5, 0.5, 1, 1]);
  // Two suppliers attempted a submission; one was accepted and declared 2 h, the other never reported.
  assert.deepEqual([open.supplier.started, open.supplier.submitted, open.supplier.unsubmitted, open.supplier.observed,
    open.supplier.missing, open.supplier.totalHours, open.supplier.coverage], [2, 1, 1, 1, 1, 2, 0.5]);
  assert.deepEqual([open.fullFlow.durations, open.publicationToSignature.durations], [[26], [24]]);

  const direct = report.datasets.scripted.workflows["below-threshold"];
  assert.deepEqual([direct.buyer.totalHours, direct.fullFlow.durations, direct.publicationToSignature.durations,
    direct.publicationToSignature.notApplicable], [0.5, [12], [], 1]);

  const model = report.datasets["model-driven"].workflows["open-procedure"];
  assert.deepEqual([model.units, model.buyer.observed, model.buyer.missing, model.buyer.totalHours, model.buyer.coverage,
    model.supplier.started, model.fullFlow.durations, model.fullFlow.missingSignature, model.publicationToSignature.missingSignature],
  [1, 0, 1, null, 0, 0, [], 1, 1]);

  const unit = report.datasets.scripted.units.find((u) => u.id === "ws-a-scripted");
  assert.equal(unit.initiation.source, "workspace cases.created_at (case creation)");
  assert.equal(unit.signature.source, "workspace award_signatures.signed_at (simulated officer signature)");
  assert.equal(unit.buyer.reports.find((r) => r.hours === 3).active, false);
});

test("a declared image digest that does not match, or a unit missing from its image, is reported and never measured", () => {
  const { manifestPath, manifest } = syntheticCampaign();
  manifest.units[0].imageSha256 = "f".repeat(64);
  manifest.units[2].fixtures.needCase = "NOT-IN-IMAGE-SYNTHETIC";
  writeFileSync(manifestPath, JSON.stringify(manifest));
  const report = campaignKpis(loadCampaign(manifestPath));
  assert.deepEqual(report.excludedUnits.map((u) => [u.id, u.reason]), [
    ["ws-a-scripted", "image digest does not match the manifest"],
    ["ws-c-scripted", "case NOT-IN-IMAGE-SYNTHETIC not found in the image"],
  ]);
  assert.equal(report.datasets.scripted, undefined);
  assert.equal(report.datasets["model-driven"].units.length, 1);
});

test("the campaign's declared run status and endings are listed beside what the image shows, and an incomplete run is flagged", () => {
  const { manifestPath, manifest } = syntheticCampaign();
  Object.assign(manifest.units[0], { scenario: "tender-a", journeyStatus: "completed", plannedEnding: "signed-award", observedEnding: "award-signed" });
  Object.assign(manifest.units[1], { scenario: "tender-a", journeyStatus: "incomplete", plannedEnding: "signed-award", observedEnding: "no-award-decided" });
  writeFileSync(manifestPath, JSON.stringify(manifest));
  const report = campaignKpis(loadCampaign(manifestPath));
  assert.deepEqual(report.runs.slice(0, 2).map((r) => [r.id, r.scenario, r.journeyStatus, r.plannedEnding, r.observedEnding, r.signedAwardInImage]), [
    ["ws-a-scripted", "tender-a", "completed", "signed-award", "award-signed", true],
    ["ws-a-model", "tender-a", "incomplete", "signed-award", "no-award-decided", false],
  ]);
  assert.deepEqual([report.runs[2].journeyStatus, report.runs[2].plannedEnding, report.runs[2].observedEnding], [null, null, null]);
  assert.equal(report.limitations.filter((l) => l.includes("ws-a-model") && l.includes("incomplete")).length, 1);
  assert.equal(report.limitations.some((l) => l.includes("ws-a-scripted")), false);
});

test("a separate SQL recompute over the images agrees with the calculator and catches a changed figure", () => {
  const { manifestPath } = syntheticCampaign();
  const campaign = loadCampaign(manifestPath);
  const report = campaignKpis(campaign);
  const recompute = recomputeCampaignKpis(manifestPath, report.asOf);
  assert.deepEqual(recompute.scripted["open-procedure"], { units: 1,
    buyer: { eligible: 1, observed: 1, totalHours: 1.5 },
    supplier: { started: 2, submitted: 1, observed: 1, totalHours: 2 },
    fullFlowHours: [26], publicationToSignatureHours: [24], publicationNotApplicable: 0 });
  assert.deepEqual(recompute["model-driven"]["open-procedure"], { units: 1,
    buyer: { eligible: 1, observed: 0, totalHours: null },
    supplier: { started: 0, submitted: 0, observed: 0, totalHours: null },
    fullFlowHours: [], publicationToSignatureHours: [], publicationNotApplicable: 0 });
  const comparison = compareWithRecompute(report.datasets, recompute);
  assert.deepEqual(comparison.differences, []);
  assert.equal(comparison.agrees, true);
  report.datasets.scripted.workflows["open-procedure"].buyer.totalHours = 9;
  assert.deepEqual(compareWithRecompute(report.datasets, recompute).differences,
    [{ path: "scripted/open-procedure/buyer.totalHours", calculator: 9, recompute: 1.5 }]);
});
