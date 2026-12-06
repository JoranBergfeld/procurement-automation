import { costQuery, costSettings, costWindow, dailyCosts, summarize } from "./cost.ts";
import { initializeTelemetry, flushTelemetry, shutdownTelemetry, signal } from "./telemetry.ts";

const settings = costSettings(process.env);
if (!process.env.AZURE_CLIENT_ID) throw new Error("Cost collection requires a managed identity client ID");
await initializeTelemetry();
let failed = false;
try {
  const { ManagedIdentityCredential } = await import("@azure/identity");
  const token = await new ManagedIdentityCredential({ clientId: process.env.AZURE_CLIENT_ID }).getToken("https://management.azure.com/.default");
  const window = costWindow(new Date(), settings.lookbackDays);
  const totals = new Map<string, number>();
  let url: string | undefined = `https://management.azure.com${settings.scope}/providers/Microsoft.CostManagement/query?api-version=2023-11-01`;
  for (let attempt = 0, pages = 0; url && pages < 10;) {
    const res = await fetch(url, { method: "POST", headers: { Authorization: `Bearer ${token.token}`, "Content-Type": "application/json" }, body: JSON.stringify(costQuery(window)) });
    if (res.status === 429 && attempt++ < 4) { await new Promise((r) => setTimeout(r, 1000 * Math.min(Number(res.headers.get("retry-after") ?? 10) || 10, 60))); continue; }
    if (!res.ok) throw new Error(`Cost Management query failed with HTTP ${res.status}`);
    const page = await res.json() as { properties?: { nextLink?: string } };
    for (const [day, amount] of dailyCosts(page, settings.currency)) totals.set(day, (totals.get(day) ?? 0) + amount);
    url = page.properties?.nextLink || undefined;
    pages++;
  }
  if (url) throw new Error("Cost query returned more pages than expected");
  const summary = summarize(totals, window, settings.currency);
  signal("cost.daily", {
    "cost.day": summary.day, "cost.currency": summary.currency, "cost.amount": summary.amount,
    "cost.baseline": summary.baseline, "cost.baseline_days": summary.baselineDays,
  });
  console.log(JSON.stringify({ event: "cost.daily", ...summary }));
} catch (error) {
  failed = true;
  // Only the failure class leaves the job: responses may contain subscription details.
  signal("cost.collection.failed", { "cost.error": error instanceof Error ? error.name : "unknown" });
  console.error(JSON.stringify({ event: "cost.collection.failed", message: error instanceof Error ? error.message : "unknown" }));
} finally {
  await flushTelemetry();
  await shutdownTelemetry();
}
if (failed) process.exitCode = 1;
