import { test } from "node:test";
import { parquetMetadata, parquetReadObjects, parquetSchema } from "hyparquet";
import assert from "node:assert/strict";
import { syntheticKpiEvidence, fabricKpiReconciliationScopes } from "../../src/campaign/fixtures/reporting.ts";
import { readFileSync } from "node:fs";
import { buildFabricKpiDataset, publishFabricKpis, readFabricTables, reconcileFabricKpis } from "../../src/reporting/fabric-kpis.ts";

const asOf = "2026-03-01T00:00:00Z";

test("source observations are exported append-only with provenance and offsets intact", () => {
  const dataset = buildFabricKpiDataset("KPI-001", syntheticKpiEvidence("KPI-001"), asOf);
  const rows = dataset.tables.source_observations;
  const ofType = (type) => rows.filter((r) => r.observation_type === type);
  assert.equal(ofType("buyer-effort").length, 8);
  assert.equal(ofType("supplier-effort").length, 4);
  assert.equal(ofType("response-started").length, 4);
  assert.equal(ofType("initiation").length, 4);
  const openA = rows.find((r) => r.case_id === "KPI001-OPEN-A" && r.observation_type === "initiation");
  assert.equal(openA.instant, "2026-01-05T09:00:00+02:00");
  assert.equal(openA.source, "synthetic initiation");
  assert.equal(openA.dataset, "KPI-001");
  assert.equal(new Set(rows.map((r) => r.observation_id)).size, rows.length);
  assert.match(dataset.manifest.source_digest, /^[0-9a-f]{64}$/);
  assert.equal(dataset.manifest.calculation_version, "recorded-kpi-v1");
  assert.equal(dataset.manifest.source_observation_count, rows.length);
});

const contract = (id) => JSON.parse(readFileSync(new URL(`../../../oracle/contracts/${id}.json`, import.meta.url), "utf8"));

for (const [scenario, file] of [["KPI-001", "kpi-001"], ["KPI-002", "kpi-002"]]) {
  test(`${scenario} Fabric reconciliation uses explicitly configured case scopes`, () => {
    const dataset = buildFabricKpiDataset(scenario, syntheticKpiEvidence(scenario), asOf);
    const result = reconcileFabricKpis(contract(file), dataset.tables, dataset.manifest, fabricKpiReconciliationScopes);
    const failed = result.checks.filter((c) => !c.passed).map((c) => c.id);
    assert.deepEqual(failed, scenario === "KPI-002" ? ["kpi-002-workflow-rollups-and-coverage"] : []);
    if (scenario === "KPI-002") {
      const actual = result.checks.find((check) => check.id === failed[0]).actual;
      assert.equal(actual["below-threshold"].supplier_effort_hours_per_started_response.status, "unknown");
    }
    assert.equal(result.checks.length, contract(file).checks.length + 2);
    assert.equal(result.passed, scenario === "KPI-001");
  });
}

test("reconciliation fails closed when a forbidden check has no configured or available case", () => {
  const dataset = buildFabricKpiDataset("KPI-001", syntheticKpiEvidence("KPI-001"), asOf);
  const spec = contract("kpi-001");
  const id = "kpi-001-separate-timing-metrics";
  const withoutScope = reconcileFabricKpis(spec, dataset.tables, dataset.manifest);
  assert.equal(withoutScope.checks.find((check) => check.id === id).passed, false);
  const absent = reconcileFabricKpis(spec, dataset.tables, dataset.manifest,
    { [id]: { caseId: "NOT-IN-DATASET", projection: "timing" } });
  assert.equal(absent.checks.find((check) => check.id === id).passed, false);
});

function fakeFabric() {
  const files = new Map(), tables = new Map();
  return {
    tables, files,
    async uploadFile(path, bytes) { files.set(path, bytes); },
    async loadTable(table, path) { const b = files.get(path); tables.set(table, await parquetReadObjects({ file: b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) })); },
    async readTable(table, dataset) { return tables.get(table).filter((r) => r.dataset === dataset); },
  };
}

test("KPIs published to Fabric and read back reconcile against the contract and the source", async () => {
  const fabric = fakeFabric();
  const datasets = ["KPI-001", "KPI-002"].map((s) => buildFabricKpiDataset(s, syntheticKpiEvidence(s), asOf));
  await publishFabricKpis(fabric, datasets);
  for (const [dataset, file] of [[datasets[0], "kpi-001"], [datasets[1], "kpi-002"]]) {
    const result = reconcileFabricKpis(contract(file), await readFabricTables(fabric, dataset.manifest.dataset), dataset.manifest,
      fabricKpiReconciliationScopes);
    assert.deepEqual(result.checks.filter((c) => !c.passed).map((c) => c.id),
      file === "kpi-002" ? ["kpi-002-workflow-rollups-and-coverage"] : []);
  }
  const unit = fabric.tables.get("unit_metrics").find((r) => r.case_id === "KPI002-OPEN-B" && r.metric === "buyer-effort");
  assert.equal(unit.hours, null);
  assert.equal(unit.status, "missing");
});

test("exported files declare the schema so Fabric cannot reinterpret instants, hours or flags", async () => {
  const fabric = fakeFabric();
  await publishFabricKpis(fabric, [buildFabricKpiDataset("KPI-001", syntheticKpiEvidence("KPI-001"), asOf)]);
  const b = fabric.files.get("Files/kpi-export/source_observations.parquet");
  const columns = Object.fromEntries(parquetSchema(parquetMetadata(b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength)))
    .children.map((c) => [c.element.name, c.element]));
  assert.equal(columns.instant.type, "BYTE_ARRAY");
  assert.equal(columns.instant.converted_type, "UTF8");
  assert.equal(columns.recorded_at.converted_type, "UTF8");
  assert.equal(columns.hours.type, "DOUBLE");
  assert.equal(columns.flag.type, "BOOLEAN");
});

test("Fabric columns inferred as text are read back with the declared types", async () => {
  const fabric = fakeFabric();
  const dataset = buildFabricKpiDataset("KPI-002", syntheticKpiEvidence("KPI-002"), asOf);
  await publishFabricKpis(fabric, [dataset]);
  const asText = { ...fabric, async readTable(table, name) {
    return (await fabric.readTable(table, name)).map((r) => Object.fromEntries(Object.entries(r)
      .map(([k, v]) => [k, v === null ? null : typeof v === "boolean" ? (v ? "True" : "False") : String(v)])));
  } };
  const result = reconcileFabricKpis(contract("kpi-002"), await readFabricTables(asText, "KPI-002"), dataset.manifest,
    fabricKpiReconciliationScopes);
  assert.deepEqual(result.checks.filter((c) => !c.passed).map((c) => c.id), ["kpi-002-workflow-rollups-and-coverage"]);
});

test("reconciliation fails when Fabric figures drift from the contract or the source events", async () => {
  const fabric = fakeFabric();
  const [kpi1, kpi2] = ["KPI-001", "KPI-002"].map((s) => buildFabricKpiDataset(s, syntheticKpiEvidence(s), asOf));
  await publishFabricKpis(fabric, [kpi1, kpi2]);
  const failed = async (dataset, file) => reconcileFabricKpis(contract(file),
    await readFabricTables(fabric, dataset.manifest.dataset), dataset.manifest, fabricKpiReconciliationScopes)
    .checks.filter((c) => !c.passed).map((c) => c.id);

  fabric.tables.get("workflow_rollups").find((r) => r.dataset === "KPI-001" && r.workflow === "open-procedure"
    && r.metric === "buyer-effort").total_hours = 5;
  assert.deepEqual(await failed(kpi1, "kpi-001"), ["kpi-001-workflow-rollups", "fabric-recompute"]);

  const missing = fabric.tables.get("unit_metrics").find((r) => r.case_id === "KPI002-OPEN-B" && r.metric === "buyer-effort");
  missing.hours = 0;
  assert.deepEqual(await failed(kpi2, "kpi-002"), ["kpi-002-workflow-rollups-and-coverage", "kpi-002-source-observation-states",
    "kpi-002-missing-buyer-effort-not-zero", "fabric-recompute"]);
  missing.hours = null;

  fabric.tables.get("source_observations").find((r) => r.case_id === "KPI002-OPEN-A" && r.observation_type === "buyer-effort").hours = 9;
  assert.deepEqual(await failed(kpi2, "kpi-002"), ["kpi-002-workflow-rollups-and-coverage", "fabric-source-digest", "fabric-recompute"]);
});
