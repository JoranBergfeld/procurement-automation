import { fabricSchemas, toParquet, type FabricPort, type Row } from "./fabric-kpis.ts";

export type Lakehouse = { sqlEndpoint: string; database: string };
export type ObservedTypes = Record<string, Record<string, string>>;
export type DefinitionPart = { path: string; payload: string };
type Reconciliation = { contract: string; dataset: string; as_of: string; calculation_version: string; source_digest: string;
  checks: { id: string; kind: string; passed: boolean }[] };

export function reconciliationRows(results: Reconciliation[]): Row[] {
  let seq = 0;
  return results.flatMap((r) => r.checks.map((c) => ({ seq: seq++, dataset: r.dataset, as_of: r.as_of,
    calculation_version: r.calculation_version, contract: r.contract, check_id: c.id, kind: c.kind, passed: c.passed,
    source_digest: r.source_digest })));
}

export async function publishReconciliation(port: FabricPort, results: Reconciliation[]) {
  const rows = reconciliationRows(results);
  const path = "Files/kpi-export/kpi_reconciliation.parquet";
  await port.uploadFile(path, toParquet("kpi_reconciliation", rows));
  await port.loadTable("kpi_reconciliation", path);
}

const total = (rows: Row[], column: string) => rows.reduce((a, r) => a + Number(r[column] ?? 0), 0);
// `local` restates each measure over the source rows, so a card can be checked without trusting the model.
// "+ 0" keeps a card at 0 instead of blank when nothing matches.
const measures: Record<string, { name: string; dax: string; local: (rows: Row[]) => number }[]> = {
  // No measure totals units across roll-up rows: they mix procedures, responses and separate runs of one tender.
  kpi_manifest: [
    { name: "Datasets", dax: "COUNTROWS(kpi_manifest) + 0", local: (rows) => rows.length },
    { name: "Source observations", dax: "SUM(kpi_manifest[source_observation_count]) + 0", local: (rows) => total(rows, "source_observation_count") },
  ],
  kpi_reconciliation: [
    { name: "Checks passed", dax: "COUNTROWS(FILTER(kpi_reconciliation, kpi_reconciliation[passed] = TRUE())) + 0",
      local: (rows) => rows.filter((r) => r.passed === true).length },
    { name: "Checks failed", dax: "COUNTROWS(FILTER(kpi_reconciliation, kpi_reconciliation[passed] = FALSE())) + 0",
      local: (rows) => rows.filter((r) => r.passed === false).length },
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

const counts = new Set(["seq", "eligible", "observed", "missing", "partial", "with_estimates", "submitted", "unsubmitted", "missing_initiation",
  "missing_publication", "missing_signature", "not_applicable", "unknown_applicability", "invalid_order", "source_observation_count",
  "records", "matching_dimensions_complete", "matched_records", "system_eligible", "system_observed", "baseline_eligible",
  "baseline_observed", "baseline_unknown_applicability", "candidate_eligible", "candidate_observed", "candidate_unknown_applicability",
  "verified_comparators", "no_agent_sourced", "no_agent_unknown"]);
// Synthetic runs last seconds, so elapsed means and medians need four decimals of an hour to be told apart.
const elapsedHours = new Set(["mean_hours", "median_hours"]);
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
    for (const m of measures[table] ?? []) lines.push(`\tmeasure ${quote(m.name)} = ${m.dax}`, "\t\tformatString: 0", "");
    for (const column of Object.keys(fabricSchemas[table])) {
      if (!types[column]) throw new Error(`Fabric table ${table} is missing column ${column}`);
      lines.push(`\tcolumn ${column}`, `\t\tdataType: ${tmdlType(types[column])}`,
        ...(counts.has(column) ? ["\t\tformatString: 0"] : elapsedHours.has(column) ? ["\t\tformatString: 0.0000"] : []),
        `\t\tsourceColumn: ${column}`, "\t\tsummarizeBy: none", "");
    }
    lines.push(`\tpartition ${table} = entity`, "\t\tmode: directLake", "\t\tsource", `\t\t\tentityName: ${table}`,
      "\t\t\tschemaName: dbo", "\t\t\texpressionSource: DatabaseQuery", "");
    parts.push({ path: `definition/tables/${table}.tmdl`, payload: lines.join("\n") });
  }
  return { parts };
}

type Field = { table: string; field: string; measure?: boolean };
export const baselineVisualTitles = { coverage: "External source candidates: observed mean and coverage by KPI",
  comparison: "System KPIs beside reviewed baseline and all matched public candidates" } as const;
export const reportCaution = "System data is synthetic. Baseline columns use only comparators reviewed under an agreed method; " +
  "candidate columns cover every matched public record, reviewed or not, and are not a no-agent baseline. " +
  "Do not add scripted and model-driven datasets together. A blank cell means missing or not applicable, never zero.";
const visuals: { type: string; title: string; x: number; y: number; w: number; h: number; fields: Field[] }[] = [
  { type: "card", title: "Datasets published", x: 0, y: 50, w: 305, h: 110, fields: [{ table: "kpi_manifest", field: "Datasets", measure: true }] },
  { type: "card", title: "Source observations", x: 315, y: 50, w: 305, h: 110, fields: [{ table: "kpi_manifest", field: "Source observations", measure: true }] },
  { type: "card", title: "Reconciliation checks passed", x: 630, y: 50, w: 305, h: 110, fields: [{ table: "kpi_reconciliation", field: "Checks passed", measure: true }] },
  { type: "card", title: "Reconciliation checks failed", x: 945, y: 50, w: 305, h: 110, fields: [{ table: "kpi_reconciliation", field: "Checks failed", measure: true }] },
  { type: "tableEx", title: "KPI roll-ups by dataset and workflow", x: 0, y: 170, w: 1250, h: 270, fields: ["dataset", "workflow", "unit_type", "metric",
    "eligible", "observed", "missing", "coverage", "total_hours", "measured_hours", "estimated_hours", "mean_hours", "median_hours",
    "not_applicable", "unknown_applicability", "invalid_order"]
    .map((field) => ({ table: "workflow_rollups", field })) },
  { type: "tableEx", title: "Provenance", x: 0, y: 450, w: 620, h: 265, fields: ["dataset", "as_of", "source_observation_count",
    "calculation_version", "scope", "source_digest"].map((field) => ({ table: "kpi_manifest", field })) },
  { type: "tableEx", title: "Reconciliation checks by dataset", x: 630, y: 450, w: 620, h: 265,
    fields: ["dataset", "check_id", "passed", "kind", "contract"].map((field) => ({ table: "kpi_reconciliation", field })) },
  { type: "tableEx", title: baselineVisualTitles.coverage, x: 0, y: 725, w: 1250, h: 245,
    fields: ["metric", "value", "eligible", "observed", "unknown_applicability", "coverage", "records",
      "matching_dimensions_complete", "verified_comparators", "no_agent_sourced", "no_agent_unknown", "definition", "as_of", "source",
      "source_licence", "source_licence_url", "source_query", "source_version", "publication_date_basis", "status"]
      .map((field) => ({ table: "external_baseline_coverage", field })) },
  { type: "tableEx", title: baselineVisualTitles.comparison, x: 0, y: 980, w: 1250, h: 275,
    fields: ["dataset", "case_id", "metric", "system_value", "baseline_value", "candidate_value", "system_observed", "system_eligible",
      "system_coverage", "baseline_observed", "baseline_eligible", "baseline_unknown_applicability", "baseline_coverage",
      "candidate_observed", "candidate_eligible", "candidate_unknown_applicability", "candidate_coverage",
      "matched_records", "verified_comparators", "no_agent_sourced", "no_agent_unknown", "match_status", "system_definition",
      "baseline_definition", "definition_status", "candidate_definition", "candidate_definition_status", "procedure_type",
      "value_band", "contract_nature", "buyer_type", "period", "context_source", "system_publication_date",
      "system_initiation_date", "system_source_record_id", "system_agent_assisted", "system_as_of", "as_of"]
      .map((field) => ({ table: "external_baseline_comparisons", field })) },
];

export type VisualCheck = { visual: string; type: string; dax: string; fields: string[]; keys: string[]; expected: unknown[][] };
const normal = (value: unknown) => value === undefined || value === null ? null : typeof value === "number" ? Math.round(value * 1e9) / 1e9 : value;
const ordered = (rows: unknown[][]) => rows.map((r) => JSON.stringify(r.map(normal))).sort();

// One query per visual, equivalent to what the visual asks the model for, with the rows the source says it must show.
export function visualChecks(source: Record<string, Row[]>): VisualCheck[] {
  return visuals.map((v) => {
    const table = v.fields[0].table, fields = v.fields.map((f) => f.field);
    if (v.fields[0].measure) {
      const measure = measures[table].find((m) => m.name === fields[0])!;
      return { visual: v.title, type: v.type, dax: `EVALUATE ROW("${measure.name}", [${measure.name}])`, fields,
        keys: [`[${measure.name}]`], expected: [[measure.local(source[table] ?? [])]] };
    }
    const distinct = [...new Set((source[table] ?? []).map((r) => JSON.stringify(fields.map((f) => normal(r[f])))))].map((r) => JSON.parse(r));
    return { visual: v.title, type: v.type, dax: `EVALUATE SUMMARIZECOLUMNS(${fields.map((f) => `${table}[${f}]`).join(", ")})`, fields,
      keys: fields.map((f) => `${table}[${f}]`), expected: distinct };
  });
}

export function checkVisual(check: VisualCheck, served: Record<string, unknown>[]) {
  const actual = ordered(served.map((row) => check.keys.map((k) => row[k])));
  const expected = ordered(check.expected);
  return { visual: check.visual, type: check.type, dax: check.dax, expectedRows: expected.length, servedRows: actual.length,
    passed: actual.length === expected.length && actual.every((row, i) => row === expected[i]) };
}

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
  // The caution sits on the canvas so that it travels with every view and screenshot of the page.
  containers.unshift({ x: 0, y: 0, z: 100, width: 1250, height: 44, config: JSON.stringify({ name: "caution",
    layouts: [{ id: 0, position: { x: 0, y: 0, z: 100, width: 1250, height: 44 } }],
    singleVisual: { visualType: "textbox", drillFilterOtherVisuals: true, objects: { general: [{ properties: { paragraphs: [
      { textRuns: [{ value: reportCaution, textStyle: { fontWeight: "bold", fontSize: "10pt" } }] }] } }] } } }) });
  const report = { config: JSON.stringify({ version: "5.43", themeCollection: {} }), layoutOptimization: 0,
    sections: [{ name: "kpis", displayName: "Synthetic KPIs and external baseline", displayOption: 1, width: 1280, height: 1260,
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
