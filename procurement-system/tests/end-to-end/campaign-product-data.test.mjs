import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { workspaceImage } from "./fixtures/campaign-export.mjs";
import { campaignBusinessCase, campaignKpis, campaignOutcomes, loadCampaign } from "../../src/reporting/campaign.ts";
import { campaignSystemCases } from "../../src/reporting/baseline-campaign.ts";
import { compareWithRecompute, recomputeCampaignKpis } from "../../src/reporting/campaign-recompute.ts";

test("campaign and baseline reports use case and response records, not contradictory manifest labels", () => {
  const directory = mkdtempSync(join(tmpdir(), "campaign-product-data-"));
  const reference = "PRODUCT-001-SYNTHETIC", tender = "SYN-LIMIT-001";
  const firstAt = "2026-12-01T10:00:00.000Z", secondAt = "2026-12-01T10:05:00.000Z";
  const provenance = Object.fromEntries(["procedureType", "workflow", "buyerContext", "competitive"].map((field) =>
    [field, { source: "product-test", method: "declared", actor: "officer-case-001", recordedAt: "2026-12-01T08:00:00.000Z" }]));
  const image = workspaceImage(directory, "product.sqlite", (w) => {
    w.needCase(reference, "2026-12-01T08:00:00.000Z");
    w.sql(`INSERT INTO case_measurement_context VALUES (?, 'open-procedure', 'open-procedure', 'procedure',
      'SYN-MUNICIPAL-001', 'local-authority', 1, ?, ?)`, reference, JSON.stringify(provenance), "2026-12-01T08:00:00.000Z");
    w.submission(tender, "org-amber-pine", firstAt, "accepted");
    w.submission(tender, "org-silver-birch", secondAt, "accepted");
    w.sql(`INSERT INTO response_sme_confirmations VALUES (?, ?, ?, 'yes', 'supplier-self-declaration',
      'response-reconfirmation', 'supplier-amber-pine', ?)`,
    tender, "org-amber-pine", `${tender}-org-amber-pine-${firstAt}`, "2026-12-01T09:00:00.000Z");
    w.sql(`INSERT INTO supplier_sme_declarations (organisation, status, source, method, actor, recorded_at)
      VALUES ('org-silver-birch', 'no', 'supplier-self-declaration', 'onboarding-self-declaration', 'supplier-silver-birch', ?)`,
    "2026-12-01T09:00:00.000Z");
  });
  const manifest = { campaign: "PRODUCT", synthetic: true, exportedAt: "2026-12-02T00:00:00.000Z",
    units: [{ case: reference, workspace: "product", mode: "scripted", ...image,
      fixtures: { needCase: reference, limitsTender: tender, reviewTender: null },
      workflow: "wrong-manifest-workflow", buyerContext: "wrong-manifest-buyer", competitive: false }],
    suppliers: { "org-amber-pine": { sme: "no" }, "org-silver-birch": { sme: "no" } } };
  const manifestPath = join(directory, "manifest.json");
  writeFileSync(manifestPath, JSON.stringify(manifest));

  const campaign = loadCampaign(manifestPath);
  const report = campaignOutcomes(campaign);
  const competition = report.outcomes.scripted["open-procedure"]["local-authority"].competition;
  assert.deepEqual([competition.applicable, competition.sme.yes, competition.sme.no, competition.sme.unknown], [1, 1, 0, 1]);
  assert.equal(competition.sme.participationFraction, "1/1");
  assert.equal(report.provenance.units[0].smeByBidder["org-amber-pine"].provenance.method, "response-reconfirmation");
  assert.equal(report.provenance.units[0].smeByBidder["org-silver-birch"].status, "unknown");
  const baseline = campaignSystemCases(campaign)[0];
  assert.equal(baseline.metrics["sme-bids"].value, null);
  assert.equal(baseline.metrics["sme-participation"].value, 1);
});

test("SME participation uses the latest accepted response at the report cutoff, not a later response", () => {
  const directory = mkdtempSync(join(tmpdir(), "campaign-sme-cutoff-"));
  const reference = "CUTOFF-001-SYNTHETIC", tender = "SYN-LIMIT-001";
  const timestamps = ["2026-12-01T10:00:00.000Z", "2026-12-01T11:00:00.000Z",
    "2026-12-01T12:00:00.000Z", "2026-12-01T13:00:00.000Z"];
  const provenance = Object.fromEntries(["procedureType", "workflow", "buyerContext", "competitive"].map((field) =>
    [field, { source: "product-test", method: "declared", actor: "officer-case-001", recordedAt: "2026-12-01T08:00:00.000Z" }]));
  const image = workspaceImage(directory, "cutoff.sqlite", (w) => {
    w.needCase(reference, "2026-12-01T08:00:00.000Z");
    w.sql(`INSERT INTO case_measurement_context VALUES (?, 'open-procedure', 'open-procedure', 'procedure',
      'SYN-MUNICIPAL-001', 'local-authority', 1, ?, ?)`, reference, JSON.stringify(provenance), "2026-12-01T08:00:00.000Z");
    for (const at of timestamps.slice(0, 3)) w.submission(tender, "org-amber-pine", at, "accepted");
    w.submission(tender, "org-silver-birch", timestamps[3], "accepted");
    for (const [index, status] of ["yes", "no", "unknown"].entries()) w.sql(`INSERT INTO response_sme_confirmations VALUES
      (?, 'org-amber-pine', ?, ?, 'supplier-self-declaration', 'response-reconfirmation', 'supplier-amber-pine', ?)`,
    tender, `${tender}-org-amber-pine-${timestamps[index]}`, status, timestamps[index]);
    w.sql("INSERT INTO offer_confirmations VALUES (?, '{}', ?)",
      `${tender}-org-amber-pine-${timestamps[1]}`, "2026-12-01T11:45:00.000Z");
  });
  const manifestPath = join(directory, "manifest.json");
  writeFileSync(manifestPath, JSON.stringify({ campaign: "CUTOFF", synthetic: true, exportedAt: "2026-12-01T12:30:00.000Z",
    units: [{ case: reference, workspace: "cutoff", mode: "scripted", ...image,
      fixtures: { needCase: reference, limitsTender: tender, reviewTender: null } }] }));
  const campaign = loadCampaign(manifestPath);
  const outcome = (at) => campaignOutcomes(campaign, at).outcomes.scripted["open-procedure"]["local-authority"].competition;
  assert.deepEqual(campaignBusinessCase(campaign, null, "2026-12-01T07:00:00.000Z").classes, []);
  assert.equal(campaignBusinessCase(campaign, null, "2026-12-01T09:30:00.000Z").classes[0].units, 1);
  assert.deepEqual([outcome("2026-12-01T09:30:00.000Z").submittedBidders, outcome("2026-12-01T09:30:00.000Z").zeroBids], [0, 1]);
  assert.deepEqual([outcome("2026-12-01T10:30:00.000Z").sme.yes, outcome("2026-12-01T10:30:00.000Z").sme.no,
    outcome("2026-12-01T10:30:00.000Z").sme.unknown], [1, 0, 0]);
  assert.deepEqual([outcome("2026-12-01T11:30:00.000Z").sme.yes, outcome("2026-12-01T11:30:00.000Z").sme.no,
    outcome("2026-12-01T11:30:00.000Z").sme.unknown], [1, 0, 0]);
  assert.deepEqual([outcome("2026-12-01T11:50:00.000Z").sme.yes, outcome("2026-12-01T11:50:00.000Z").sme.no,
    outcome("2026-12-01T11:50:00.000Z").sme.unknown], [0, 1, 0]);
  assert.deepEqual([outcome("2026-12-01T12:30:00.000Z").sme.yes, outcome("2026-12-01T12:30:00.000Z").sme.no,
    outcome("2026-12-01T12:30:00.000Z").sme.unknown, outcome("2026-12-01T12:30:00.000Z").sme.participationFraction],
  [0, 0, 1, "unknown"]);
  assert.equal(campaignOutcomes(campaign, "2026-12-01T12:30:00.000Z")
    .provenance.units[0].smeByBidder["org-amber-pine"].provenance.method, "response-reconfirmation");
  const audit = campaignOutcomes(campaign, "2026-12-01T11:50:00.000Z").provenance.units[0];
  assert.deepEqual(audit.bidders, ["org-amber-pine"]);
  assert.equal(audit.smeByBidder["org-amber-pine"].actionId, `${tender}-org-amber-pine-${timestamps[1]}`);
  assert.equal(campaignSystemCases(campaign)[0].metrics["sme-participation"].value, null);
  for (const asOf of ["2026-12-01T10:30:00.000Z", "2026-12-01T11:30:00.000Z", "2026-12-01T11:50:00.000Z"])
    assert.equal(compareWithRecompute(campaignKpis(campaign, asOf).datasets, recomputeCampaignKpis(manifestPath, asOf)).agrees, true);
});

test("legacy exports without product fields remain unknown despite manifest labels", () => {
  const directory = mkdtempSync(join(tmpdir(), "campaign-legacy-product-"));
  const reference = "LEGACY-001-SYNTHETIC", tender = "SYN-LIMIT-001";
  const image = workspaceImage(directory, "legacy.sqlite", (w) => {
    w.needCase(reference, "2026-12-01T08:00:00.000Z");
    w.submission(tender, "org-amber-pine", "2026-12-01T10:00:00.000Z", "accepted");
    w.sql("DROP TABLE case_measurement_context");
    w.sql("DROP TABLE response_sme_confirmations");
  });
  const manifestPath = join(directory, "manifest.json");
  writeFileSync(manifestPath, JSON.stringify({ campaign: "LEGACY", synthetic: true, exportedAt: "2026-12-02T00:00:00.000Z",
    suppliers: { "org-amber-pine": { sme: "no" } },
    units: [{ case: reference, workspace: "legacy", mode: "scripted", ...image,
      workflow: "open-procedure", buyerContext: "municipality", competitive: true,
      fixtures: { needCase: reference, limitsTender: tender, reviewTender: null } }] }));
  const campaign = loadCampaign(manifestPath), report = campaignOutcomes(campaign);
  const unit = report.provenance.units[0];
  assert.deepEqual([unit.workflow, unit.buyerContext, unit.competitive, unit.smeByBidder["org-amber-pine"].status],
    ["unknown-workflow", "unknown-buyer-context", null, "unknown"]);
  assert.equal(report.outcomes.scripted["unknown-workflow"]["unknown-buyer-context"].competition.sme.participationFraction, "unknown");
  assert.equal(campaignSystemCases(campaign)[0].metrics["sme-participation"], undefined);
});
