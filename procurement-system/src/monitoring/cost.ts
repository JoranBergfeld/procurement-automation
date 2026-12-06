// Daily infrastructure-cost collection for the gated cost alerts (#156). Pure functions; cost-check.ts does the I/O.

export interface DailyCostSummary {
  day: string;
  currency: string;
  amount: number;
  baseline: number;
  baselineDays: number;
}

const DAY_MS = 86_400_000;

function isoDay(date: Date): string {
  return date.toISOString().slice(0, 10);
}

// Cost records arrive late, so the evaluated day lags the run by latencyDays; the baseline is the preceding lookbackDays.
export function costWindow(now: Date, lookbackDays: number, latencyDays = 2): { target: string; from: string; to: string } {
  if (!Number.isInteger(lookbackDays) || lookbackDays < 1) throw new Error("Cost lookback must be a positive whole number of days");
  const today = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());
  const target = new Date(today - latencyDays * DAY_MS);
  return { target: isoDay(target), from: isoDay(new Date(target.getTime() - lookbackDays * DAY_MS)), to: isoDay(target) };
}

export function costQuery(window: { from: string; to: string }): unknown {
  return {
    type: "ActualCost",
    timeframe: "Custom",
    timePeriod: { from: `${window.from}T00:00:00Z`, to: `${window.to}T23:59:59Z` },
    dataset: { granularity: "Daily", aggregation: { totalCost: { name: "Cost", function: "Sum" } } },
  };
}

function usageDay(value: unknown): string {
  const text = String(value);
  const compact = /^(\d{4})(\d{2})(\d{2})$/.exec(text);
  if (compact) return `${compact[1]}-${compact[2]}-${compact[3]}`;
  if (/^\d{4}-\d{2}-\d{2}/.test(text)) return text.slice(0, 10);
  throw new Error("Unrecognised cost usage date");
}

// Columns are located by name: the service does not guarantee their order.
export function dailyCosts(page: unknown, currency: string): Map<string, number> {
  const properties = (page as { properties?: { columns?: { name: string }[]; rows?: unknown[][] } })?.properties;
  const columns = properties?.columns?.map((column) => column.name.toLowerCase());
  if (!columns || !Array.isArray(properties?.rows)) throw new Error("Cost query response has no columns or rows");
  const amountAt = columns.findIndex((name) => ["cost", "pretaxcost", "totalcost"].includes(name));
  const dayAt = columns.indexOf("usagedate");
  const currencyAt = columns.indexOf("currency");
  if (amountAt < 0 || dayAt < 0 || currencyAt < 0) throw new Error("Cost query response lacks cost, usage date or currency");
  const totals = new Map<string, number>();
  for (const row of properties.rows) {
    if (String(row[currencyAt]).toUpperCase() !== currency) continue;
    const amount = Number(row[amountAt]);
    if (!Number.isFinite(amount)) throw new Error("Cost query returned a non-numeric amount");
    const day = usageDay(row[dayAt]);
    totals.set(day, (totals.get(day) ?? 0) + amount);
  }
  return totals;
}

// Days without records in the configured currency are not counted towards the baseline; the alert rules require enough baseline days.
export function summarize(totals: Map<string, number>, window: { target: string; from: string }, currency: string): DailyCostSummary {
  const prior = [...totals].filter(([day]) => day >= window.from && day < window.target).map(([, amount]) => amount);
  const baseline = prior.length ? prior.reduce((sum, amount) => sum + amount, 0) / prior.length : 0;
  const round = (value: number) => Math.round(value * 100) / 100;
  return { day: window.target, currency, amount: round(totals.get(window.target) ?? 0), baseline: round(baseline), baselineDays: prior.length };
}

export function costSettings(env: NodeJS.ProcessEnv): { scope: string; currency: string; lookbackDays: number } {
  const scope = env.COST_SCOPE ?? "";
  if (!/^\/subscriptions\/[0-9a-f-]{36}\/resourceGroups\/[^/]+$/i.test(scope)) throw new Error("COST_SCOPE must be a resource group ID");
  const currency = (env.COST_CURRENCY ?? "").toUpperCase();
  if (!/^[A-Z]{3}$/.test(currency)) throw new Error("COST_CURRENCY must be an ISO 4217 code");
  const lookbackDays = Number(env.COST_LOOKBACK_DAYS ?? "14");
  if (!Number.isInteger(lookbackDays) || lookbackDays < 1 || lookbackDays > 60) throw new Error("COST_LOOKBACK_DAYS must be between 1 and 60");
  return { scope, currency, lookbackDays };
}
