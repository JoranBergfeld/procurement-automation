import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { syntheticCampaign, workspaceImage } from "./fixtures/campaign-export.mjs";
import { campaignKpis, loadCampaign } from "../../src/reporting/campaign.ts";
import { compareWithRecompute, recomputeCampaignKpis } from "../../src/reporting/campaign-recompute.ts";

test("campaign reporting does not attribute another tender's signed award to this case", () => {
  const directory = mkdtempSync(join(tmpdir(), "campaign-award-scope-"));
  const reference = "CASE-IN-SCOPE";
  const image = workspaceImage(directory, "workspace.sqlite", (w) => {
    w.needCase(reference, "2026-12-01T08:00:00.000Z");
    w.award("2026-12-02T08:00:00.000Z", "2026-12-02T10:00:00.000Z", { tender: "OTHER-CASE" });
  });
  const manifestPath = join(directory, "manifest.json");
  writeFileSync(manifestPath, JSON.stringify({ campaign: "TEST", synthetic: true, exportedAt: "2026-12-04T00:00:00Z",
    units: [{ case: reference, workspace: "workspace", mode: "scripted", ...image }] }));
  const unit = campaignKpis(loadCampaign(manifestPath)).datasets.scripted.units[0];
  assert.equal(unit.signature, null);
  assert.equal(unit.fullFlow.status, "missing-signature");
  assert.deepEqual(recomputeCampaignKpis(manifestPath, "2026-12-04T00:00:00Z").scripted["unknown-workflow"].fullFlowHours, []);
});

test("the SQL recompute excludes signed intervals that precede initiation or publication", () => {
  const directory = mkdtempSync(join(tmpdir(), "campaign-invalid-interval-"));
  const reference = "CASE-INVALID-INTERVAL";
  const image = workspaceImage(directory, "workspace.sqlite", (w) => {
    w.needCase(reference, "2026-12-02T08:00:00.000Z");
    w.publish(reference, "2026-12-02T10:00:00.000Z");
    w.award("2026-12-01T08:00:00.000Z", "2026-12-01T10:00:00.000Z", { tender: reference });
  });
  const manifestPath = join(directory, "manifest.json");
  writeFileSync(manifestPath, JSON.stringify({ campaign: "TEST", synthetic: true, exportedAt: "2026-12-04T00:00:00Z",
    units: [{ case: reference, workspace: "workspace", mode: "scripted", ...image }] }));
  const report = campaignKpis(loadCampaign(manifestPath));
  const unit = report.datasets.scripted.units[0];
  assert.equal(unit.fullFlow.status, "invalid-order");
  assert.equal(unit.publicationToSignature.status, "invalid-order");
  const recompute = recomputeCampaignKpis(manifestPath, report.asOf);
  assert.deepEqual(recompute.scripted["unknown-workflow"].fullFlowHours, []);
  assert.deepEqual(recompute.scripted["unknown-workflow"].publicationToSignatureHours, []);
  assert.equal(compareWithRecompute(report.datasets, recompute).agrees, true);
});

test("comparison arms use recorded case assignments rather than manifest flags, with separate coverage", () => {
  const directory = mkdtempSync(join(tmpdir(), "comparison-arms-"));
  const units = ["off", "assisted", "unknown"].map((arm) => {
    const reference = `ARM-${arm.toUpperCase()}-SYNTHETIC`;
    const image = workspaceImage(directory, `${arm}.sqlite`, (w) => {
      w.needCase(reference, "2026-12-01T08:00:00.000Z");
      w.caseContext(reference, "2026-12-01T08:00:00.000Z",
        { procedure: "open-procedure", buyerType: "local-authority", competitive: true });
      if (arm !== "unknown") w.sql("INSERT INTO case_agent_assignments VALUES (?, ?, 'manual-non-randomised', 'Synthetic comparison', 'officer-case-001', ?)",
        reference, arm, "2026-12-01T08:00:00.000Z");
      if (arm === "off") {
        w.effort(reference, "buyer", 2, "measured", "2026-12-01T09:00:00.000Z");
        w.effortComplete(reference, "buyer", "2026-12-01T09:00:00.000Z");
      }
    });
    return { case: reference, workspace: arm, mode: "scripted", workflow: "wrong-manifest-workflow", unit: "procedure",
      agentAssisted: arm === "off", fixtures: { needCase: reference, limitsTender: null, reviewTender: null }, ...image };
  });
  const manifestPath = join(directory, "manifest.json");
  writeFileSync(manifestPath, JSON.stringify({ campaign: "TEST", synthetic: true, exportedAt: "2026-12-04T00:00:00Z", units }));
  const report = campaignKpis(loadCampaign(manifestPath));
  assert.equal(report.agentArms.scripted.off.workflows["open-procedure"].units, 1);
  assert.equal(report.agentArms.scripted.off.workflows["open-procedure"].buyer.totalHours, 2);
  assert.equal(report.agentArms.scripted.off.workflows["open-procedure"].buyer.coverage, 1);
  assert.equal(report.agentArms.scripted.assisted.workflows["open-procedure"].units, 1);
  assert.equal(report.agentArms.scripted.assisted.workflows["open-procedure"].buyer.coverage, 0);
  assert.deepEqual(report.agentArmUnclassified.map((unit) => unit.id), ["unknown"]);
  const out = join(directory, "report");
  const script = fileURLToPath(new URL("../../scripts/campaign-report.mjs", import.meta.url));
  const result = spawnSync(process.execPath, [script, `--manifest=${manifestPath}`, `--out=${out}`], { encoding: "utf8", timeout: 60_000 });
  assert.equal(result.status, 0, result.stderr);
  const summary = readFileSync(join(out, "summary.md"), "utf8");
  assert.match(summary, /scripted \| off \| open-procedure \| 1 \| 1\/1 \| 2 \+ 0/);
  assert.match(summary, /unknown \| scripted \| A linked case has no recorded agent assignment/);
});

test("a missing agent activity log leaves an agents-off run unclassified", () => {
  const directory = mkdtempSync(join(tmpdir(), "comparison-missing-log-"));
  const reference = "ARM-LOG-SYNTHETIC";
  const image = workspaceImage(directory, "missing-log.sqlite", (w) => {
    w.needCase(reference, "2026-12-01T08:00:00.000Z");
    w.sql("INSERT INTO case_agent_assignments VALUES (?, 'off', 'manual-non-randomised', 'Synthetic comparison', 'officer-case-001', ?)",
      reference, "2026-12-01T08:00:00.000Z");
    w.sql("DROP TABLE gateway_exchanges");
  });
  const manifestPath = join(directory, "manifest.json");
  writeFileSync(manifestPath, JSON.stringify({ campaign: "TEST", synthetic: true, exportedAt: "2026-12-04T00:00:00Z",
    units: [{ case: reference, workspace: "missing-log", mode: "scripted", fixtures: { needCase: reference, limitsTender: null, reviewTender: null }, ...image }] }));
  const report = campaignKpis(loadCampaign(manifestPath));
  assert.equal(report.agentArms.scripted.off.units.length, 0);
  assert.match(report.agentArmUnclassified[0].reason, /activity.*evidence.*missing/i);
});

test("a run with an unassigned linked fixture or successful agent activity is not a no-agent comparison", () => {
  const directory = mkdtempSync(join(tmpdir(), "comparison-gaps-"));
  const reference = "ARM-GAP-SYNTHETIC";
  const images = ["missing", "agent"].map((kind) => workspaceImage(directory, `${kind}.sqlite`, (w) => {
    w.needCase(reference, "2026-12-01T08:00:00.000Z");
    w.sql("INSERT INTO case_agent_assignments VALUES (?, 'off', 'manual-non-randomised', 'Synthetic comparison', 'officer-case-001', ?)",
      reference, "2026-12-01T08:00:00.000Z");
    if (kind === "agent") w.sql(`INSERT INTO gateway_exchanges (caller, member, method, path, status, authorization, response, occurred_at)
      VALUES ('agent-amber-pine-01', 'org-amber-pine', 'GET', ?, 200, 'allowed', '', ?)`,
      `/gateway/v1/cases/${reference}`, "2026-12-01T09:00:00.000Z");
  }));
  const manifestPath = join(directory, "manifest.json");
  writeFileSync(manifestPath, JSON.stringify({ campaign: "TEST", synthetic: true, exportedAt: "2026-12-04T00:00:00Z",
    units: images.map((image, index) => ({ case: reference, workspace: index ? "agent" : "missing", mode: "scripted",
      fixtures: { needCase: reference, limitsTender: index ? null : "SYN-LIMIT-001", reviewTender: null }, ...image })) }));
  const report = campaignKpis(loadCampaign(manifestPath));
  assert.equal(report.agentArms.scripted.off.units.length, 0);
  assert.match(report.agentArmUnclassified.find((unit) => unit.id === "missing").reason, /no recorded agent assignment/i);
  assert.match(report.agentArmUnclassified.find((unit) => unit.id === "agent").reason, /agent activity/i);
});

test("a tender linked to an agents-off case takes that case's arm, and agent activity on the tender still disqualifies it", () => {
  const directory = mkdtempSync(join(tmpdir(), "comparison-links-"));
  const reference = "ARM-LINK-SYNTHETIC";
  const images = ["clean", "agent"].map((kind) => workspaceImage(directory, `${kind}.sqlite`, (w) => {
    w.needCase(reference, "2026-12-01T08:00:00.000Z");
    w.sql("INSERT INTO case_agent_assignments VALUES (?, 'off', 'manual-non-randomised', 'Synthetic comparison', 'officer-case-001', ?)",
      reference, "2026-12-01T08:00:00.000Z");
    w.sql("INSERT INTO case_workflow_links VALUES ('SYN-LIMIT-001', ?, 'Tender for this need', 'officer-case-001', ?)",
      reference, "2026-12-01T08:05:00.000Z");
    if (kind === "agent") w.sql(`INSERT INTO gateway_exchanges (caller, member, method, path, status, authorization, response, occurred_at)
      VALUES ('agent-amber-pine-01', 'org-amber-pine', 'GET', '/gateway/v1/cases/SYN-LIMIT-001', 200, 'allowed', '', ?)`,
      "2026-12-01T09:00:00.000Z");
  }));
  const manifestPath = join(directory, "manifest.json");
  writeFileSync(manifestPath, JSON.stringify({ campaign: "TEST", synthetic: true, exportedAt: "2026-12-04T00:00:00Z",
    units: images.map((image, index) => ({ case: reference, workspace: index ? "agent" : "clean", mode: "scripted",
      fixtures: { needCase: reference, limitsTender: "SYN-LIMIT-001", reviewTender: "SYN-LIMIT-001" }, ...image })) }));
  const report = campaignKpis(loadCampaign(manifestPath));
  assert.deepEqual(report.agentArms.scripted.off.units.map((unit) => unit.id), ["clean"]);
  assert.match(report.agentArmUnclassified.find((unit) => unit.id === "agent").reason, /agent activity/i);
});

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
