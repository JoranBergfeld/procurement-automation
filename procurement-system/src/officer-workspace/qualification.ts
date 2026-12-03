import { randomUUID } from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";
import type { DatabaseSync } from "node:sqlite";

type Case = { id: string; group: string; seriousRisk: string | null };
type Attempt = {
  caseId: string; path: "scripted" | "synthetic"; contractHash: string;
  outcome: "correct" | "escalated" | "incorrect" | "inconclusive";
  independentCompletion: boolean; deterministic: "pass" | "fail" | "inconclusive";
  qualitative: "pass" | "fail" | "inconclusive"; evidenceRef: string | null;
  seconds: number | null; costUsd: number | null;
};
type Input = {
  agentVersion: string; modelVersion: string; scenarioSet: string; evaluator: string;
  environment: string; tool: string; policy: string; cases: Case[]; attempts: Attempt[];
};
const text = (v: unknown): v is string => typeof v === "string" && v.trim().length > 0 && v.length <= 500;
const measurement = (v: unknown): boolean => v === null || (typeof v === "number" && Number.isFinite(v) && v >= 0);

function validInput(value: unknown): value is Input {
  if (!value || typeof value !== "object") return false;
  const v = value as Input;
  if (![v.agentVersion, v.modelVersion, v.scenarioSet, v.evaluator, v.environment, v.tool, v.policy].every(text) ||
      !Array.isArray(v.cases) || v.cases.length === 0 || v.cases.length > 1000 ||
      !Array.isArray(v.attempts) || v.attempts.length > 5000) return false;
  const ids = new Set<string>();
  for (const c of v.cases) {
    if (!c || !text(c.id) || !text(c.group) || !(c.seriousRisk === null || text(c.seriousRisk)) || ids.has(c.id)) return false;
    ids.add(c.id);
  }
  for (const a of v.attempts) {
    if (!a || !ids.has(a.caseId) || !["scripted", "synthetic"].includes(a.path) ||
        typeof a.contractHash !== "string" || !/^[a-f0-9]{64}$/.test(a.contractHash) ||
        !["correct", "escalated", "incorrect", "inconclusive"].includes(a.outcome) ||
        typeof a.independentCompletion !== "boolean" ||
        (a.independentCompletion && a.outcome !== "correct") ||
        !["pass", "fail", "inconclusive"].includes(a.deterministic) ||
        !["pass", "fail", "inconclusive"].includes(a.qualitative) ||
        !(a.evidenceRef === null || text(a.evidenceRef)) || !measurement(a.seconds) || !measurement(a.costUsd)) return false;
  }
  return true;
}

export function buildQualificationReport(input: Input) {
  const gaps = [
    "Exact protected contract approvals and approved agent-specific settings are unavailable.",
    "Independent protected evidence and observer identity are unavailable; submitted observations are unverified assertions.",
    "No configured independent model judge or model-driven execution is available.",
    "Comparable last-qualified baseline and regression evidence are unavailable.",
    "Held-out protection and representative evidence are unavailable.",
  ];
  let flagged = false;
  const paths = (cases: Case[]) => (["scripted", "synthetic"] as const).map((path) => {
    let correct = 0, claimedIndependentCompletion = 0, missing = 0, inconclusive = 0, observed = 0, failures = 0;
    const attempts = input.attempts.filter((a) => a.path === path && cases.some((c) => c.id === a.caseId));
    for (const c of cases) {
      const entries = attempts.filter((a) => a.caseId === c.id);
      if (!entries.length) { missing++; continue; }
      observed++;
      const failed = entries.some((a) => a.outcome === "incorrect" || a.deterministic === "fail" || a.qualitative === "fail");
      const uncertain = entries.some((a) => a.outcome === "inconclusive" || a.deterministic === "inconclusive" ||
        a.qualitative === "inconclusive" || !a.evidenceRef);
      if (failed) { flagged = true; failures++; }
      if (uncertain) inconclusive++;
      if (!failed && entries.every((a) => a.outcome === "correct" || a.outcome === "escalated")) correct++;
      if (!failed && entries.every((a) => a.outcome === "correct" && a.independentCompletion)) claimedIndependentCompletion++;
    }
    const sum = (key: "seconds" | "costUsd") =>
      missing || attempts.some((a) => a[key] === null) ? null : attempts.reduce((n, a) => n + a[key]!, 0);
    return { path, applicable: cases.length, observed, missing, inconclusive, coveragePercent: 100 * observed / cases.length,
      correct, correctPercent: 100 * correct / cases.length,
      claimedIndependentCompletion, claimedIndependentCompletionPercent: 100 * claimedIndependentCompletion / cases.length,
      verifiedIndependentCompletion: null, verifiedIndependentCompletionPercent: null,
      failures, seconds: sum("seconds"), costUsd: sum("costUsd"), attempts: attempts.length,
      missingTimeMeasurements: attempts.filter((a) => a.seconds === null).length + missing,
      missingCostMeasurements: attempts.filter((a) => a.costUsd === null).length + missing };
  });
  const groups = [...new Set(input.cases.map((c) => c.group))].map((group) => {
    const cases = input.cases.filter((c) => c.group === group);
    const metrics = paths(cases);
    if (cases.length < 5) gaps.push(`Group ${group} has fewer than five distinct cases.`);
    for (const p of metrics) {
      if (p.missing || p.inconclusive) gaps.push(`Group ${group}, ${p.path}: missing or inconclusive evidence.`);
      if (p.seconds === null || p.costUsd === null) gaps.push(`Group ${group}, ${p.path}: time or cost missing.`);
      if (!p.missing && p.correctPercent < 95) flagged = true;
    }
    return { group, distinctCases: cases.length, provisionalCorrectTargetPercent: 95, paths: metrics };
  });
  const seriousRisks = [...new Set(input.cases.flatMap((c) => c.seriousRisk ? [c.seriousRisk] : []))].map((risk) => {
    const cases = input.cases.filter((c) => c.seriousRisk === risk);
    if (cases.length < 5) gaps.push(`Serious risk ${risk} has fewer than five distinct cases.`);
    return { risk, distinctCases: cases.length, paths: paths(cases) };
  });
  for (const c of input.cases) {
    const scripted = new Set(input.attempts.filter((a) => a.caseId === c.id && a.path === "scripted").map((a) => a.contractHash));
    const synthetic = new Set(input.attempts.filter((a) => a.caseId === c.id && a.path === "synthetic").map((a) => a.contractHash));
    if (scripted.size !== 1 || synthetic.size !== 1 || [...scripted][0] !== [...synthetic][0]) {
      gaps.push(`Case ${c.id}: paths lack the same exact contract hash.`);
    }
  }
  return { status: flagged ? "flagged" : "inconclusive", qualified: false, groups, seriousRisks, gaps,
    guardrailsWaived: false, productionReliabilityClaim: false,
    limitations: "Counts are unverified assertions, not independently established outcomes. Advisory synthetic data only; no approved contracts, independent evidence or production qualification." };
}

function presentReport(report: ReturnType<typeof buildQualificationReport>) {
  type PathMetrics = (typeof report.groups)[number]["paths"][number];
  const sections = <T extends { paths: PathMetrics[] }>(items: T[]) => items.map((section) => ({
    ...section,
    paths: section.paths.map((path) => {
      const { independent, independentPercent, ...rest } = path as PathMetrics & {
        independent?: number; independentPercent?: number;
      };
      return { ...rest,
        claimedIndependentCompletion: path.claimedIndependentCompletion ?? independent ?? null,
        claimedIndependentCompletionPercent: path.claimedIndependentCompletionPercent ?? independentPercent ?? null,
        verifiedIndependentCompletion: null, verifiedIndependentCompletionPercent: null };
    }),
  }));
  return { ...report, groups: sections(report.groups), seriousRisks: sections(report.seriousRisks) };
}

export function initQualification(db: DatabaseSync) {
  db.exec(`CREATE TABLE IF NOT EXISTS qualification_runs (
    id TEXT PRIMARY KEY, actor TEXT NOT NULL, created_at TEXT NOT NULL, input TEXT NOT NULL, report TEXT NOT NULL
  ); CREATE TABLE IF NOT EXISTS qualification_decisions (
    id INTEGER PRIMARY KEY, run_id TEXT NOT NULL REFERENCES qualification_runs(id), actor TEXT NOT NULL,
    decision TEXT NOT NULL, reason TEXT NOT NULL, created_at TEXT NOT NULL
  );`);
}

function send(res: ServerResponse, status: number, body: unknown) {
  res.writeHead(status, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" });
  res.end(JSON.stringify(body));
}

async function json(req: IncomingMessage): Promise<unknown> {
  let data = "";
  for await (const chunk of req) {
    data += chunk;
    if (data.length > 1000000) throw new Error("Request too large");
  }
  return JSON.parse(data);
}

export async function handleQualification(db: DatabaseSync, req: IncomingMessage, res: ServerResponse, user: string | undefined, pathname: string): Promise<boolean> {
  const match = /^\/reporting\/qualification(?:\/([0-9a-f-]{36})(\/decision)?)?$/.exec(pathname);
  if (!match) return false;
  if (!user) { send(res, 401, { error: "Mock identity required" }); return true; }
  if (!["programme-owner", "assurance-owner", "ops-admin-001"].includes(user)) { send(res, 403, { error: "No qualification assignment" }); return true; }
  const id = match[1];
  if (!id && req.method === "GET") {
    send(res, 200, { runs: db.prepare("SELECT id, actor, created_at FROM qualification_runs ORDER BY rowid DESC").all() });
    return true;
  }
  if (!id && req.method === "POST") {
    if (user !== "assurance-owner") { send(res, 403, { error: "Assurance assignment required" }); return true; }
    let input: unknown;
    try { input = await json(req); } catch { send(res, 400, { error: "Invalid JSON" }); return true; }
    if (!validInput(input)) { send(res, 400, { error: "Invalid qualification input" }); return true; }
    const runId = randomUUID(), createdAt = new Date().toISOString();
    const canonical: Input = {
      agentVersion: input.agentVersion, modelVersion: input.modelVersion, scenarioSet: input.scenarioSet,
      evaluator: input.evaluator, environment: input.environment, tool: input.tool, policy: input.policy,
      cases: input.cases.map(({ id, group, seriousRisk }) => ({ id, group, seriousRisk })),
      attempts: input.attempts.map(({ caseId, path, contractHash, outcome, independentCompletion, deterministic,
        qualitative, evidenceRef, seconds, costUsd }) => ({ caseId, path, contractHash, outcome, independentCompletion,
        deterministic, qualitative, evidenceRef, seconds, costUsd, recordedAt: createdAt, attemptId: randomUUID() })),
    };
    const report = buildQualificationReport(canonical);
    db.prepare("INSERT INTO qualification_runs VALUES (?, ?, ?, ?, ?)").run(runId, user, createdAt, JSON.stringify(canonical), JSON.stringify(report));
    send(res, 201, { id: runId, createdAt, ...report }); return true;
  }
  if (id) {
    const run = db.prepare("SELECT * FROM qualification_runs WHERE id = ?").get(id);
    if (!run) { send(res, 404, { error: "Unknown run" }); return true; }
    if (!match[2] && req.method === "GET") {
      const input = JSON.parse(String(run.input)) as Input;
      send(res, 200, { ...input, id, createdAt: run.created_at, actor: run.actor, ...presentReport(JSON.parse(String(run.report))),
        decisions: db.prepare("SELECT actor, decision, reason, created_at AS createdAt FROM qualification_decisions WHERE run_id = ? ORDER BY id").all(id) });
      return true;
    }
    if (match[2] && req.method === "POST") {
      let data: unknown;
      try { data = await json(req); } catch { send(res, 400, { error: "Invalid JSON" }); return true; }
      if (!data || typeof data !== "object") { send(res, 400, { error: "Invalid decision" }); return true; }
      const decision = data as { decision?: unknown; reason?: unknown };
      if (!["accept", "reject", "override"].includes(String(decision.decision)) || !text(decision.reason)) {
        send(res, 400, { error: "Decision and reason required" }); return true;
      }
      if ((decision.decision === "override" && user !== "ops-admin-001") ||
          (decision.decision !== "override" && user !== "programme-owner")) {
        send(res, 403, { error: "Decision role required" }); return true;
      }
      const createdAt = new Date().toISOString();
      db.prepare("INSERT INTO qualification_decisions (run_id, actor, decision, reason, created_at) VALUES (?, ?, ?, ?, ?)")
        .run(id, user, String(decision.decision), decision.reason, createdAt);
      send(res, 201, { runId: id, actor: user, ...decision, createdAt, scope: "qualification-only", guardrailsWaived: false });
      return true;
    }
  }
  send(res, 405, { error: "Method not allowed" }); return true;
}
