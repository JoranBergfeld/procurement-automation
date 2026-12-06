import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { calculateBusinessCase } from "../../src/officer-workspace/business-case.ts";
import { recordedReportingFixture } from "./fixtures/recorded-reporting.mjs";

test("business cases group declared buyer and supplier effort and keep missing evidence unknown", () => {
  const { db, evidence } = recordedReportingFixture();
  try {
    const report = calculateBusinessCase(evidence());
    const open = report.classes.find((group) => group.workflow === "open-procedure");
    const below = report.classes.find((group) => group.workflow === "below-threshold");
    assert.deepEqual(open.buyerEffort, { reportedActiveHours: 10, measuredHours: 8, estimatedHours: 2,
      reported: 1, missing: 1, coveragePercent: 50, applicable: 2 });
    assert.deepEqual(open.supplierEffort, { reportedActiveHours: 3, measuredHours: 3, estimatedHours: 0,
      reported: 1, missing: 1, coveragePercent: 50, applicableStartedResponses: 2, submitted: 1, unsubmitted: 1 });
    assert.equal(below.buyerEffort.reportedActiveHours, "unknown");
    assert.equal(below.supplierEffort.coveragePercent, "unknown");
    assert.equal(report.comparison.comparator, "unknown");
    assert.equal(report.comparison.differenceHours, "unknown");
    assert.equal(report.finance.evidencedGovernmentSpendingAvoided, "unknown");
    assert.equal(report.finance.incrementalProgrammeCost, "unknown");
    assert.equal(report.finance.roi, "unknown");
    assert.equal(report.finance.supplierEffortInGovernmentReturn, false);
    assert.equal(report.priceAnalysis.attributablePriceSaving, "unknown");
    assert.equal(report.planning.classification, "not-configured");
    assert.deepEqual(report.provenance.missing, { buyerReports: 2, supplierReports: 1,
      comparator: true, programmeCost: true, cashSavings: true });
    assert.doesNotMatch(JSON.stringify(report), /private bid/);
  } finally { db.close(); }
});

test("partial reports are not observations, while an explicitly completed zero remains zero", () => {
  const { db, evidence } = recordedReportingFixture();
  try {
    const earlier = calculateBusinessCase(evidence(["CASE-100"], "2026-01-03T12:00:00Z"));
    assert.equal(earlier.classes[0].buyerEffort.reportedActiveHours, "unknown");
    assert.equal(earlier.classes[0].buyerEffort.missing, 1);
    db.prepare("DELETE FROM effort_reports WHERE id = 'buyer-estimate'").run();
    db.prepare("UPDATE effort_reports SET hours = 0 WHERE id = 'buyer-measured'").run();
    const after = calculateBusinessCase(evidence(["CASE-100"]));
    assert.equal(after.classes[0].buyerEffort.reportedActiveHours, 0);
    assert.equal(after.classes[0].buyerEffort.reported, 1);
    assert.equal(after.finance.roi, "unknown");
    assert.doesNotMatch(JSON.stringify(after), /CASE-200/);
  } finally { db.close(); }
});

test("business-case HTTP routes enforce separate audit access and do not invent missing datasets", async () => {
  const server = spawn(process.execPath, ["src/officer-workspace/server.ts"], {
    cwd: new URL("../..", import.meta.url),
    env: { ...process.env, PORT: "0", CASE_DB: ":memory:", WORKSPACE_PROFILE: "test" },
    stdio: ["ignore", "pipe", "pipe"],
  });
  try {
    const [chunk] = await Promise.race([
      once(server.stdout, "data"),
      once(server, "exit").then(([code]) => { throw new Error(`Workspace exited before startup: ${code}`); }),
    ]);
    const base = `http://127.0.0.1:${JSON.parse(chunk.toString()).port}`;
    const get = (path, identity, method = "GET") => fetch(base + path, {
      method, headers: identity ? { cookie: `mock_session=${identity}` } : {},
    });
    const path = "/reporting/business-case?case=KPI002-OPEN-A";
    assert.equal((await get(path)).status, 401);
    assert.equal((await get(path, "supplier-case-001")).status, 403);
    assert.equal((await get(path, "ops-kpi-reader-001")).status, 403);
    assert.equal((await get("/reporting/business-case/audit?case=KPI002-OPEN-A", "programme-owner")).status, 403);
    assert.equal((await get(path, "programme-owner", "POST")).status, 405);
    const response = await get(path, "programme-owner");
    assert.equal(response.status, 200);
    assert.equal(response.headers.get("cache-control"), "no-store");
    const body = await response.json();
    assert.equal(body.classes[0].buyerEffort.reportedActiveHours, 1.5);
    assert.equal(body.provenance, undefined);
    assert.equal(body.finance.roi, "unknown");
    const audit = await get("/reporting/business-case/audit?case=KPI002-OPEN-A", "assurance-owner");
    assert.equal(audit.status, 200);
    assert.ok((await audit.json()).provenance.records.some((record) => record.caseId === "KPI002-OPEN-A"));
    assert.equal((await get("/reporting/business-case/VALUE-001", "programme-owner")).status, 404);
    assert.equal((await get("/reporting/views/business-case/VALUE-001/kpi-view", "programme-owner")).status, 404);
    assert.equal((await get(path + "&as_of=bad", "programme-owner")).status, 400);
    assert.equal((await get(path + "&as_of=2999-01-01T00:00:00Z", "programme-owner")).status, 400);
  } finally {
    if (server.exitCode === null && server.signalCode === null) {
      const closed = once(server, "close");
      server.kill();
      await closed;
    }
  }
});
