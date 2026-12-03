import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { calculateOutcomes, syntheticOutcomes } from "../../src/officer-workspace/outcomes.ts";

test("hand-calculated outcome populations, denominators and missing evidence", () => {
  const report = calculateOutcomes(syntheticOutcomes());
  const open = report.outcomes["open-procedure"]["buyer-north"];
  const call = report.outcomes["competitive-call-off"]["buyer-south"];
  assert.deepEqual(open.competition, {
    applicable: 4, unknownApplicability: 0, bidderCounts: [3, 0, 1, 2],
    submittedBidders: 6, exactlyOne: 1, zeroBids: 1, exactlyOneFraction: "1/4",
    sme: { yes: 1, no: 4, unknown: 1, knownBidCases: 1, unknownCases: 0,
      participationFraction: "1/4", knownBidderShare: "1/5" },
  });
  assert.deepEqual(call.competition.sme, { yes: 0, no: 1, unknown: 1, knownBidCases: 0,
    unknownCases: 1, participationFraction: "unknown", knownBidderShare: "0/1" });
  assert.deepEqual(open.disputes, { applicable: 4, unknownApplicability: 0, applications: 2,
    per100: 50, pending: 1, resolved: 1, upheld: 0, unmatched: 0, upheldFraction: "0/1" });
  assert.equal(call.disputes.upheldFraction, "not-applicable");
  assert.deepEqual(call.agent, { recommendations: 1, finalized: 1, changed: 0,
    pending: 0, missing: 0, changedFraction: "0/1" });
  assert.deepEqual([call.competition.applicable, call.competition.bidderCounts, call.competition.exactlyOneFraction], [1, [2], "0/1"]);
  assert.deepEqual(open.agent, { recommendations: 4, finalized: 3, changed: 1,
    pending: 1, missing: 0, changedFraction: "1/3" });
  assert.deepEqual(report.effort, {
    buyer: { applicable: 5, reported: 4, missing: 1, coverage: "4/5", missingValue: "not-reported-not-zero" },
    supplier: { population: "separate-effort-fixture-OPEN-SYN-001", started: 2, submitted: 1, notSubmitted: 1, reported: 1, missing: 1,
      coverage: "1/2", missingValue: "not-reported-not-zero" },
  });
  assert.equal(report.population.id, "SYN-OUTCOME-001-POP-1");
});

test("guardrail classifications, provenance and zero breaches do not imply compliance", () => {
  const report = calculateOutcomes(syntheticOutcomes());
  const g = report.guardrails;
  assert.deepEqual(g.checks["equal-treatment"], { applicable: 5, unknownApplicability: 0,
    resultsReturned: 5, passes: 4, breaches: 1, inconclusive: 0, missingEvidence: 0,
    notPerformed: 0, coverage: "5/5", complianceAssessment: "unknown" });
  assert.deepEqual(g.checks["restricted-access-disclosure"], { applicable: 5, unknownApplicability: 0,
    resultsReturned: 3, passes: 2, breaches: 0, inconclusive: 1, missingEvidence: 1,
    notPerformed: 1, coverage: "3/5", complianceAssessment: "unknown" });
  assert.deepEqual(g.audit, { applicable: 5, complete: 2, missing: 1, notPerformed: 1, failed: 1 });
  assert.deepEqual(g.incidents, { suspected: 1, confirmed: 1,
    suspectedIds: ["INC-SYN-SUS-001"], confirmedIds: ["INC-SYN-CONF-001"] });
  assert.deepEqual(g.byContext["competitive-call-off"]["buyer-south"].incidents,
    { suspected: 0, confirmed: 1, suspectedIds: [], confirmedIds: ["INC-SYN-CONF-001"] });
  assert.deepEqual(g.byContext["open-procedure"]["buyer-north"].audit,
    { applicable: 4, complete: 2, missing: 1, notPerformed: 1, failed: 0 });
  assert.equal(report.provenance.observations.checks.find((c) => c.id === "GUARD-ACCESS-003").result, "inconclusive");
  assert.equal(report.provenance.observations.bids.find((b) => b.id === "BID-CALL-001-B").sme, "unknown");
  assert.equal(report.provenance.observations.recommendations.find((r) => r.id === "AGENT-REC-OPEN-001-B").outcome, "pending");
  assert.equal(report.provenance.events.length, 56);
  assert.ok(report.provenance.events.every((e) => e.source && e.version && e.occurredAt && e.recordedAt));
});

test("unknown applicability and missing outcomes stay visible", () => {
  const data = syntheticOutcomes();
  data.cases[0].competitive = null;
  data.cases[0].challengeable = null;
  data.recommendations[0].outcome = "missing";
  data.checks[0].applicable = null;
  data.reviews.push({ ...data.reviews[0], id: "UNMATCHED", caseId: "UNKNOWN-CASE" });
  const report = calculateOutcomes(data);
  const group = report.outcomes["open-procedure"]["buyer-north"];
  assert.equal(group.competition.unknownApplicability, 1);
  assert.equal(group.disputes.unknownApplicability, 1);
  assert.equal(group.agent.missing, 1);
  assert.equal(group.agent.changedFraction, "0/2");
  assert.equal(group.competition.exactlyOneFraction, "unknown");
  assert.equal(group.competition.sme.participationFraction, "unknown");
  assert.equal(group.disputes.per100, null);
  assert.equal(report.guardrails.checks["equal-treatment"].unknownApplicability, 1);
  assert.equal(report.guardrails.checks["equal-treatment"].coverage, "4/4");
  assert.equal(report.unmatchedApplications, 1);
});

test("HTTP surface restricts roles and avoids exposing source events in ordinary views", async () => {
  const server = spawn(process.execPath, ["src/officer-workspace/server.ts"], {
    cwd: new URL("../..", import.meta.url), env: { ...process.env, PORT: "0", CASE_DB: ":memory:" },
    stdio: ["ignore", "pipe", "pipe"],
  });
  try {
    const [chunk] = await once(server.stdout, "data");
    const base = `http://127.0.0.1:${JSON.parse(chunk.toString()).port}`;
    const get = (path, identity) => fetch(base + path, { headers: identity ? { cookie: `mock_session=${identity}` } : {} });
    assert.equal((await get("/reporting/outcomes")).status, 401);
    assert.equal((await get("/reporting/outcomes", "supplier-case-001")).status, 403);
    assert.equal((await get("/reporting/outcomes", "ops-kpi-reader-001")).status, 403);
    assert.equal((await get("/reporting/outcomes/audit", "programme-owner")).status, 403);
    const ordinary = await get("/reporting/outcomes", "programme-owner");
    assert.equal(ordinary.status, 200);
    assert.equal(ordinary.headers.get("cache-control"), "no-store");
    const text = await ordinary.text();
    assert.doesNotMatch(text, /BID-OPEN|source_event_ids|provenance|bid content/i);
    assert.equal(JSON.parse(text).guardrails.checks["restricted-access-disclosure"].complianceAssessment, "unknown");
    const audit = await get("/reporting/outcomes/audit", "assurance-owner");
    assert.equal(audit.status, 200);
    assert.ok((await audit.json()).provenance.events.some((e) => e.id === "INC-SYN-SUS-001"));
    assert.equal((await get("/reporting/outcomes?as_of=bad", "programme-owner")).status, 400);
    assert.equal((await get("/reporting/outcomes?as_of=2025-01-01T00:00:00Z", "programme-owner")).status, 400);
    assert.equal((await get("/reporting/outcomes?as_of=2027-01-01T00:00:00Z", "programme-owner")).status, 400);
    assert.equal((await get("/reporting/outcomes/audit?as_of=2027-01-01T00:00:00Z", "assurance-owner")).status, 400);
    assert.equal((await get("/reporting/outcomes?as_of=2026-03-01T02:00:00%2B02:00", "programme-owner")).status, 200);
  } finally {
    server.kill();
    await once(server, "close");
  }
});
