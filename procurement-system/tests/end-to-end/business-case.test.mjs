import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { calculateBusinessCase, syntheticBusinessCase } from "../../src/officer-workspace/business-case.ts";

test("fictional A: separately reported effort, comparison, finance and unweighted assumptions", () => {
  const report = calculateBusinessCase(syntheticBusinessCase("VALUE-001"));
  assert.equal(report.workflow, "published-tender");
  assert.equal(report.buyerContext, "municipal-A");
  assert.deepEqual(report.buyerEffort, { reportedActiveHours: 10, reported: 1, applicable: 2, missing: 1, coveragePercent: 50 });
  assert.deepEqual(report.supplierEffort, { reportedActiveHours: 3, reported: 1, applicableStartedResponses: 2, missing: 1, coveragePercent: 50, submitted: 1, unsubmitted: 1 });
  assert.deepEqual(report.comparison, { agentCaseHours: 10, noAgentCaseHours: 14, differenceHours: 4, comparator: "comparable post-reform without agents", classification: "descriptive capacity, not cash", attribution: "not established" });
  // A comparator exists, so attribution is "not established" (contract VALUE-001); returns stay unknown.
  assert.deepEqual(report.finance, { currency: "EUR", evidencedGovernmentSpendingAvoided: 100, incrementalProgrammeCost: 250, supplierEffortInGovernmentReturn: false, freedHoursAutomaticallyCash: false, agentAttribution: "not established", roi: "unknown", payback: "unknown", npv: "unknown" });
  assert.deepEqual(report.planning, { effortPercentages: [20, 35, 50], adoptionYears: [3, 5, 7], classification: "unweighted illustrative assumptions", forecastOrExpectedReturn: false, freedHours: null });
  assert.deepEqual(report.provenance.records.map((r) => r.id), ["VALUE-001-BUYER-10H", "VALUE-001-SUPPLIER-3H", "VALUE-001-COMPARATOR-14H", "VALUE-001-BUDGET-100EUR", "VALUE-001-COST-250EUR"]);
  assert.ok(report.provenance.records.every((r) => r.source && r.version && r.recordedAt && r.evidenceRef));
  assert.equal(report.provenance.records[2].caseId, "VALUE-001-NO-AGENT-CASE-1");
  assert.deepEqual(report.provenance.responses.map((r) => [r.submitted, r.effortId]), [[true, "VALUE-001-SUPPLIER-3H"], [false, null]]);
  assert.deepEqual(report.provenance.missing, { buyerReports: 1, supplierReports: 1, comparator: false, programmeCost: false, cashSavings: false });
});

test("fictional B: missing financial evidence and comparator are unknown, prices are not forecast", () => {
  const report = calculateBusinessCase(syntheticBusinessCase("VALUE-002"));
  assert.equal(report.buyerContext, "municipal-B");
  assert.deepEqual(report.buyerEffort, { reportedActiveHours: 8, reported: 1, applicable: 2, missing: 1, coveragePercent: 50 });
  assert.deepEqual(report.supplierEffort, { reportedActiveHours: 2, reported: 1, applicableStartedResponses: 2, missing: 1, coveragePercent: 50, submitted: 1, unsubmitted: 1 });
  assert.deepEqual(report.comparison, { agentCaseHours: "unknown", noAgentCaseHours: "unknown", differenceHours: "unknown", comparator: "unknown", classification: "descriptive capacity, not cash", attribution: "unknown" });
  assert.deepEqual(report.finance, { currency: "EUR", evidencedGovernmentSpendingAvoided: "unknown", incrementalProgrammeCost: "unknown", supplierEffortInGovernmentReturn: false, freedHoursAutomaticallyCash: false, agentAttribution: "unknown", roi: "unknown", payback: "unknown", npv: "unknown" });
  assert.deepEqual(report.priceAnalysis, { currency: "EUR", recordedPrices: [1000, 900], comparableQuantityAndQuality: "unknown", forecastPurchasePriceSavingsAsBenefit: false, attributablePriceSaving: "unknown" });
  assert.deepEqual(report.planning.freedHours, { hours: 4, classification: "illustrative assumption", automaticallyCountedAsCash: false });
  assert.deepEqual(report.provenance.records.map((r) => r.id), ["VALUE-002-BUYER-8H", "VALUE-002-SUPPLIER-2H", "VALUE-002-PRICE-1000EUR", "VALUE-002-PRICE-900EUR"]);
  assert.deepEqual(report.provenance.missing, { buyerReports: 1, supplierReports: 1, comparator: true, programmeCost: true, cashSavings: true });
});

test("incompatible comparators and missing reports never become zero or a return", () => {
  const fixture = syntheticBusinessCase("VALUE-001");
  fixture.comparator.buyerContext = "other";
  fixture.cases[0].effort = null;
  fixture.cases[1].effort = null;
  fixture.responses[0].effort.hours = 0;
  const report = calculateBusinessCase(fixture);
  assert.deepEqual(report.buyerEffort, { reportedActiveHours: "unknown", reported: 0, applicable: 2, missing: 2, coveragePercent: 0 });
  assert.equal(report.supplierEffort.reportedActiveHours, 0);
  assert.equal(report.supplierEffort.reported, 1);
  assert.equal(report.comparison.comparator, "unknown");
  assert.equal(report.comparison.differenceHours, "unknown");
  assert.equal(report.finance.roi, "unknown");
  assert.equal(report.provenance.missing.comparator, true);
});

test("comparison requires each matching context dimension and a no-agent post-reform case", () => {
  for (const [field, value] of [["workflow", "other"], ["buyerContext", "other"], ["valueBand", "other"],
    ["period", "other"], ["reform", "pre-reform"], ["agentUse", "agent"], ["agentCaseId", "missing"]]) {
    const data = syntheticBusinessCase("VALUE-001");
    data.comparator[field] = value;
    const report = calculateBusinessCase(data);
    assert.equal(report.comparison.comparator, "unknown", field);
    assert.equal(report.comparison.differenceHours, "unknown", field);
  }
  const data = syntheticBusinessCase("VALUE-001");
  data.cases = [];
  data.responses = [];
  data.cash = null;
  data.cost = null;
  const report = calculateBusinessCase(data);
  assert.equal(report.buyerEffort.coveragePercent, "unknown");
  assert.equal(report.supplierEffort.coveragePercent, "unknown");
  assert.equal(report.finance.evidencedGovernmentSpendingAvoided, "unknown");
  assert.equal(report.finance.incrementalProgrammeCost, "unknown");
  assert.equal(report.finance.agentAttribution, "unknown");
});

test("restricted read-only HTTP views and audit provenance", async () => {
  const server = spawn(process.execPath, ["src/officer-workspace/server.ts"], {
    cwd: new URL("../..", import.meta.url), env: { ...process.env, PORT: "0", CASE_DB: ":memory:" }, stdio: ["ignore", "pipe", "pipe"],
  });
  try {
    const [chunk] = await once(server.stdout, "data");
    const base = `http://127.0.0.1:${JSON.parse(chunk.toString()).port}`;
    const get = (path, identity, method = "GET") => fetch(base + path, { method, headers: identity ? { cookie: `mock_session=${identity}` } : {} });
    const path = "/reporting/business-case/VALUE-001";
    assert.equal((await get(path)).status, 401);
    assert.equal((await get(path, "supplier-case-001")).status, 403);
    assert.equal((await get(path, "ops-kpi-reader-001")).status, 403);
    assert.equal((await get(path + "/audit", "programme-owner")).status, 403);
    assert.equal((await get(path, "programme-owner", "POST")).status, 405);
    const response = await get(path, "programme-owner");
    assert.equal(response.status, 200);
    assert.equal(response.headers.get("cache-control"), "no-store");
    const body = await response.json();
    assert.equal(body.buyerEffort.reportedActiveHours, 10);
    assert.equal(body.provenance, undefined);
    const audit = await get(path + "/audit", "assurance-owner");
    assert.equal(audit.status, 200);
    assert.equal((await audit.json()).provenance.records[0].id, "VALUE-001-BUYER-10H");
    assert.equal((await get(path + "?as_of=bad", "programme-owner")).status, 400);
    assert.equal((await get(path + "?as_of=2027-01-01T00:00:00Z", "programme-owner")).status, 400);
    assert.equal((await get(path + "?as_of=2026-03-01T02:00:00%2B02:00", "programme-owner")).status, 200);
    const b = await get("/reporting/business-case/VALUE-002", "programme-owner");
    assert.equal((await b.json()).finance.roi, "unknown");
  } finally {
    server.kill();
    await once(server, "close");
  }
});
