import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { calculateOutcomes } from "../../src/officer-workspace/outcomes.ts";
import { recordedReportingFixture } from "./fixtures/recorded-reporting.mjs";

test("outcomes report observations without inventing a complete competition or compliance assessment", () => {
  const { db, evidence } = recordedReportingFixture();
  try {
    const report = calculateOutcomes(evidence());
    const competition = report.outcomes["open-procedure"]["unknown-buyer-context"].competition;
    assert.deepEqual([competition.applicable, competition.observedAcceptedBidders, competition.sme.observedYes], [2, 1, 1]);
    assert.equal(competition.exactlyOne, "unknown");
    assert.equal(competition.zeroBids, "unknown");
    assert.equal(competition.sme.participationFraction, "unknown");
    assert.equal(competition.coverage, "unknown");
    assert.deepEqual(report.effort.buyer,
      { applicable: 3, reported: 1, missing: 2, coverage: "1/3", missingValue: "not-reported-not-zero" });
    assert.deepEqual([report.effort.supplier.started, report.effort.supplier.submitted,
      report.effort.supplier.notSubmitted, report.effort.supplier.reported, report.effort.supplier.missing],
    [2, 1, 1, 1, 1]);
    assert.equal(report.guardrails.checks["restricted-access-disclosure"].complianceAssessment, "unknown");
    assert.equal(report.guardrails.incidents.recorded, "unknown");
    assert.equal(report.guardrails.incidents.confirmed, "unknown");
    assert.doesNotMatch(JSON.stringify(report), /private bid/);
    const selected = calculateOutcomes(evidence(["CASE-100"]));
    assert.deepEqual(selected.provenance.units.map((unit) => unit.case), ["CASE-100"]);
    assert.doesNotMatch(JSON.stringify(selected), /CASE-200/);
  } finally { db.close(); }
});

test("review applications use dated latest events and declared coverage, not fabricated zeros", () => {
  const { db, evidence } = recordedReportingFixture();
  try {
    const disputes = (asOf) => calculateOutcomes(evidence(["CASE-100"], asOf))
      .outcomes["open-procedure"]["unknown-buyer-context"].disputes;
    const before = disputes("2026-01-05T00:00:00Z");
    assert.deepEqual([before.applications, before.pending, before.resolved], [1, 1, 0]);
    const invalidated = disputes("2026-01-07T00:00:00Z");
    assert.equal(invalidated.observedResolved, 1);
    assert.equal(invalidated.applications, "unknown");
    const reconfirmed = disputes("2026-01-09T00:00:00Z");
    assert.deepEqual([reconfirmed.applications, reconfirmed.resolved, reconfirmed.upheld], [1, 1, 1]);
    const combined = calculateOutcomes(evidence(["CASE-100", "CASE-200"]))
      .outcomes["open-procedure"]["unknown-buyer-context"].disputes;
    assert.equal(combined.observedApplications, 1);
    assert.equal(combined.applications, "unknown");
  } finally { db.close(); }
});

test("ordinary outcome views exclude audit provenance and keep historical and synthetic context explicit", async () => {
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
    const get = (path, identity) => fetch(base + path, { headers: identity ? { cookie: `mock_session=${identity}` } : {} });
    assert.equal((await get("/reporting/outcomes")).status, 401);
    assert.equal((await get("/reporting/outcomes", "supplier-case-001")).status, 403);
    assert.equal((await get("/reporting/outcomes", "ops-kpi-reader-001")).status, 403);
    assert.equal((await get("/reporting/outcomes/audit", "programme-owner")).status, 403);
    assert.equal((await get("/reporting/views/outcomes/OUTCOME-001/kpi-view", "programme-owner")).status, 404);
    const ordinary = await get("/reporting/outcomes", "programme-owner");
    assert.equal(ordinary.status, 200);
    assert.equal(ordinary.headers.get("cache-control"), "no-store");
    const body = await ordinary.json();
    assert.equal(body.provenance, undefined);
    assert.equal(body.guardrails.checks["restricted-access-disclosure"].complianceAssessment, "unknown");
    assert.match(body.provenanceNote, /Synthetic\/test workspace/);
    const audit = await get("/reporting/outcomes/audit", "assurance-owner");
    assert.equal(audit.status, 200);
    assert.ok(Array.isArray((await audit.json()).provenance.units));
    assert.equal((await get("/reporting/outcomes?as_of=bad", "programme-owner")).status, 400);
    const past = await get("/reporting/outcomes?case=KPI002-OPEN-A&as_of=2025-01-01T00:00:00Z", "programme-owner");
    assert.equal(past.status, 200);
    assert.equal((await past.json()).population.cases, 0);
    assert.equal((await get("/reporting/outcomes?as_of=2999-01-01T00:00:00Z", "programme-owner")).status, 400);
  } finally {
    if (server.exitCode === null && server.signalCode === null) {
      const closed = once(server, "close");
      server.kill();
      await closed;
    }
  }
});
