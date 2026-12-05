// Renders the Fabric KPI report in headless Edge and reads back what each visual actually shows.
//   node scripts/fabric-report-visuals.mjs [--evidence=fabric-kpi-evidence.json]
// Needs two optional packages that are not project dependencies: npm i --no-save playwright-core powerbi-client
// Signs in with the Azure CLI's Entra session. The token stays in memory; it is never printed or written.
import { execFileSync } from "node:child_process";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";

const option = (name, fallback) => process.argv.find((a) => a.startsWith(`--${name}=`))?.slice(name.length + 3) ?? fallback;
const evidencePath = resolve(option("evidence", process.env.FABRIC_EVIDENCE_PATH || "fabric-kpi-evidence.json"));
const evidence = JSON.parse(readFileSync(evidencePath, "utf8"));
const require = createRequire(import.meta.url);
let chromium, clientScript;
try {
  ({ chromium } = await import("playwright-core"));
  clientScript = readFileSync(require.resolve("powerbi-client/dist/powerbi.min.js"), "utf8");
} catch {
  console.error("Install the optional tooling first: npm i --no-save playwright-core powerbi-client");
  process.exit(2);
}
const token = execFileSync(process.platform === "win32" ? "az.cmd" : "az", ["account", "get-access-token", "--tenant", evidence.tenant,
  "--resource", "https://analysis.windows.net/powerbi/api", "--query", "accessToken", "-o", "tsv"],
{ encoding: "utf8", shell: process.platform === "win32", stdio: ["ignore", "pipe", "pipe"] }).trim();

// The embed needs a real page origin; this loopback page holds no data and no token.
const server = createServer((req, res) => {
  if (req.url === "/powerbi.js") { res.writeHead(200, { "content-type": "text/javascript" }); res.end(clientScript); return; }
  res.writeHead(200, { "content-type": "text/html" });
  res.end('<!doctype html><body style="margin:0"><div id="report" style="width:1320px;height:800px"></div><script src="/powerbi.js"></script></body>');
});
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const browser = await chromium.launch({ channel: option("channel", "msedge"), headless: true });
let result;
try {
  const page = await browser.newPage({ viewport: { width: 1320, height: 800 } });
  await page.goto(`http://127.0.0.1:${server.address().port}/`);
  result = await page.evaluate(async ({ accessToken, reportId, groupId }) => {
    const models = window["powerbi-client"].models;
    const report = window.powerbi.embed(document.getElementById("report"), { type: "report", id: reportId,
      embedUrl: `https://app.powerbi.com/reportEmbed?reportId=${reportId}&groupId=${groupId}`, accessToken,
      tokenType: models.TokenType.Aad, settings: { panes: { filters: { visible: false }, pageNavigation: { visible: false } } } });
    await new Promise((done, fail) => {
      report.on("rendered", done);
      report.on("error", (event) => fail(new Error(JSON.stringify(event.detail))));
      setTimeout(() => fail(new Error("The report did not render within 120 seconds")), 120000);
    });
    const pages = await report.getPages();
    const active = pages.find((p) => p.isActive) ?? pages[0];
    const visuals = [];
    for (const visual of await active.getVisuals()) {
      if (visual.type === "textbox") { visuals.push({ title: visual.title, type: visual.type, text: true }); continue; }
      try {
        visuals.push({ title: visual.title, type: visual.type, data: (await visual.exportData(models.ExportDataType.Summarized, 5000)).data });
      } catch (error) {
        visuals.push({ title: visual.title, type: visual.type, error: JSON.stringify(error).slice(0, 300) });
      }
    }
    return { page: active.displayName, visuals };
  }, { accessToken: token, reportId: evidence.report.id, groupId: evidence.workspace.id });
  await page.waitForTimeout(3000);
  const image = evidencePath.replace(/\.json$/, "") + "-report.png";
  await page.screenshot({ path: image });
  result.screenshot = image;
} finally {
  await browser.close();
  server.close();
}

// Each visual's exported rows are compared with the rows its own query returned from the model during fabric:apply.
const parse = (csv) => csv.trim().split(/\r?\n/).map((line) => line.split(",").map((cell) => cell.replace(/^"|"$/g, "")));
const rendered = result.visuals.filter((v) => !v.text).map((v) => {
  const checked = evidence.dashboard.visuals.find((c) => c.visual === v.title);
  const rows = v.data ? parse(v.data) : null;
  return { title: v.title, type: v.type, header: rows?.[0] ?? null, renderedRows: rows ? rows.length - 1 : null,
    expectedRows: checked?.expectedRows ?? null, rowCountMatches: rows && checked ? rows.length - 1 === checked.expectedRows : null,
    values: v.type === "card" && rows ? rows[1] : undefined, error: v.error };
});
const output = { generated_at: new Date().toISOString(), report: evidence.report, page: result.page, screenshot: result.screenshot,
  caution_textbox_rendered: result.visuals.some((v) => v.text), visuals: rendered, passed: result.visuals.some((v) => v.text) && rendered.length === evidence.dashboard.visuals.length && rendered.every((v) => v.rowCountMatches === true) };
writeFileSync(evidencePath.replace(/\.json$/, "") + "-rendered.json", JSON.stringify(output, null, 2) + "\n");
for (const v of rendered) console.log(`[fabric-visuals] ${v.title} (${v.type}): ${v.error ? `export failed ${v.error}` : `${v.renderedRows} rows rendered, ${v.expectedRows} expected${v.values ? `, shows ${v.values.join(" ")}` : ""}`}`);
console.log(`[fabric-visuals] screenshot ${result.screenshot}`);
if (!output.passed) process.exitCode = 1;
