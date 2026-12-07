import { test } from "node:test";
import assert from "node:assert/strict";
import { parquetReadObjects } from "hyparquet";
import { syntheticCampaign } from "./fixtures/campaign-export.mjs";
import { syntheticKpiEvidence } from "../../src/campaign/fixtures/reporting.ts";
import { buildFabricKpiDataset, fabricSchemas, publishFabricKpis, readFabricTables, reconcileFabricKpis } from "../../src/reporting/fabric-kpis.ts";
import { campaignFabricDatasets, reconcileCampaignFabric } from "../../src/reporting/fabric-campaign.ts";
import { checkVisual, publishReconciliation, reportCaution, reportDefinition, semanticModelDefinition, visualChecks } from "../../src/reporting/fabric-dashboard.ts";
import { loadCampaign } from "../../src/reporting/campaign.ts";
import { recomputeCampaignKpis } from "../../src/reporting/campaign-recompute.ts";

function fakeFabric() {
  const files = new Map(), tables = new Map();
  return {
    tables,
    async uploadFile(path, bytes) { files.set(path, bytes); },
    async loadTable(table, path) { const b = files.get(path); tables.set(table, await parquetReadObjects({ file: b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) })); },
    async readTable(table, dataset) { return tables.get(table).filter((r) => r.dataset === dataset); },
  };
}

test("campaign KPIs published to Fabric reconcile against the source digest and a separate SQL recompute", async () => {
  const { manifestPath } = syntheticCampaign();
  const campaign = loadCampaign(manifestPath);
  const datasets = campaignFabricDatasets(campaign);
  assert.deepEqual(datasets.map((d) => d.manifest.dataset), ["CAMPAIGN-TEST-CAMPAIGN-model-driven", "CAMPAIGN-TEST-CAMPAIGN-scripted"]);
  const fabric = fakeFabric();
  await publishFabricKpis(fabric, datasets);
  const recompute = recomputeCampaignKpis(manifestPath, campaign.manifest.exportedAt);
  const reconcile = async (d) => reconcileCampaignFabric(d, await readFabricTables(fabric, d.manifest.dataset), recompute);
  for (const d of datasets) {
    const result = await reconcile(d);
    assert.deepEqual(result.checks.map((c) => [c.id, c.passed]),
      [["fabric-source-digest", true], ["fabric-recompute", true], ["independent-sql-recompute", true]]);
  }
  const estimate = fabric.tables.get("workflow_rollups").find((r) => r.dataset.endsWith("scripted") && r.workflow === "open-procedure" && r.metric === "buyer-effort");
  assert.deepEqual([estimate.total_hours, estimate.measured_hours, estimate.estimated_hours], [1.5, 0.5, 1]);

  estimate.total_hours = 4;
  assert.deepEqual((await reconcile(datasets[1])).checks.filter((c) => !c.passed).map((c) => c.id), ["fabric-recompute", "independent-sql-recompute"]);
});

test("unknown publication applicability is its own exclusion, not a missing date", () => {
  const data = syntheticKpiEvidence("KPI-001");
  data[0].publicationApplicable = null;
  data[1].signatures[0].instant = "2026-01-11T09:00:00+02:00";
  const dataset = buildFabricKpiDataset("X", data, "2026-03-01T00:00:00Z");
  const contract = { id: "X", checks: [{ id: "exclusions", kind: "required", surface: "kpi-view", expected: { "open-procedure": {
    publication_to_signature_hours: { excluded_missing_dates: 1, excluded_unknown_applicability: 1, excluded_no_publication: 0, excluded_no_signature: 0 } } } }] };
  assert.equal(reconcileFabricKpis(contract, dataset.tables, dataset.manifest).checks[0].passed, true);
});

test("every report visual has a query whose served rows are compared with the source tables", async () => {
  const fabric = fakeFabric();
  const datasets = ["KPI-001", "KPI-002"].map((s) => buildFabricKpiDataset(s, syntheticKpiEvidence(s), "2026-03-01T00:00:00Z"));
  await publishFabricKpis(fabric, datasets);
  await publishReconciliation(fabric, [{ contract: "KPI-001", dataset: "KPI-001", as_of: "a", calculation_version: "v", source_digest: "d",
    checks: [{ id: "one", kind: "required", passed: true }, { id: "two", kind: "required", passed: false }] }]);
  const source = Object.fromEntries([...fabric.tables]);
  const checks = visualChecks(source);
  assert.equal(checks.length, 10);
  const hours = source.unit_metrics.filter((r) => r.metric === "buyer-effort" && typeof r.hours === "number").map((r) => r.hours).sort((a, b) => a - b);
  const [lower, mean, upper] = ["lower band", "mean", "upper band"].map((b) => checks.find((c) => c.dax.includes(`Officer hours per tender ${b}`)).expected[0][0]);
  assert.ok(hours.length > 1);
  assert.equal(mean, hours.reduce((a, b) => a + b, 0) / hours.length);
  assert.ok(hours[0] <= lower && lower <= mean && mean <= upper && upper <= hours.at(-1));
  const card = checks.find((c) => c.visual === "Reconciliation checks failed");
  assert.equal(card.dax, 'EVALUATE ROW("Checks failed", [Checks failed])');
  assert.deepEqual(card.expected, [[1]]);
  assert.equal(checkVisual(card, [{ "[Checks failed]": 1 }]).passed, true);
  assert.equal(checkVisual(card, [{ "[Checks failed]": 0 }]).passed, false);

  const table = checks.find((c) => c.visual === "KPI roll-ups by dataset and workflow");
  assert.match(table.dax, /^EVALUATE SUMMARIZECOLUMNS\(workflow_rollups\[dataset\], workflow_rollups\[workflow\]/);
  assert.equal(table.expected.length, 16);
  const served = source.workflow_rollups.map((r) => Object.fromEntries(table.fields.map((f) => [`workflow_rollups[${f}]`, r[f]])));
  assert.equal(checkVisual(table, served.toReversed()).passed, true);
  served[0]["workflow_rollups[eligible]"] = 99;
  const failed = checkVisual(table, served);
  assert.deepEqual([failed.passed, failed.expectedRows, failed.servedRows], [false, 16, 16]);
  assert.equal(checkVisual(table, served.slice(1)).passed, false);
});

test("the report page states its limits on the canvas and shows no total that adds datasets together", () => {
  const { parts } = reportDefinition({ id: "00000000-0000-0000-0000-000000000000", name: "Procurement KPIs", workspace: "synthetic" });
  const visuals = JSON.parse(parts.find((p) => p.path === "report.json").payload).sections[0].visualContainers.map((v) => JSON.parse(v.config).singleVisual);
  const banner = visuals.find((v) => v.visualType === "textbox");
  assert.equal(banner.objects.general[0].properties.paragraphs[0].textRuns[0].value, reportCaution);
  assert.match(reportCaution, /System data is synthetic/);
  assert.match(reportCaution, /Do not add scripted and model-driven datasets together/);
  assert.match(reportCaution, /blank cell means missing or not applicable, never zero/);
  assert.deepEqual(visuals.filter((v) => v.visualType === "card").map((v) => v.projections.Values[0].queryRef),
    ["unit_metrics.Officer hours per tender lower band", "unit_metrics.Officer hours per tender mean",
      "unit_metrics.Officer hours per tender upper band", "kpi_reconciliation.Checks passed", "kpi_reconciliation.Checks failed"]);
  const reconciliation = visuals.find((v) => v.projections?.Values.some((x) => x.queryRef === "kpi_reconciliation.check_id"));
  assert.equal(reconciliation.projections.Values[0].queryRef, "kpi_reconciliation.dataset");
});

test("the model shows counts without decimals and elapsed means with enough decimals for runs that last seconds", () => {
  const types = Object.fromEntries(Object.entries(fabricSchemas).map(([table, columns]) =>
    [table, Object.fromEntries(Object.entries(columns).map(([column, kind]) => [column, { string: "varchar", double: "float", bool: "bit" }[kind]]))]));
  const rollups = semanticModelDefinition({ sqlEndpoint: "synthetic.invalid", database: "procurement_kpis" }, types).parts
    .find((part) => part.path.endsWith("workflow_rollups.tmdl")).payload;
  assert.match(rollups, /column eligible\n\t\tdataType: double\n\t\tformatString: 0\n/);
  assert.match(rollups, /column mean_hours\n\t\tdataType: double\n\t\tformatString: 0\.0000\n/);
  assert.match(rollups, /column total_hours\n\t\tdataType: double\n\t\tsourceColumn/);
});
