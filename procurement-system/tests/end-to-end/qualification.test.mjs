import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { randomUUID } from "node:crypto";
import { rmSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { createServer } from "node:http";
import { initQualification, handleQualification } from "../../src/officer-workspace/qualification.ts";

test("qualification actions use explicit assignments and respect revocation", async () => {
  const db = new DatabaseSync(":memory:");
  initQualification(db);
  const insert = db.prepare("INSERT INTO qualification_assignments VALUES (?, ?, 'active')");
  for (const [user, action] of [["reader", "read"], ["decider", "read"], ["decider", "decide"],
    ["administrator", "read"], ["administrator", "override"]]) insert.run(user, action);
  const id = randomUUID();
  db.prepare("INSERT INTO qualification_runs VALUES (?, ?, ?, ?, ?)")
    .run(id, "author", new Date().toISOString(), "{}", "{}");
  const server = createServer(async (req, res) => {
    if (!await handleQualification(db, req, res, String(req.headers["x-test-user"]), req.url)) res.writeHead(404).end();
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const base = `http://127.0.0.1:${server.address().port}/reporting/qualification`;
  const call = (path, user, decision) => fetch(base + path, {
    method: decision ? "POST" : "GET",
    headers: { "x-test-user": user, ...(decision ? { "content-type": "application/json" } : {}) },
    body: decision ? JSON.stringify({ decision, reason: "reviewed" }) : undefined,
  });
  try {
    assert.equal((await call("", "reader")).status, 200);
    assert.equal((await call(`/${id}/decision`, "reader", "accept")).status, 403);
    assert.equal((await call(`/${id}/decision`, "decider", "override")).status, 403);
    assert.equal((await call(`/${id}/decision`, "decider", "accept")).status, 201);
    assert.equal((await call(`/${id}/decision`, "administrator", "override")).status, 201);
    db.prepare("UPDATE qualification_assignments SET status = 'revoked' WHERE identity = 'administrator'").run();
    initQualification(db);
    assert.equal((await call("", "administrator")).status, 403);
  } finally {
    await new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
    db.close();
  }
});

test("qualification retains attempts, flags shortfalls and never treats assertions as independent evidence", async () => {
  const db = `qualification-test-${randomUUID()}.sqlite`;
  const start = () => spawn(process.execPath, ["src/officer-workspace/server.ts"], {
    cwd: new URL("../..", import.meta.url), env: { ...process.env, PORT: "0", CASE_DB: db }, stdio: ["ignore", "pipe", "pipe"],
  });
  let server = start();
  try {
    const [chunk] = await once(server.stdout, "data");
    const base = `http://127.0.0.1:${JSON.parse(chunk.toString()).port}`;
    const request = (path, actor, method = "GET", data) => fetch(base + path, {
      method, headers: { ...(actor ? { cookie: `mock_session=${actor}` } : {}), "content-type": "application/json" },
      ...(data === undefined ? {} : { body: JSON.stringify(data) }),
    });
    const root = "/reporting/qualification";
    assert.equal((await request(root)).status, 401);
    assert.equal((await request(root, "supplier-case-001")).status, 403);
    const cases = Array.from({ length: 5 }, (_, i) => ({ id: `c${i}`, group: "ordinary", seriousRisk: "legal-risk" }));
    const attempts = cases.flatMap((c, i) => ["scripted", "synthetic"].map((path) => ({
      caseId: c.id, path, contractHash: "a".repeat(64), outcome: i === 0 ? "incorrect" : "correct",
      independentCompletion: i !== 0, deterministic: "pass", qualitative: "inconclusive",
      evidenceRef: `self-reported:${c.id}:${path}`, seconds: 2, costUsd: 0.1,
    })));
    const input = { agentVersion: "agent-v2", modelVersion: "model-v2", scenarioSet: "set-v1",
      evaluator: "eval-v1", environment: "env-v1", tool: "tool-v1", policy: "policy-v1", cases, attempts };
    assert.equal((await request(root, "programme-owner", "POST", input)).status, 403);
    assert.equal((await request(root, "assurance-owner", "POST", { ...input, cases: [...cases, cases[0]] })).status, 400);
    const created = await request(root, "assurance-owner", "POST", { ...input, qualified: true, status: "qualified", id: "fake" });
    assert.equal(created.status, 201);
    const report = await created.json();
    assert.equal(report.status, "flagged");
    assert.equal(report.qualified, false);
    assert.equal(report.groups[0].paths[0].applicable, 5);
    assert.equal(report.groups[0].paths[0].correct, 4);
    assert.equal(report.groups[0].paths[0].correctPercent, 80);
    assert.equal(report.groups[0].paths[0].seconds, 10);
    assert.equal(report.groups[0].paths[0].costUsd, 0.5);
    assert.equal(report.seriousRisks[0].distinctCases, 5);
    assert.ok(report.gaps.some((gap) => gap.includes("independent")));
    assert.ok(report.gaps.some((gap) => gap.includes("approved")));
    const id = report.id;
    assert.equal((await request(`${root}/${id}/decision`, "ops-admin-001", "POST", { decision: "override", reason: "" })).status, 400);
    assert.equal((await request(`${root}/${id}/decision`, "programme-owner", "POST", { decision: "override", reason: "urgent" })).status, 403);
    assert.equal((await request(`${root}/${id}/decision`, "programme-owner", "POST", { decision: "accept", reason: "reviewed" })).status, 201);
    assert.equal((await request(`${root}/${id}/decision`, "ops-admin-001", "POST", { decision: "override", reason: "urgent" })).status, 201);
    const read = await (await request(`${root}/${id}`, "programme-owner")).json();
    assert.equal(read.qualified, false);
    assert.equal(read.status, "flagged");
    assert.equal(read.decisions.length, 2);
    assert.equal(read.decisions[1].actor, "ops-admin-001");
    assert.equal(read.guardrailsWaived, false);
    assert.equal(read.attempts.length, 10);
    assert.ok(read.attempts.every((attempt) => attempt.attemptId && attempt.recordedAt));
    assert.notEqual(read.id, "fake");
    server.kill();
    await once(server, "close");
    const storedDb = new DatabaseSync(new URL(`../../${db}`, import.meta.url).pathname);
    const saved = storedDb.prepare("SELECT report FROM qualification_runs WHERE id = ?").get(id);
    const legacy = JSON.parse(saved.report);
    for (const section of [...legacy.groups, ...legacy.seriousRisks]) {
      for (const path of section.paths) {
        path.independent = path.claimedIndependentCompletion;
        path.independentPercent = path.claimedIndependentCompletionPercent;
        delete path.claimedIndependentCompletion;
        delete path.claimedIndependentCompletionPercent;
        delete path.verifiedIndependentCompletion;
        delete path.verifiedIndependentCompletionPercent;
      }
    }
    storedDb.prepare("UPDATE qualification_runs SET report = ? WHERE id = ?").run(JSON.stringify(legacy), id);
    storedDb.close();
    server = start();
    const [restarted] = await once(server.stdout, "data");
    const restartBase = `http://127.0.0.1:${JSON.parse(restarted.toString()).port}`;
    const restored = await (await fetch(`${restartBase}${root}/${id}`, { headers: { cookie: "mock_session=assurance-owner" } })).json();
    assert.equal(restored.attempts.length, 10);
    assert.equal(restored.decisions.length, 2);
    assert.equal(restored.qualified, false);
    assert.equal(restored.groups[0].paths[0].claimedIndependentCompletion, 4);
    assert.equal(restored.groups[0].paths[0].verifiedIndependentCompletion, null);
    assert.equal(restored.groups[0].paths[0].independent, undefined);
  } finally {
    server.kill();
    await once(server, "close");
    rmSync(new URL(`../../${db}`, import.meta.url), { force: true });
  }
});

test("apparently complete synthetic assertions remain inconclusive and expose version and coverage gaps", async () => {
  const { buildQualificationReport } = await import("../../src/officer-workspace/qualification.ts");
  const cases = Array.from({ length: 4 }, (_, i) => ({ id: `c${i}`, group: "ordinary", seriousRisk: "risk" }));
  const attempts = cases.flatMap((c) => ["scripted", "synthetic"].map((path) => ({
    caseId: c.id, path, contractHash: (path === "scripted" ? "a" : "b").repeat(64), outcome: "correct",
    independentCompletion: true, deterministic: "pass", qualitative: "pass", evidenceRef: "unverified",
    seconds: 1, costUsd: 0,
  })));
  const report = buildQualificationReport({ agentVersion: "v", modelVersion: "m", scenarioSet: "s",
    evaluator: "e", environment: "env", tool: "t", policy: "p", cases, attempts });
  assert.equal(report.status, "inconclusive");
  assert.equal(report.qualified, false);
  for (const path of report.groups[0].paths) {
    assert.equal(path.claimedIndependentCompletion, 4);
    assert.equal(path.claimedIndependentCompletionPercent, 100);
    assert.equal(path.verifiedIndependentCompletion, null);
    assert.equal(path.verifiedIndependentCompletionPercent, null);
    assert.equal(path.independent, undefined);
    assert.equal(path.independentPercent, undefined);
  }
  assert.equal(report.seriousRisks[0].paths[0].verifiedIndependentCompletion, null);
  assert.ok(report.gaps.some((gap) => gap.includes("fewer than five")));
  assert.ok(report.gaps.some((gap) => gap.includes("same exact contract hash")));
  assert.ok(report.gaps.some((gap) => gap.includes("model judge")));
});

test("missing paths and measurements are inconclusive, and repeated attempts cannot hide failure", async () => {
  const { buildQualificationReport } = await import("../../src/officer-workspace/qualification.ts");
  const cases = Array.from({ length: 5 }, (_, i) => ({ id: `c${i}`, group: "ordinary", seriousRisk: null }));
  const base = { caseId: "c0", path: "scripted", contractHash: "b".repeat(64), independentCompletion: true,
    deterministic: "pass", qualitative: "inconclusive", evidenceRef: "unverified", seconds: null, costUsd: null };
  const report = buildQualificationReport({ agentVersion: "v", modelVersion: "m", scenarioSet: "s",
    evaluator: "e", environment: "env", tool: "t", policy: "p", cases,
    attempts: [{ ...base, outcome: "incorrect" }, { ...base, outcome: "correct" }] });
  assert.equal(report.status, "flagged");
  assert.equal(report.groups[0].paths[0].correct, 0);
  assert.equal(report.groups[0].paths[0].missing, 4);
  assert.equal(report.groups[0].paths[0].seconds, null);
  assert.equal(report.groups[0].paths[1].missing, 5);
  assert.equal(report.qualified, false);
});

// A content-free held-out-report/v1 document as published by the oracle's held-out runner.
function protectedResults(overrides = {}, group = {}) {
  const entry = { group: "case-creation-and-requirements-approval", visible_cases: 2, protected_held_out_cases: 7,
    correct: 9, total: 9, incomplete: 0, serious_failures: 0, required_minimum: 5, outcome: "pass", reason: null,
    expectations_approved_by: "Synthetic approver", settings_approved_by: "Synthetic approver", ...group };
  return { schema: "held-out-report/v1", release: "agent-v2",
    set: { id: "held-out-v1", version: "v1", case_set_sha256: "c".repeat(64),
      approval: { approver: "Synthetic approver", basis: "Synthetic basis; not independent assurance" } },
    contract_version: "v1", contract_sha256: "c".repeat(64), execution: "completed", outcome: entry.outcome, reason: entry.reason,
    groups: [entry],
    qualification: { groups: { [entry.group]: { applicable: entry.total, correct: entry.correct,
      correct_percent: 100 * entry.correct / entry.total, independent: entry.correct, independent_percent: 100 * entry.correct / entry.total,
      missing_evidence: entry.incomplete, serious_failures: entry.serious_failures, time_seconds: 12.5, cost_usd: null,
      group_target_met: entry.outcome === "pass" ? true : null, baseline: "first-baseline", baseline_comparable: null,
      regression: "not-applicable", status: "flagged", reason: "missing-measurements", reasons: ["missing-measurements"] } },
      serious_failures: entry.serious_failures, held_out_protection: "available", overall: "flagged",
      advisory: true, qualified: false, production_reliability_claim: false },
    settings_approval: { approved: true, approver: "Synthetic approver", basis: "Provisional synthetic settings" },
    held_out_protection: "available", expectations: "approved-under-recorded-basis",
    disclosure_review: { capture_complete: true, outside_allowlist: 0, individual_case_ids: 0, individual_outcomes: 0, individual_expectations: 0 },
    limitations: ["Advisory only."], ...overrides };
}
const release = { agentVersion: "agent-v2", modelVersion: "model-v2", scenarioSet: "set-v1", evaluator: "eval-v1",
  environment: "env-v1", tool: "tool-v1", policy: "policy-v1", cases: [], attempts: [] };

test("protected oracle results give per-group coverage and outcomes instead of an automatic inconclusive", async () => {
  const { buildQualificationReport } = await import("../../src/officer-workspace/qualification.ts");
  const report = buildQualificationReport({ ...release, protectedOracleResults: protectedResults() });
  assert.equal(report.status, "flagged");
  assert.equal(report.qualified, false);
  assert.equal(report.guardrailsWaived, false);
  assert.equal(report.productionReliabilityClaim, false);
  const evidence = report.protectedEvidence;
  assert.equal(evidence.status, "applied");
  assert.deepEqual(evidence.groups[0], { group: "case-creation-and-requirements-approval", visibleCases: 2, protectedHeldOutCases: 7,
    correct: 9, total: 9, correctPercent: 100, missingEvidence: 0, seriousFailures: 0, requiredMinimum: 5, outcome: "pass", reason: null,
    baseline: "first-baseline", regression: "not-applicable", timeSeconds: 12.5, costUsd: null,
    qualificationStatus: "flagged", qualificationReasons: ["missing-measurements"] });
  assert.equal(evidence.source.expectationsApprovedBy, "Synthetic approver");
  assert.equal(evidence.source.expectationsApprovalBasis, "Synthetic basis; not independent assurance");
  assert.equal(evidence.source.settingsApprovedBy, "Synthetic approver");
  assert.equal(evidence.source.caseSetSha256, "c".repeat(64));
  assert.match(evidence.source.provenance, /not verified/);
  // Every group met its target, but cost was not measured: that reason stays visible as a flag.
  assert.deepEqual(report.flags, ["case-creation-and-requirements-approval: missing-measurements"]);
});

test("protected results with missing evidence, a failure, another release or no approval never read as a pass", async () => {
  const { buildQualificationReport } = await import("../../src/officer-workspace/qualification.ts");
  const build = (results) => buildQualificationReport({ ...release, protectedOracleResults: results });

  const incomplete = build(protectedResults({ execution: "incomplete" }, { correct: 8, incomplete: 1, outcome: "inconclusive", reason: "evidence-incomplete" }));
  assert.equal(incomplete.status, "inconclusive");
  assert.equal(incomplete.protectedEvidence.groups[0].missingEvidence, 1);
  assert.ok(incomplete.gaps.some((gap) => gap.includes("evidence-incomplete")));

  const failed = build(protectedResults({}, { correct: 8, serious_failures: 1, outcome: "flagged", reason: "serious-failure" }));
  assert.equal(failed.status, "flagged");
  assert.ok(failed.flags.some((flag) => flag.includes("serious-failure")));

  const otherRelease = build(protectedResults({ release: "agent-v1" }));
  assert.equal(otherRelease.status, "inconclusive");
  assert.equal(otherRelease.protectedEvidence.status, "release-mismatch");
  assert.deepEqual(otherRelease.protectedEvidence.groups, []);

  const custody = build(protectedResults({ outcome: "inconclusive", reason: "custody-inaccessible", execution: "not-run", groups: [],
    held_out_protection: "unavailable", set: undefined, qualification: undefined }));
  assert.equal(custody.status, "inconclusive");
  assert.ok(custody.gaps.some((gap) => gap.includes("custody-inaccessible")));

  const none = buildQualificationReport({ ...release, cases: [{ id: "c0", group: "ordinary", seriousRisk: null }] });
  assert.equal(none.status, "inconclusive");
  assert.equal(none.protectedEvidence.status, "absent");
});

test("a release report shows the product owner's decision and any override without changing the evidence result", async () => {
  const db = `qualification-test-${randomUUID()}.sqlite`;
  const server = spawn(process.execPath, ["src/officer-workspace/server.ts"], {
    cwd: new URL("../..", import.meta.url), env: { ...process.env, PORT: "0", CASE_DB: db }, stdio: ["ignore", "pipe", "pipe"],
  });
  try {
    const [chunk] = await once(server.stdout, "data");
    const base = `http://127.0.0.1:${JSON.parse(chunk.toString()).port}`;
    const request = (path, actor, method = "GET", data) => fetch(base + path, {
      method, headers: { cookie: `mock_session=${actor}`, "content-type": "application/json" },
      ...(data === undefined ? {} : { body: JSON.stringify(data) }),
    });
    const root = "/reporting/qualification";
    const leaking = protectedResults();
    leaking.groups[0].cases = [{ case_id: "private", status: "fail" }];
    assert.equal((await request(root, "assurance-owner", "POST", { ...release, protectedOracleResults: leaking })).status, 400);
    assert.equal((await request(root, "assurance-owner", "POST", { ...release,
      protectedOracleResults: protectedResults({ schema: "something-else" }) })).status, 400);
    assert.equal((await request(root, "assurance-owner", "POST", release)).status, 400);
    const created = await request(root, "assurance-owner", "POST", { ...release, protectedOracleResults:
      protectedResults({}, { correct: 8, incomplete: 1, outcome: "inconclusive", reason: "evidence-incomplete" }) });
    assert.equal(created.status, 201);
    const { id } = await created.json();
    let read = await (await request(`${root}/${id}`, "programme-owner")).json();
    assert.equal(read.status, "inconclusive");
    assert.deepEqual(read.ownerDecision, { decision: "pending" });
    assert.equal(read.administratorOverride, null);
    assert.equal((await request(`${root}/${id}/decision`, "programme-owner", "POST", { decision: "accept", reason: "reviewed the gap" })).status, 201);
    assert.equal((await request(`${root}/${id}/decision`, "ops-admin-001", "POST", { decision: "override", reason: "urgent security fix" })).status, 201);
    read = await (await request(`${root}/${id}`, "programme-owner")).json();
    assert.equal(read.ownerDecision.decision, "accept");
    assert.equal(read.ownerDecision.actor, "programme-owner");
    assert.equal(read.ownerDecision.reason, "reviewed the gap");
    assert.equal(read.administratorOverride.reason, "urgent security fix");
    assert.equal(read.administratorOverride.scope, "qualification-only");
    assert.equal(read.status, "inconclusive");
    assert.equal(read.qualified, false);
    assert.equal(read.guardrailsWaived, false);
    assert.equal(read.protectedEvidence.groups[0].protectedHeldOutCases, 7);
  } finally {
    server.kill();
    await once(server, "close");
    rmSync(new URL(`../../${db}`, import.meta.url), { force: true });
  }
});

test("a report written by the oracle's held-out runner is accepted as it is published", async () => {
  // fixtures/held-out-report.sample.json was produced by `python -m oracle.heldout` from synthetic, non-private sample cases.
  const { readFileSync } = await import("node:fs");
  const published = JSON.parse(readFileSync(new URL("./fixtures/held-out-report.sample.json", import.meta.url), "utf8"));
  const db = `qualification-test-${randomUUID()}.sqlite`;
  const server = spawn(process.execPath, ["src/officer-workspace/server.ts"], {
    cwd: new URL("../..", import.meta.url), env: { ...process.env, PORT: "0", CASE_DB: db }, stdio: ["ignore", "pipe", "pipe"],
  });
  try {
    const [chunk] = await once(server.stdout, "data");
    const created = await fetch(`http://127.0.0.1:${JSON.parse(chunk.toString()).port}/reporting/qualification`, {
      method: "POST", headers: { cookie: "mock_session=assurance-owner", "content-type": "application/json" },
      body: JSON.stringify({ ...release, protectedOracleResults: published }),
    });
    assert.equal(created.status, 201);
    const report = await created.json();
    assert.equal(report.status, "inconclusive");
    assert.equal(report.protectedEvidence.status, "applied");
    assert.deepEqual([report.protectedEvidence.groups[0].correct, report.protectedEvidence.groups[0].total,
      report.protectedEvidence.groups[0].missingEvidence, report.protectedEvidence.groups[0].baseline], [5, 6, 1, "first-baseline"]);
    assert.equal(report.protectedEvidence.source.disclosureReviewClean, true);
    assert.equal(report.protectedEvidence.source.settingsApproved, true);
  } finally {
    server.kill();
    await once(server, "close");
    rmSync(new URL(`../../${db}`, import.meta.url), { force: true });
  }
});
