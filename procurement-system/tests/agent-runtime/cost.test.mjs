import { test } from "node:test";
import assert from "node:assert/strict";
import { costSettings, costWindow, dailyCosts, summarize } from "../../src/monitoring/cost.ts";

test("the cost window evaluates the day two days back against the preceding lookback days", () => {
  assert.deepEqual(costWindow(new Date("2026-03-03T23:30:00Z"), 14), { target: "2026-03-01", from: "2026-02-15", to: "2026-03-01" });
  assert.throws(() => costWindow(new Date(), 0));
});

test("daily costs locate columns by name, filter currency and accept both usage date forms", () => {
  const page = { properties: {
    columns: [{ name: "Currency" }, { name: "UsageDate" }, { name: "Cost" }],
    rows: [["eur", 20260301, 1.5], ["EUR", "2026-03-01T00:00:00", 2], ["USD", 20260301, 99], ["EUR", 20260228, 3]],
  } };
  assert.deepEqual([...dailyCosts(page, "EUR")], [["2026-03-01", 3.5], ["2026-02-28", 3]]);
  assert.throws(() => dailyCosts({ properties: { columns: [{ name: "Cost" }], rows: [] } }, "EUR"), /lacks/);
  assert.throws(() => dailyCosts({}, "EUR"), /no columns/);
  assert.throws(() => dailyCosts({ properties: { columns: page.properties.columns, rows: [["EUR", 20260301, "n/a"]] } }, "EUR"), /non-numeric/);
  assert.throws(() => dailyCosts({ properties: { columns: page.properties.columns, rows: [["EUR", "March", 1]] } }, "EUR"), /usage date/);
});

test("the summary averages only baseline days present before the target", () => {
  const window = { target: "2026-03-01", from: "2026-02-15" };
  const totals = new Map([["2026-03-01", 10.004], ["2026-02-28", 2], ["2026-02-20", 4], ["2026-02-14", 100]]);
  assert.deepEqual(summarize(totals, window, "EUR"), { day: "2026-03-01", currency: "EUR", amount: 10, baseline: 3, baselineDays: 2 });
  assert.deepEqual(summarize(new Map(), window, "EUR"), { day: "2026-03-01", currency: "EUR", amount: 0, baseline: 0, baselineDays: 0 });
});

test("cost settings require a resource-group scope, an ISO currency and a bounded lookback", () => {
  const scope = "/subscriptions/fa68ebb3-c4c4-4b3f-8c91-cbef4c119d77/resourceGroups/rg-procurement-test-synthetic";
  assert.deepEqual(costSettings({ COST_SCOPE: scope, COST_CURRENCY: "eur" }), { scope, currency: "EUR", lookbackDays: 14 });
  assert.throws(() => costSettings({ COST_SCOPE: "/subscriptions/fa68ebb3-c4c4-4b3f-8c91-cbef4c119d77", COST_CURRENCY: "EUR" }), /resource group/);
  assert.throws(() => costSettings({ COST_SCOPE: scope, COST_CURRENCY: "EURO" }), /ISO 4217/);
  assert.throws(() => costSettings({ COST_SCOPE: scope, COST_CURRENCY: "EUR", COST_LOOKBACK_DAYS: "61" }), /between 1 and 60/);
});
