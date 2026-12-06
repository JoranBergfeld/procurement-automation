// Reads actual Azure cost for the synthetic procurement resource groups from Cost Management.
//   node scripts/azure-cost-actuals.mjs [--from=YYYY-MM-DD] [--to=YYYY-MM-DD] [--out=<file>]
// Uses the Azure CLI's Entra session. Read-only; tokens are never printed or written.
import { execFileSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { adoptedSubscription } from "./environment-resources.mjs";

const option = (name, fallback) => process.argv.find((a) => a.startsWith(`--${name}=`))?.slice(name.length + 3) ?? fallback;
const subscription = process.env.AZURE_COST_SUBSCRIPTION_ID || adoptedSubscription();
const tenant = process.env.AZURE_COST_TENANT_ID || "24eab5ed-cc38-4964-b9d4-e6c478353360";
const pattern = new RegExp(process.env.AZURE_COST_RESOURCE_GROUP_PATTERN || "procurement", "i");
const today = new Date().toISOString().slice(0, 10);
const from = option("from", `${today.slice(0, 8)}01`), to = option("to", today);
const out = resolve(option("out", "azure-cost-actuals.json"));

const token = execFileSync(process.platform === "win32" ? "az.cmd" : "az", ["account", "get-access-token", "--tenant", tenant,
  "--resource", "https://management.azure.com", "--query", "accessToken", "-o", "tsv"],
{ encoding: "utf8", shell: process.platform === "win32", stdio: ["ignore", "pipe", "pipe"] }).trim();

async function query(type) {
  const url = `https://management.azure.com/subscriptions/${subscription}/providers/Microsoft.CostManagement/query?api-version=2023-11-01`;
  const body = { type, timeframe: "Custom", timePeriod: { from: `${from}T00:00:00Z`, to: `${to}T23:59:59Z` },
    dataset: { granularity: "None", aggregation: { totalCost: { name: "Cost", function: "Sum" } },
      grouping: [{ type: "Dimension", name: "ResourceGroupName" }, { type: "Dimension", name: "ServiceName" }] } };
  for (let attempt = 0; ; attempt++) {
    const res = await fetch(url, { method: "POST", headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" }, body: JSON.stringify(body) });
    if (res.status === 429 && attempt < 6) { await new Promise((r) => setTimeout(r, 1000 * Number(res.headers.get("retry-after") ?? 10))); continue; }
    if (!res.ok) throw new Error(`Cost Management query failed: ${res.status} ${(await res.text()).slice(0, 400)}`);
    const { properties } = await res.json();
    const index = Object.fromEntries(properties.columns.map((c, i) => [c.name, i]));
    return properties.rows.map((r) => ({ resourceGroup: String(r[index.ResourceGroupName]), service: String(r[index.ServiceName]),
      cost: Number(r[index.Cost]), currency: String(r[index.Currency]) }));
  }
}

const rows = (await query("ActualCost")).filter((r) => pattern.test(r.resourceGroup));
const currencies = [...new Set(rows.map((r) => r.currency))];
if (currencies.length > 1) throw new Error(`Costs are reported in several currencies: ${currencies.join(", ")}`);
const round = (n) => Math.round(n * 100) / 100;
const groups = [...new Set(rows.map((r) => r.resourceGroup.toLowerCase()))].sort();
const actuals = {
  source: "Azure Cost Management query API (ActualCost)", retrievedAt: new Date().toISOString(), subscription, currency: currencies[0] ?? "unknown",
  period: { from, to },
  resourceGroups: groups.map((name) => {
    const own = rows.filter((r) => r.resourceGroup.toLowerCase() === name);
    return { name, cost: round(own.reduce((a, r) => a + r.cost, 0)),
      services: own.map((r) => ({ service: r.service, cost: round(r.cost) })).filter((s) => s.cost !== 0).sort((a, b) => b.cost - a.cost) };
  }),
  total: round(rows.reduce((a, r) => a + r.cost, 0)),
  notes: [`Resource groups whose name matches /${pattern.source}/i, including Container Apps managed groups.`,
    "Cost Management data lags usage by up to about a day, so the most recent usage may be missing.",
    "Azure consumption only: labour, licences, the Fabric trial capacity and any usage billed outside these resource groups are not included."],
};
writeFileSync(out, JSON.stringify(actuals, null, 2) + "\n");
console.log(`[azure-cost] ${actuals.total} ${actuals.currency} across ${groups.length} resource groups, ${from} to ${to}; written to ${out}`);
