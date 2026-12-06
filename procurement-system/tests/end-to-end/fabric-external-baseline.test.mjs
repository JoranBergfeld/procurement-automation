import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { parquetReadObjects } from "hyparquet";
import { syntheticCampaign } from "./fixtures/campaign-export.mjs";
import { loadCampaign } from "../../src/reporting/campaign.ts";
import { campaignSystemCases, parseComparisonContexts } from "../../src/reporting/baseline-campaign.ts";
import { assessBaselineReportEvidence, baselineFabricTables, comparisonRoundtripCheck, publishBaselineTables,
  reconcileBaselineTable } from "../../src/reporting/fabric-baseline.ts";
import { baselineVisualTitles, reportDefinition, visualChecks, checkVisual } from "../../src/reporting/fabric-dashboard.ts";

const asOf = "2026-12-04T00:00:00Z";
const dimensions = { procedureType: "open", valueBand: "EUR:50000-100000", contractNature: "services",
  buyerType: "regional-authority", period: "2026-Q4" };
const snapshot = {
  asOf, source: { id: "synthetic-public-source", url: "https://example.test/data", licence: "test licence", version: "test version",
    publicationDateBasis: "test publication basis" },
  records: [{ id: "synthetic-public-record", reference: "https://example.test/record", publicationDate: "2026-11-20",
    dimensions, agentUse: "unknown", metrics: {
      bids: { value: 2, eligibility: "eligible", definition: "published-tenders-received" },
      "sme-bids": { value: 1, eligibility: "eligible", definition: "published-sme-tenders" },
    } }],
};

function fakeFabric() {
  const files = new Map(), tables = new Map();
  return {
    tables,
    async uploadFile(path, bytes) { files.set(path, bytes); },
    async loadTable(table, path) {
      const bytes = files.get(path);
      tables.set(table, await parquetReadObjects({ file: bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) }));
    },
    async readTable(table, dataset) { return tables.get(table).filter((row) => row.dataset === dataset); },
  };
}

test("campaign dimensions are explicit declarations and system KPI values retain their own coverage", () => {
  const { manifestPath } = syntheticCampaign();
  const campaign = loadCampaign(manifestPath);
  const contexts = parseComparisonContexts({ "ws-a-scripted": { procedureType: "open", estimatedValueEurExVat: 80000,
    contractNature: "services", buyerType: "regional-authority" } });
  const units = campaignSystemCases(campaign, contexts);
  const scripted = units.find((unit) => unit.id === "ws-a-scripted");
  assert.deepEqual(scripted.dimensions, dimensions);
  assert.match(scripted.contextSource, /not product state/);
  assert.equal(scripted.metrics.bids.value, 1);
  assert.equal(scripted.metrics["sme-bids"].value, 1);
  assert.equal(scripted.metrics["sme-participation"].value, 1);
  assert.equal(scripted.metrics["buyer-effort-hours"].value, 1.5);
  assert.deepEqual([scripted.metrics["supplier-effort-hours"].eligible, scripted.metrics["supplier-effort-hours"].observed], [2, 1]);
  assert.equal(units.find((unit) => unit.id === "ws-a-model").dimensions.buyerType, null);
  assert.throws(() => campaignSystemCases(campaign, parseComparisonContexts({ typo: {} })), /unknown campaign unit/);
});

test("system duration coverage includes applicable cases with missing signatures or publications", () => {
  const campaign = loadCampaign(syntheticCampaign().manifestPath);
  const unit = campaign.units.find((item) => item.id === "ws-a-scripted");
  const signatureCompleteAt = unit.kpi.signatureCompleteAt;
  unit.kpi.signatureCompleteAt = null;
  const duration = () => campaignSystemCases(campaign).find((item) => item.id === unit.id).metrics["publication-to-signature-hours"];
  assert.deepEqual([duration().eligible, duration().observed, duration().value], [1, 0, null]);
  unit.kpi.signatureCompleteAt = signatureCompleteAt;
  unit.kpi.publications = [];
  assert.deepEqual([duration().eligible, duration().observed, duration().value], [1, 0, null]);
  unit.kpi.publicationApplicable = null;
  assert.equal(duration(), undefined);
  unit.kpi.publicationApplicable = false;
  assert.deepEqual([duration().eligible, duration().observed, duration().value], [0, 0, null]);
});

test("baseline observations, coverage and comparisons round-trip with provenance and no-agent uncertainty", async () => {
  const campaign = loadCampaign(syntheticCampaign().manifestPath);
  const contexts = parseComparisonContexts({ "ws-a-scripted": { procedureType: "open", estimatedValueEurExVat: 80000,
    contractNature: "services", buyerType: "regional-authority" } });
  const expected = baselineFabricTables(snapshot, campaignSystemCases(campaign, contexts), asOf);
  const fabric = fakeFabric();
  await publishBaselineTables(fabric, expected);
  for (const [table, rows] of Object.entries(expected)) {
    assert.equal(reconcileBaselineTable(table, rows, fabric.tables.get(table)).passed, true, table);
  }
  const bid = fabric.tables.get("external_baseline_comparisons").find((row) => row.case_id === "ws-a-scripted" && row.metric === "bids");
  assert.deepEqual([bid.system_value, bid.baseline_value, bid.candidate_value, bid.candidate_coverage, bid.verified_comparators],
    [1, null, 2, 1, 0]);
  assert.match(bid.match_status, /no cohort review method agreed/);
  assert.match(bid.candidate_definition_status, /different/);
  assert.equal(fabric.tables.get("external_baseline_observations")[0].verified_comparator, false);
  const effort = fabric.tables.get("external_baseline_coverage").find((row) => row.metric === "buyer-effort-hours");
  assert.equal(effort.value, null);
  assert.equal(effort.unknown_applicability, 1);
  assert.equal(effort.source_licence, "test licence");
  assert.equal(effort.source_version, "test version");
  assert.equal(effort.publication_date_basis, "test publication basis");

  const check = visualChecks(Object.fromEntries(fabric.tables)).find((item) => item.visual === baselineVisualTitles.comparison);
  assert.deepEqual(check.fields.slice(check.fields.indexOf("system_value"), check.fields.indexOf("system_value") + 3),
    ["system_value", "baseline_value", "candidate_value"]);
  const served = fabric.tables.get("external_baseline_comparisons").map((row) =>
    Object.fromEntries(check.fields.map((field) => [`external_baseline_comparisons[${field}]`, row[field]])));
  assert.equal(checkVisual(check, served).passed, true);
  served[0]["external_baseline_comparisons[system_value]"] = 999;
  assert.equal(checkVisual(check, served).passed, false);
  const fields = reportDefinition({ id: "synthetic", name: "Synthetic", workspace: "synthetic" }).fields;
  assert.ok(fields.some((field) => field.table === "external_baseline_comparisons" && field.field === "baseline_coverage"));

  fabric.tables.get("external_baseline_observations")[0].value = 99;
  assert.equal(reconcileBaselineTable("external_baseline_observations", expected.external_baseline_observations,
    fabric.tables.get("external_baseline_observations")).passed, false);
});

test("unconfigured sources and absent system data are visible without manufacturing observations", async () => {
  const tables = baselineFabricTables(null, [], asOf);
  const fabric = fakeFabric();
  await publishBaselineTables(fabric, tables);
  assert.equal(fabric.tables.get("external_baseline_observations").length, 0);
  assert.ok(fabric.tables.get("external_baseline_coverage").every((row) => row.records === null && row.value === null));
  assert.ok(fabric.tables.get("external_baseline_comparisons").every((row) =>
    row.match_status === "no system data supplied" && row.matched_records === null && row.baseline_eligible === null));
});

test("the Fabric command blocks external publication before any Azure operation", () => {
  const script = fileURLToPath(new URL("../../scripts/fabric-kpis.mjs", import.meta.url));
  const result = spawnSync(process.execPath, [script, "apply", "--baseline=synthetic-test.json"], {
    encoding: "utf8", env: { ...process.env, FABRIC_CAMPAIGN_MANIFEST: "", FABRIC_COMPARISON_CONTEXTS: "" },
  });
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /blocked by the synthetic-only data gate/);
});

const method = { id: "cohort-review", version: "1", agreedAt: "2026-11-15T00:00:00Z",
  decisionRecord: "docs/decisions/public-data-no-agent-baseline.md", criteria: ["no-agent-status", "original-start", "comparable-measures"] };
const reviewedRecord = (changes = {}) => ({ ...snapshot.records[0], id: "reviewed-record", agentUse: "none",
  agentUseEvidence: "buyer statement", initiationDate: "2026-11-05", cohortReview: { reviewedAt: "2026-12-01T00:00:00Z",
    methodId: "cohort-review", methodVersion: "1", reference: "review-001",
    confirmed: ["no-agent-status", "original-start", "comparable-measures"], comparableMetrics: ["bids"] }, ...changes });
const campaignCases = () => campaignSystemCases(loadCampaign(syntheticCampaign().manifestPath),
  parseComparisonContexts({ "ws-a-scripted": { procedureType: "open", estimatedValueEurExVat: 80000,
    contractNature: "services", buyerType: "regional-authority" } }));

// Publishes the tables, reads the comparison rows back and records them as `fabric-kpis.mjs apply` does.
async function evidenceFor(records, systems, methods = [method]) {
  const tables = baselineFabricTables({ ...snapshot, records }, systems, asOf, methods);
  const fabric = fakeFabric();
  await publishBaselineTables(fabric, tables);
  const rows = fabric.tables.get("external_baseline_comparisons");
  const roundtrip = reconcileBaselineTable("external_baseline_comparisons", tables.external_baseline_comparisons, rows);
  return { synthetic: false, passed: true, workspace: { id: "ws" }, report: { id: "report" },
    external_baseline: { records: records.length, comparison_rows: rows },
    reconciliation: [{ dataset: "EXTERNAL-BASELINE", calculation_version: "external-baseline-v2", passed: roundtrip.passed,
      checks: [{ id: comparisonRoundtripCheck, kind: "required", ...roundtrip }] }],
    dashboard: { stored_report_matches_definition: true, rendered: { status: "exported" },
      visuals: Object.values(baselineVisualTitles).map((visual) => ({ visual, passed: true })) } };
}
const failed = (evidence) => assessBaselineReportEvidence(evidence).checks.filter((check) => !check.passed).map((check) => check.id);

test("report evidence passes only when reconciled rows put a system KPI beside an admitted baseline value", async () => {
  const passing = await evidenceFor([snapshot.records[0], reviewedRecord()], campaignCases());
  const ok = assessBaselineReportEvidence(passing);
  assert.equal(ok.evidencePassed, true, JSON.stringify(ok.checks.filter((check) => !check.passed)));
  const bids = ok.comparison.metrics.find((item) => item.metric === "bids");
  assert.equal(bids.compared, 1);
  assert.ok(ok.comparison.metrics.every((item) =>
    item.rows === item.compared + item.baseline_missing + item.system_missing + item.both_missing + item.invalid && item.invalid === 0));
  assert.ok(ok.comparison.metrics.find((item) => item.metric === "sme-bids").baseline_missing > 0);
  assert.ok(ok.ownerGates.some((gate) => /#192/.test(gate)) && ok.ownerGates.some((gate) => /agreed cohort review method/.test(gate)));

  assert.deepEqual(failed({ ...passing, dashboard: { ...passing.dashboard, rendered: { status: "not-available" } } }), ["rendered-report"]);
  assert.deepEqual(failed({ ...passing, reconciliation: [{ ...passing.reconciliation[0], calculation_version: "external-baseline-v1" }] }),
    ["external-reconciliation"]);
  assert.deepEqual(failed({ ...passing, external_baseline: { ...passing.external_baseline,
    comparison_rows: passing.external_baseline.comparison_rows.slice(1) } }), ["comparison-rows-reconciled"]);
  assert.equal(assessBaselineReportEvidence({}).evidencePassed, false);
  for (const ids of [{ workspace: { id: "" } }, { report: { id: "  " } }, { workspace: null }])
    assert.deepEqual(failed({ ...passing, ...ids }), ["live-report"]);
});

test("a finite pair without a valid version or admitted-comparator counts is invalid and fails accounting beside a valid pair", async () => {
  const passing = await evidenceFor([snapshot.records[0], reviewedRecord()], campaignCases());
  const rows = passing.external_baseline.comparison_rows;
  const target = rows.findIndex((row) => row.metric === "sme-bids" && Number.isFinite(row.system_value) && row.baseline_value === null);
  assert.ok(target >= 0);
  const pair = { ...rows[target], baseline_value: 2, baseline_observed: 1, verified_comparators: 1 };
  for (const change of [{ verified_comparators: null }, { verified_comparators: 0 }, { baseline_observed: null },
    { baseline_observed: 0 }, { calculation_version: "external-baseline-v1" }]) {
    const mixed = rows.map((row, index) => index === target ? { ...pair, ...change } : row);
    const evidence = { ...passing, external_baseline: { ...passing.external_baseline, comparison_rows: mixed } };
    const result = assessBaselineReportEvidence(evidence);
    assert.deepEqual(failed(evidence), ["per-kpi-accounting"], JSON.stringify(change));
    assert.equal(result.comparison.metrics.find((item) => item.metric === "bids").compared, 1);
    assert.equal(result.comparison.metrics.find((item) => item.metric === "sme-bids").invalid, 1);
  }
  const unknown = rows.map((row, index) => index === target ? { ...row, metric: "unknown-kpi" } : row);
  assert.deepEqual(failed({ ...passing, external_baseline: { ...passing.external_baseline, comparison_rows: unknown } }),
    ["per-kpi-accounting"]);
});

test("reconciled rows with malformed or duplicate identities, or a placeholder beside real rows, fail accounting beside a valid pair", async () => {
  const passing = await evidenceFor([snapshot.records[0], reviewedRecord()], campaignCases());
  const rows = passing.external_baseline.comparison_rows;
  const withRows = (next) => ({ ...passing, external_baseline: { ...passing.external_baseline, comparison_rows: next },
    reconciliation: [{ ...passing.reconciliation[0], checks: passing.reconciliation[0].checks.map((check) =>
      ({ ...check, actualRows: next.length })) }] });
  const other = rows.findIndex((row) => row.metric === "sme-bids");
  const placeholder = { ...rows[other], dataset: "NO-SYSTEM-DATA", case_id: null, system_value: null };
  for (const [label, next] of [
    ["missing case id appended", [...rows, { ...rows[other], case_id: null }]],
    ["empty case id", rows.map((row, index) => index === other ? { ...row, case_id: " " } : row)],
    ["missing dataset", rows.map((row, index) => index === other ? { ...row, dataset: null } : row)],
    ["placeholder with a case id", [...rows, { ...placeholder, case_id: "case-x" }]],
    ["placeholder beside real rows", [...rows, placeholder]],
    ["duplicate identity", [...rows, rows[other]]],
  ]) {
    const result = assessBaselineReportEvidence(withRows(next));
    assert.deepEqual(result.checks.filter((check) => !check.passed).map((check) => check.id), ["per-kpi-accounting"], label);
    assert.equal(result.comparison.compared, 1, label);
  }

  const empty = assessBaselineReportEvidence(await evidenceFor([reviewedRecord()], []));
  assert.equal(empty.comparison.placeholder_rows, empty.comparison.rows);
  assert.equal(empty.comparison.malformed_identity, 0);
  assert.equal(empty.comparison.mixed_placeholder, false);
});

test("report evidence fails without system data, a matched reviewed comparator, an agreed method or a baseline measurement", async () => {
  assert.deepEqual(failed(await evidenceFor([reviewedRecord()], [])), ["system-cases", "per-kpi-accounting", "matched-comparison"]);
  const unmatched = reviewedRecord({ dimensions: { ...dimensions, buyerType: "central-government" } });
  assert.deepEqual(failed(await evidenceFor([snapshot.records[0], unmatched], campaignCases())), ["matched-comparison"]);
  const unmeasured = reviewedRecord({ metrics: { bids: { value: null, eligibility: "eligible", definition: "published-tenders-received" } } });
  assert.deepEqual(failed(await evidenceFor([unmeasured], campaignCases())), ["matched-comparison"]);
  assert.deepEqual(failed(await evidenceFor([reviewedRecord()], campaignCases(), [])), ["matched-comparison"]);
});
