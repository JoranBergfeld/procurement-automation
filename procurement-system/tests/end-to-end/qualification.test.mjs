import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { randomUUID } from "node:crypto";
import { rmSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";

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
