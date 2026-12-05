import { fabricSchemas, toParquet, type FabricPort, type Row } from "./fabric-kpis.ts";

export type Lakehouse = { sqlEndpoint: string; database: string };
export type ObservedTypes = Record<string, Record<string, string>>;
export type DefinitionPart = { path: string; payload: string };
type Reconciliation = { contract: string; dataset: string; as_of: string; calculation_version: string; source_digest: string;
  checks: { id: string; kind: string; passed: boolean }[] };

export async function publishReconciliation(port: FabricPort, results: Reconciliation[]) {
  let seq = 0;
  const rows: Row[] = results.flatMap((r) => r.checks.map((c) => ({ seq: seq++, dataset: r.dataset, as_of: r.as_of,
    calculation_version: r.calculation_version, contract: r.contract, check_id: c.id, kind: c.kind, passed: c.passed,
    source_digest: r.source_digest })));
  const path = "Files/kpi-export/kpi_reconciliation.parquet";
  await port.uploadFile(path, toParquet("kpi_reconciliation", rows));
  await port.loadTable("kpi_reconciliation", path);
}

const measures: Record<string, { name: string; dax: string }[]> = {
  workflow_rollups: [
    { name: "Eligible units", dax: "SUM(workflow_rollups[eligible])" },
    { name: "Observed units", dax: "SUM(workflow_rollups[observed])" },
    { name: "Missing units", dax: "SUM(workflow_rollups[missing])" },
  ],
  kpi_manifest: [
    { name: "Source observations", dax: "SUM(kpi_manifest[source_observation_count])" },
  ],
  kpi_reconciliation: [
    { name: "Checks passed", dax: "COUNTROWS(FILTER(kpi_reconciliation, kpi_reconciliation[passed] = TRUE()))" },
    { name: "Checks failed", dax: "COUNTROWS(FILTER(kpi_reconciliation, kpi_reconciliation[passed] = FALSE()))" },
  ],
};

function tmdlType(sqlType: string) {
  const t = sqlType.toLowerCase();
  if (/char|text/.test(t)) return "string";
  if (/^(tinyint|smallint|int|bigint)$/.test(t)) return "int64";
  if (/^(float|real|decimal|numeric|money)/.test(t)) return "double";
  if (t === "bit") return "boolean";
  if (/date|time/.test(t)) return "dateTime";
  throw new Error(`Unsupported Fabric column type ${sqlType}`);
}

const quote = (name: string) => (/^[A-Za-z_][A-Za-z0-9_]*$/.test(name) ? name : `'${name}'`);

// Direct Lake over the lakehouse tables, typed from what the SQL analytics endpoint reports.
export function semanticModelDefinition(lakehouse: Lakehouse, observed: ObservedTypes): { parts: DefinitionPart[] } {
  const tables = Object.keys(fabricSchemas).filter((t) => t !== "source_observations" && t !== "unit_metrics");
  const parts: DefinitionPart[] = [
    { path: "definition.pbism", payload: JSON.stringify({ version: "4.0", settings: {} }) },
    { path: "definition/database.tmdl", payload: "database\n\tcompatibilityLevel: 1604\n" },
    { path: "definition/model.tmdl", payload: [
      "model Model", "\tculture: en-US", "\tdefaultPowerBIDataSourceVersion: powerBI_V3", "",
      "expression DatabaseQuery =", "\t\tlet",
      `\t\t\tdatabase = Sql.Database(${JSON.stringify(lakehouse.sqlEndpoint)}, ${JSON.stringify(lakehouse.database)})`,
      "\t\tin", "\t\t\tdatabase", "", ...tables.map((t) => `ref table ${t}`), "" ].join("\n") },
  ];
  for (const table of tables) {
    const types = observed[table];
    if (!types) throw new Error(`Fabric table ${table} was not found on the SQL analytics endpoint`);
    for (const [column, declared] of Object.entries(fabricSchemas[table])) {
      if (!types[column]) throw new Error(`Fabric table ${table} is missing column ${column}`);
      const type = tmdlType(types[column]);
      const ok = declared === "bool" ? type === "boolean" : declared === "double" ? type === "int64" || type === "double" : true;
      if (!ok) throw new Error(`Fabric holds ${table}.${column} as ${types[column]}; the dashboard needs a ${declared} column`);
    }
    const lines = [`table ${table}`, ""];
    for (const m of measures[table] ?? []) lines.push(`\tmeasure ${quote(m.name)} = ${m.dax}`, "");
    for (const column of Object.keys(fabricSchemas[table])) {
      if (!types[column]) throw new Error(`Fabric table ${table} is missing column ${column}`);
      lines.push(`\tcolumn ${column}`, `\t\tdataType: ${tmdlType(types[column])}`, `\t\tsourceColumn: ${column}`, "\t\tsummarizeBy: none", "");
    }
    lines.push(`\tpartition ${table} = entity`, "\t\tmode: directLake", "\t\tsource", `\t\t\tentityName: ${table}`,
      "\t\t\tschemaName: dbo", "\t\t\texpressionSource: DatabaseQuery", "");
    parts.push({ path: `definition/tables/${table}.tmdl`, payload: lines.join("\n") });
  }
  return { parts };
}

type Field = { table: string; field: string; measure?: boolean };
const visuals: { type: string; title: string; x: number; y: number; w: number; h: number; fields: Field[] }[] = [
  { type: "card", title: "Eligible units", x: 0, y: 0, w: 200, h: 120, fields: [{ table: "workflow_rollups", field: "Eligible units", measure: true }] },
  { type: "card", title: "Observed units", x: 210, y: 0, w: 200, h: 120, fields: [{ table: "workflow_rollups", field: "Observed units", measure: true }] },
  { type: "card", title: "Missing units", x: 420, y: 0, w: 200, h: 120, fields: [{ table: "workflow_rollups", field: "Missing units", measure: true }] },
  { type: "card", title: "Source observations", x: 630, y: 0, w: 200, h: 120, fields: [{ table: "kpi_manifest", field: "Source observations", measure: true }] },
  { type: "card", title: "Reconciliation checks passed", x: 840, y: 0, w: 200, h: 120, fields: [{ table: "kpi_reconciliation", field: "Checks passed", measure: true }] },
  { type: "card", title: "Reconciliation checks failed", x: 1050, y: 0, w: 200, h: 120, fields: [{ table: "kpi_reconciliation", field: "Checks failed", measure: true }] },
  { type: "tableEx", title: "KPI roll-ups by workflow", x: 0, y: 130, w: 1250, h: 260, fields: ["dataset", "workflow", "unit_type", "metric",
    "eligible", "observed", "missing", "coverage", "mean_hours", "median_hours", "unknown_applicability", "invalid_order"]
    .map((field) => ({ table: "workflow_rollups", field })) },
  { type: "tableEx", title: "Provenance", x: 0, y: 400, w: 620, h: 310, fields: ["dataset", "as_of", "calculation_version", "scope",
    "source_digest", "source_observation_count"].map((field) => ({ table: "kpi_manifest", field })) },
  { type: "tableEx", title: "Reconciliation against the approved contracts", x: 630, y: 400, w: 620, h: 310,
    fields: ["contract", "check_id", "kind", "passed"].map((field) => ({ table: "kpi_reconciliation", field })) },
];

// PBIR-Legacy report bound by connection to the semantic model.
export function reportDefinition(model: { id: string; name: string; workspace: string }): { parts: DefinitionPart[]; fields: Field[] } {
  const containers = visuals.map((v, i) => {
    const aliases = [...new Set(v.fields.map((f) => f.table))];
    const select = v.fields.map((f) => ({
      [f.measure ? "Measure" : "Column"]: { Expression: { SourceRef: { Source: `t${aliases.indexOf(f.table)}` } }, Property: f.field },
      Name: `${f.table}.${f.field}`,
    }));
    const config = { name: `visual${i}`, layouts: [{ id: 0, position: { x: v.x, y: v.y, z: i, width: v.w, height: v.h } }],
      singleVisual: { visualType: v.type, projections: { Values: v.fields.map((f) => ({ queryRef: `${f.table}.${f.field}` })) },
        prototypeQuery: { Version: 2, From: aliases.map((t, n) => ({ Name: `t${n}`, Entity: t, Type: 0 })), Select: select },
        vcObjects: { title: [{ properties: { show: { expr: { Literal: { Value: "true" } } },
          text: { expr: { Literal: { Value: `'${v.title}'` } } } } }] } } };
    return { x: v.x, y: v.y, z: i, width: v.w, height: v.h, config: JSON.stringify(config) };
  });
  const report = { config: JSON.stringify({ version: "5.43", themeCollection: {} }), layoutOptimization: 0,
    sections: [{ name: "kpis", displayName: "Procurement KPIs (synthetic)", displayOption: 1, width: 1280, height: 720,
      visualContainers: containers }] };
  return {
    fields: visuals.flatMap((v) => v.fields),
    parts: [
      { path: "definition.pbir", payload: JSON.stringify({ version: "1.0", datasetReference: { byPath: null, byConnection: {
        connectionString: `Data Source=powerbi://api.powerbi.com/v1.0/myorg/${model.workspace};Initial Catalog=${model.name};` +
          `Integrated Security=ClaimsToken;semanticmodelid=${model.id}`,
        pbiServiceModelId: null, pbiModelVirtualServerName: "sobe_wowvirtualserver", pbiModelDatabaseName: model.id,
        name: "EntityDataSource", connectionType: "pbiServiceXmlaStyleLive" } } }) },
      { path: "report.json", payload: JSON.stringify(report) },
    ],
  };
}
