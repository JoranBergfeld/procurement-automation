// Recreates the synthetic procurement KPI reporting estate in Microsoft Fabric from code.
//   node scripts/fabric-kpis.mjs apply    create or update workspace, lakehouse, tables, model and report, then reconcile
//   node scripts/fabric-kpis.mjs destroy  delete the workspace and everything in it
// Authenticates with the Azure CLI's Entra session; tokens are never printed or written.
import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { adoptedSubscription } from "./environment-resources.mjs";
import sql from "mssql";
import { fabricKpiReconciliationScopes, syntheticKpiEvidence } from "../src/campaign/fixtures/reporting.ts";
import { buildFabricKpiDataset, coerceRow, fabricSchemas, publishFabricKpis, readFabricTables, reconcileFabricKpis } from "../src/reporting/fabric-kpis.ts";
import { checkVisual, publishReconciliation, reconciliationRows, reportDefinition, semanticModelDefinition, visualChecks } from "../src/reporting/fabric-dashboard.ts";
import { loadCampaign } from "../src/reporting/campaign.ts";
import { recomputeCampaignKpis } from "../src/reporting/campaign-recompute.ts";
import { campaignFabricDatasets, reconcileCampaignFabric } from "../src/reporting/fabric-campaign.ts";
import { campaignSystemCases, parseComparisonContexts } from "../src/reporting/baseline-campaign.ts";
import { baselineFabricTables, publishBaselineTables, reconcileBaselineTable } from "../src/reporting/fabric-baseline.ts";
import { baselineCalculationVersion } from "../src/reporting/external-baseline.ts";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const env = (name, fallback) => process.env[name] || fallback;
const config = {
  tenant: env("FABRIC_TENANT_ID", "24eab5ed-cc38-4964-b9d4-e6c478353360"),
  workspace: env("FABRIC_WORKSPACE_NAME", "procurement-kpis-synthetic"),
  lakehouse: env("FABRIC_LAKEHOUSE_NAME", "procurement_kpis"),
  model: env("FABRIC_SEMANTIC_MODEL_NAME", "Procurement KPIs (synthetic)"),
  report: env("FABRIC_REPORT_NAME", "Procurement KPIs (synthetic)"),
  capacityId: process.argv.find((a) => a.startsWith("--capacity-id="))?.slice("--capacity-id=".length) || env("FABRIC_CAPACITY_ID"),
  azureCapacity: env("FABRIC_AZURE_CAPACITY_RESOURCE_ID"),
  azureSubscription: env("FABRIC_AZURE_SUBSCRIPTION_ID", adoptedSubscription()),
  admins: env("FABRIC_WORKSPACE_ADMIN_OBJECT_IDS", "").split(",").map((s) => s.trim()).filter(Boolean),
  asOf: env("FABRIC_KPI_AS_OF", "2026-03-01T00:00:00Z"),
  evidence: env("FABRIC_EVIDENCE_PATH", resolve(process.cwd(), "fabric-kpi-evidence.json")),
  // Optional campaign export (manifest plus one workspace image per tender run), published beside the contract fixtures.
  campaign: process.argv.find((a) => a.startsWith("--campaign-manifest="))?.slice("--campaign-manifest=".length) || env("FABRIC_CAMPAIGN_MANIFEST"),
  baseline: process.argv.find((a) => a.startsWith("--baseline="))?.slice("--baseline=".length) || env("FABRIC_EXTERNAL_BASELINE"),
  contexts: process.argv.find((a) => a.startsWith("--comparison-contexts="))?.slice("--comparison-contexts=".length) || env("FABRIC_COMPARISON_CONTEXTS"),
};
const FABRIC = "https://api.fabric.microsoft.com/v1";
const log = (message) => console.log(`[fabric-kpis] ${message}`);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const az = (args) => execFileSync(process.platform === "win32" ? "az.cmd" : "az", args,
  { encoding: "utf8", shell: process.platform === "win32", stdio: ["ignore", "pipe", "pipe"] }).trim();
const tokens = new Map();
function token(resource) {
  if (!tokens.has(resource)) tokens.set(resource, az(["account", "get-access-token", "--tenant", config.tenant, "--resource", resource, "--query", "accessToken", "-o", "tsv"]));
  return tokens.get(resource);
}
function assertTenant() {
  const tenant = az(["account", "show", "--query", "tenantId", "-o", "tsv"]);
  if (tenant !== config.tenant) throw new Error(`Azure CLI is signed in to tenant ${tenant}, expected ${config.tenant}`);
}

async function call(method, url, body, resource = "https://api.fabric.microsoft.com", headers = {}) {
  const raw = typeof body === "string" || body instanceof Uint8Array;
  for (let attempt = 0; ; attempt++) {
    const res = await fetch(url, { method, headers: { Authorization: `Bearer ${token(resource)}`,
      ...(body !== undefined && !raw ? { "Content-Type": "application/json" } : {}), ...headers },
      body: body === undefined ? undefined : raw ? body : JSON.stringify(body) });
    if (res.status === 429 && attempt < 8) { await sleep(1000 * Number(res.headers.get("retry-after") ?? 5)); continue; }
    if (!res.ok) throw new Error(`${method} ${url.split("?")[0]} failed: ${res.status} ${(await res.text()).slice(0, 500)}`);
    return res;
  }
}
const json = async (res) => { const text = await res.text(); return text ? JSON.parse(text) : null; };

// Fabric long-running operations: 202 + Location, poll until Succeeded, then fetch /result when one exists.
async function lro(method, url, body) {
  const res = await call(method, url, body);
  if (res.status !== 202) return json(res);
  const location = res.headers.get("location");
  if (!location) return null;
  for (;;) {
    await sleep(1000 * Number(res.headers.get("retry-after") ?? 3));
    const state = await json(await call("GET", location));
    if (state?.status === "Succeeded") {
      try { return await json(await call("GET", `${location}/result`)); } catch { return state; }
    }
    if (state?.status === "Failed" || state?.status === "Undefined") throw new Error(`${method} ${url} failed: ${JSON.stringify(state.error ?? state)}`);
  }
}
const list = async (url) => {
  const items = [];
  for (let next = url; next;) { const page = await json(await call("GET", next)); items.push(...(page.value ?? [])); next = page.continuationUri; }
  return items;
};

async function findWorkspace() {
  return (await list(`${FABRIC}/workspaces`)).find((w) => w.displayName === config.workspace);
}

async function resolveCapacity() {
  const capacities = (await list(`${FABRIC}/capacities`)).filter((c) => c.state === "Active");
  const chosen = config.capacityId ? capacities.find((c) => c.id === config.capacityId)
    : capacities.find((c) => /^FTL?\d/i.test(c.sku)) ?? (capacities.length === 1 && /^F\d/i.test(capacities[0].sku) ? capacities[0] : undefined);
  if (!chosen) throw new Error(`No active Fabric capacity ${config.capacityId ?? "(trial or single)"} is visible to this identity; ` +
    `found ${capacities.map((c) => `${c.displayName}:${c.sku}`).join(", ") || "none"}. Set FABRIC_CAPACITY_ID or activate the trial.`);
  return chosen;
}

async function ensureWorkspace(capacity) {
  let ws = await findWorkspace();
  if (!ws) {
    ws = await json(await call("POST", `${FABRIC}/workspaces`, { displayName: config.workspace,
      description: "Synthetic procurement KPI analytics, rebuilt from code. Not an authoritative store.", capacityId: capacity.id }));
    log(`created workspace ${ws.id}`);
  } else if (ws.capacityId !== capacity.id) {
    await call("POST", `${FABRIC}/workspaces/${ws.id}/assignToCapacity`, { capacityId: capacity.id });
    log(`assigned workspace ${ws.id} to capacity ${capacity.displayName}`);
  } else log(`workspace ${ws.id} exists`);
  const assigned = await list(`${FABRIC}/workspaces/${ws.id}/roleAssignments`);
  for (const id of config.admins) {
    if (assigned.some((a) => a.principal?.id === id)) continue;
    await call("POST", `${FABRIC}/workspaces/${ws.id}/roleAssignments`, { principal: { id, type: "User" }, role: "Admin" });
    log(`granted Admin to principal ${id}`);
  }
  return ws;
}

async function ensureItem(ws, type, displayName, definition) {
  const path = { Lakehouse: "lakehouses", SemanticModel: "semanticModels", Report: "reports" }[type];
  const existing = (await list(`${FABRIC}/workspaces/${ws.id}/${path}`)).find((i) => i.displayName === displayName);
  if (existing && definition) {
    await lro("POST", `${FABRIC}/workspaces/${ws.id}/items/${existing.id}/updateDefinition`, { definition });
    log(`updated ${type} ${existing.id}`);
    return existing;
  }
  if (existing) { log(`${type} ${existing.id} exists`); return existing; }
  await lro("POST", `${FABRIC}/workspaces/${ws.id}/${path}`, { displayName, ...(definition ? { definition } : {}) });
  const created = (await list(`${FABRIC}/workspaces/${ws.id}/${path}`)).find((i) => i.displayName === displayName);
  log(`created ${type} ${created.id}`);
  return created;
}

async function sqlEndpoint(ws, lakehouse) {
  for (let i = 0; i < 60; i++) {
    const props = (await json(await call("GET", `${FABRIC}/workspaces/${ws.id}/lakehouses/${lakehouse.id}`))).properties?.sqlEndpointProperties;
    if (props?.provisioningStatus === "Success" && props.connectionString) return props;
    await sleep(5000);
  }
  throw new Error("The lakehouse SQL analytics endpoint did not finish provisioning");
}

const definition = (parts) => ({ parts: parts.map((p) => ({ path: p.path, payload: Buffer.from(p.payload).toString("base64"), payloadType: "InlineBase64" })) });

function onelakePort(ws, lakehouse, query, refresh) {
  const base = `https://onelake.dfs.fabric.microsoft.com/${ws.id}/${lakehouse.id}`;
  const storage = "https://storage.azure.com";
  return {
    async uploadFile(path, data) {
      await call("PUT", `${base}/${path}?resource=file&overwrite=true`, undefined, storage, { "Content-Length": "0" });
      await call("PATCH", `${base}/${path}?action=append&position=0`, data, storage, { "Content-Type": "application/octet-stream" });
      await call("PATCH", `${base}/${path}?action=flush&position=${data.length}`, undefined, storage, { "Content-Length": "0" });
    },
    async loadTable(table, path) {
      await lro("POST", `${FABRIC}/workspaces/${ws.id}/lakehouses/${lakehouse.id}/tables/${table}/load`, { relativePath: path,
        pathType: "File", mode: "Overwrite", recursive: false, formatOptions: { format: "Parquet" } });
      log(`loaded table ${table}`);
    },
    async readTable(table, dataset) {
      await refresh();
      return query(`SELECT * FROM dbo.[${table}] WHERE dataset = @dataset`, { dataset });
    },
  };
}

async function apply() {
  if (config.baseline) throw new Error("Fabric publication of external baselines is blocked by the synthetic-only data gate (#154); no approval has been established");
  const campaign = config.campaign ? loadCampaign(resolve(config.campaign)) : null;
  if (config.contexts && !campaign) throw new Error("Comparison contexts require a campaign manifest");
  const contexts = config.contexts ? parseComparisonContexts(JSON.parse(readFileSync(resolve(config.contexts), "utf8"))) : {};
  const baseline = config.baseline ? JSON.parse(readFileSync(resolve(config.baseline), "utf8")) : null;
  const systems = campaign ? campaignSystemCases(campaign, contexts) : [];
  const baselineTables = baselineFabricTables(baseline, systems, config.asOf);
  assertTenant();
  let resumed = false;
  try {
    if (config.azureCapacity) {
      az(["resource", "invoke-action", "--action", "resume", "--ids", config.azureCapacity, "--subscription", config.azureSubscription]);
      resumed = true;
      log("resumed Azure Fabric capacity");
    }
    const capacity = await resolveCapacity();
    log(`using capacity ${capacity.displayName} (${capacity.sku}, ${capacity.region})`);
    const ws = await ensureWorkspace(capacity);
    const lakehouse = await ensureItem(ws, "Lakehouse", config.lakehouse);
    const endpoint = await sqlEndpoint(ws, lakehouse);
    const pool = await new sql.ConnectionPool({ server: endpoint.connectionString, database: config.lakehouse, port: 1433,
      authentication: { type: "azure-active-directory-access-token", options: { token: token("https://database.windows.net") } },
      options: { encrypt: true }, requestTimeout: 120000 }).connect();
    try {
      const query = async (text, params = {}) => {
        const request = pool.request();
        for (const [k, v] of Object.entries(params)) request.input(k, v);
        return (await request.query(text)).recordset;
      };
      const refresh = async () => {
        await lro("POST", `${FABRIC}/workspaces/${ws.id}/sqlEndpoints/${endpoint.id}/refreshMetadata`, {});
      };
      const port = onelakePort(ws, lakehouse, query, refresh);
      const datasets = ["KPI-001", "KPI-002"].map((id) => buildFabricKpiDataset(id, syntheticKpiEvidence(id), config.asOf));
      const campaignDatasets = campaign ? campaignFabricDatasets(campaign) : [];
      const fixtureDatasets = datasets.length;
      datasets.push(...campaignDatasets);
      await publishFabricKpis(port, datasets);
      await publishBaselineTables(port, baselineTables);
      const contracts = { "KPI-001": "kpi-001", "KPI-002": "kpi-002" };
      const results = [];
      for (const d of datasets.slice(0, fixtureDatasets)) {
        const contract = JSON.parse(readFileSync(resolve(root, "..", "oracle", "contracts", `${contracts[d.manifest.dataset]}.json`), "utf8"));
        results.push(reconcileFabricKpis(contract, await readFabricTables(port, d.manifest.dataset), d.manifest,
          fabricKpiReconciliationScopes));
      }
      // Campaign data has no oracle contract: it is reconciled against its source digest and a separate SQL recompute.
      const recompute = campaign ? recomputeCampaignKpis(resolve(config.campaign), campaign.manifest.exportedAt) : {};
      for (const d of campaignDatasets) results.push(reconcileCampaignFabric(d, await readFabricTables(port, d.manifest.dataset), recompute));
      await refresh();
      const baselineChecks = [];
      const baselineReadBack = {};
      for (const [table, rows] of Object.entries(baselineTables)) {
        baselineReadBack[table] = await query(`SELECT * FROM dbo.[${table}]`);
        const check = reconcileBaselineTable(table, rows, baselineReadBack[table]);
        baselineChecks.push({ id: `fabric-${table}-roundtrip`, kind: "required", ...check });
      }
      results.push({ contract: baseline ? "external source; no oracle contract" : "external source not configured",
        dataset: "EXTERNAL-BASELINE", as_of: baseline?.asOf ?? config.asOf, calculation_version: baselineCalculationVersion,
        source_digest: baselineTables.external_baseline_coverage[0].source_digest, checks: baselineChecks,
        passed: baselineChecks.every((check) => check.passed) });
      await publishReconciliation(port, results);
      await refresh();
      const columns = await query("SELECT TABLE_NAME, COLUMN_NAME, DATA_TYPE FROM INFORMATION_SCHEMA.COLUMNS WHERE TABLE_SCHEMA = 'dbo'");
      const observed = {};
      for (const c of columns) (observed[c.TABLE_NAME] ??= {})[c.COLUMN_NAME] = c.DATA_TYPE;
      const model = await ensureItem(ws, "SemanticModel", config.model,
        definition(semanticModelDefinition({ sqlEndpoint: endpoint.connectionString, database: config.lakehouse }, observed).parts));
      const pbi = "https://analysis.windows.net/powerbi/api";
      const datasetUrl = `https://api.powerbi.com/v1.0/myorg/groups/${ws.id}/datasets/${model.id}`;
      const started = await call("POST", `${datasetUrl}/refreshes`, { type: "full" }, pbi);
      const requestId = started.headers.get("requestid") ?? started.headers.get("x-ms-request-id");
      for (let i = 0; ; i++) {
        const latest = (await json(await call("GET", `${datasetUrl}/refreshes?$top=5`, undefined, pbi))).value
          .find((r) => !requestId || r.requestId === requestId);
        if (latest?.status === "Completed") break;
        if (latest?.status === "Failed" || i > 60) throw new Error(`Semantic model refresh ${latest?.status ?? "did not start"}`);
        await sleep(5000);
      }
      // Each visual's own query is run against the refreshed model and its rows compared with the local source tables.
      const source = { unit_metrics: datasets.flatMap((d) => d.tables.unit_metrics ?? []),
        workflow_rollups: datasets.flatMap((d) => d.tables.workflow_rollups),
        kpi_manifest: datasets.flatMap((d) => d.tables.kpi_manifest), kpi_reconciliation: reconciliationRows(results),
        external_baseline_coverage: baselineTables.external_baseline_coverage,
        external_baseline_comparisons: baselineTables.external_baseline_comparisons };
      const visualResults = [];
      for (const check of visualChecks(source)) {
        const served = (await json(await call("POST", `${datasetUrl}/executeQueries`, { queries: [{ query: check.dax }] }, pbi))).results[0].tables[0].rows;
        visualResults.push(checkVisual(check, served));
      }
      const reportParts = reportDefinition({ id: model.id, name: config.model, workspace: config.workspace }).parts;
      const report = await ensureItem(ws, "Report", config.report, definition(reportParts));
      // Read the stored report back: the visuals Fabric holds must be the ones that were checked.
      const stored = await lro("POST", `${FABRIC}/workspaces/${ws.id}/reports/${report.id}/getDefinition`);
      const storedReport = stored?.definition?.parts?.find((p) => p.path === "report.json");
      const titles = (text) => JSON.parse(text).sections.flatMap((s) => s.visualContainers.map((v) => {
        const c = JSON.parse(v.config).singleVisual;
        return `${c.visualType}:${(c.projections?.Values ?? []).map((x) => x.queryRef).join(",")}`;
      })).sort();
      const sent = titles(reportParts.find((p) => p.path === "report.json").payload);
      const held = storedReport ? titles(Buffer.from(storedReport.payload, "base64").toString("utf8")) : null;
      const rendered = await renderReport(ws, report, pbi);
      const dashboard = { visuals: visualResults, stored_report_matches_definition: !!held && JSON.stringify(held) === JSON.stringify(sent),
        rendered, passed: visualResults.every((v) => v.passed) && !!held && JSON.stringify(held) === JSON.stringify(sent) };
      log(`${visualResults.filter((v) => v.passed).length}/${visualResults.length} report visuals match the local source; ` +
        `stored report ${dashboard.stored_report_matches_definition ? "matches" : "DOES NOT match"} the definition; ` +
        `render ${rendered.status}`);
      const evidence = { generated_at: new Date().toISOString(), synthetic: !baseline, synthetic_system: true, tenant: config.tenant,
        capacity: { id: capacity.id, sku: capacity.sku, region: capacity.region },
        workspace: { id: ws.id, name: config.workspace }, lakehouse: { id: lakehouse.id, sql_endpoint_id: endpoint.id },
        semantic_model: { id: model.id }, report: { id: report.id, url: `https://app.fabric.microsoft.com/groups/${ws.id}/reports/${report.id}` },
        observed_column_types: Object.fromEntries(Object.keys(fabricSchemas).map((t) => [t, observed[t]])),
        campaign: campaign ? { id: campaign.manifest.campaign, exported_at: campaign.manifest.exportedAt,
          units: campaign.units.map((u) => ({ id: u.id, mode: u.mode, workflow: u.workflow, image_sha256: u.image.sha256, excluded: u.excluded })) } : null,
        external_baseline: baseline ? { source: baseline.source, as_of: baseline.asOf, records: baseline.records.length,
          verified_comparators: baselineTables.external_baseline_coverage[0].verified_comparators,
          source_digest: baselineTables.external_baseline_coverage[0].source_digest,
          // The reconciled rows Fabric holds, so the comparison can be assessed from what was published.
          comparison_rows: baselineReadBack.external_baseline_comparisons.map((row) => coerceRow("external_baseline_comparisons", row)) } : null,
        reconciliation: results, dashboard, passed: results.every((r) => r.passed) && dashboard.passed };
      writeFileSync(config.evidence, JSON.stringify(evidence, null, 2) + "\n");
      for (const r of results) log(`${r.dataset}: ${r.checks.filter((c) => c.passed).length}/${r.checks.length} checks passed`);
      log(`evidence written to ${config.evidence}`);
      if (!evidence.passed) process.exitCode = 1;
    } finally { await pool.close(); }
  } finally {
    if (resumed) {
      az(["resource", "invoke-action", "--action", "suspend", "--ids", config.azureCapacity, "--subscription", config.azureSubscription]);
      log("suspended Azure Fabric capacity");
    }
  }
}

// Rendering is attempted so the pixels can be inspected; a capacity that does not support export is recorded, not hidden.
async function renderReport(ws, report, pbi) {
  const target = config.evidence.replace(/\.json$/, "") + "-report.png";
  try {
    const base = `https://api.powerbi.com/v1.0/myorg/groups/${ws.id}/reports/${report.id}`;
    const started = await json(await call("POST", `${base}/ExportTo`, { format: "PNG" }, pbi));
    for (let i = 0; i < 60; i++) {
      await sleep(5000);
      const state = await json(await call("GET", `${base}/exports/${started.id}`, undefined, pbi));
      if (state.status === "Succeeded") {
        const file = Buffer.from(await (await call("GET", `${base}/exports/${started.id}/file`, undefined, pbi)).arrayBuffer());
        writeFileSync(target, file);
        return { status: "exported", file: target, bytes: file.length };
      }
      if (state.status === "Failed") return { status: "failed", error: JSON.stringify(state.error ?? state).slice(0, 400) };
    }
    return { status: "failed", error: "export did not finish" };
  } catch (error) {
    return { status: "not-available", error: String(error.message ?? error).slice(0, 400) };
  }
}

async function destroy() {
  assertTenant();
  const ws = await findWorkspace();
  if (!ws) { log(`workspace ${config.workspace} does not exist`); return; }
  await call("DELETE", `${FABRIC}/workspaces/${ws.id}`);
  log(`deleted workspace ${ws.id} and its items`);
}

const command = process.argv[2];
if (command === "apply") await apply();
else if (command === "destroy") await destroy();
else { console.error("usage: node scripts/fabric-kpis.mjs apply|destroy"); process.exitCode = 2; }
