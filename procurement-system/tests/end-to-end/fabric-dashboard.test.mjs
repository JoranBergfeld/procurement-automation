import { test } from "node:test";
import { parquetMetadata, parquetReadObjects, parquetSchema } from "hyparquet";
import assert from "node:assert/strict";
import { syntheticKpiEvidence, fabricKpiReconciliationScopes } from "../../src/campaign/fixtures/reporting.ts";
import { readFileSync } from "node:fs";
import { buildFabricKpiDataset, fabricSchemas, publishFabricKpis, readFabricTables, reconcileFabricKpis } from "../../src/reporting/fabric-kpis.ts";
import { publishReconciliation, reportDefinition, semanticModelDefinition } from "../../src/reporting/fabric-dashboard.ts";

const asOf = "2026-03-01T00:00:00Z";
const contract = (id) => JSON.parse(readFileSync(new URL(`../../../oracle/contracts/${id}.json`, import.meta.url), "utf8"));
const lakehouse = { sqlEndpoint: "synthetic.datawarehouse.fabric.microsoft.com", database: "procurement_kpis" };
const deltaTypes = { string: "varchar", double: "float", bool: "bit" };
const observed = (override = {}) => Object.fromEntries(Object.entries(fabricSchemas).map(([t, cols]) =>
  [t, Object.fromEntries(Object.entries(cols).map(([c, k]) => [c, override[`${t}.${c}`] ?? deltaTypes[k]]))]));

function fakeFabric() {
  const files = new Map(), tables = new Map();
  return {
    async uploadFile(path, bytes) { files.set(path, bytes); },
    async loadTable(table, path) { const b = files.get(path); tables.set(table, await parquetReadObjects({ file: b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) })); },
    async readTable(table, dataset) { return (tables.get(table) ?? []).filter((r) => r.dataset === dataset); },
  };
}

test("the dashboard semantic model refuses KPI measures over columns Fabric inferred as text", () => {
  assert.throws(() => semanticModelDefinition(lakehouse, observed({ "workflow_rollups.coverage": "varchar" })),
    /workflow_rollups\.coverage.*varchar/);
});

test("every dashboard visual binds to a column or measure that exists in the semantic model", () => {
  const model = semanticModelDefinition(lakehouse, observed());
  const tmdl = model.parts.map((p) => p.payload).join("\n");
  const fields = reportDefinition({ id: "00000000-0000-0000-0000-000000000000", name: "Procurement KPIs", workspace: "synthetic" }).fields;
  assert.ok(fields.length >= 8);
  for (const { table, field } of fields) {
    assert.match(tmdl, new RegExp(`table ${table}\\b[\\s\\S]*?(column|measure) '?${field}'?\\b`), `${table}.${field}`);
  }
  assert.match(tmdl, /mode: directLake/);
  assert.ok(fields.some((f) => f.table === "kpi_reconciliation" && f.field === "passed"));
});

test("reconciliation outcomes are published to Fabric so the dashboard shows the proof beside the figures", async () => {
  const fabric = fakeFabric();
  const dataset = buildFabricKpiDataset("KPI-001", syntheticKpiEvidence("KPI-001"), asOf);
  await publishFabricKpis(fabric, [dataset]);
  const result = reconcileFabricKpis(contract("kpi-001"), await readFabricTables(fabric, "KPI-001"), dataset.manifest,
    fabricKpiReconciliationScopes);
  await publishReconciliation(fabric, [result]);
  const rows = await fabric.readTable("kpi_reconciliation", "KPI-001");
  assert.equal(rows.length, result.checks.length);
  assert.ok(rows.every((r) => r.passed === true && r.contract === "KPI-001" && r.source_digest === dataset.manifest.source_digest));
  assert.ok(rows.some((r) => r.check_id === "fabric-source-digest"));
});
