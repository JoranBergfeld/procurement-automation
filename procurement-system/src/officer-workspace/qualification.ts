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
// Content-free group-level results published by the oracle's held-out runner (schema held-out-report/v1).
type ProtectedGroup = {
  group: string; visible_cases: number; protected_held_out_cases: number; correct: number; total: number;
  incomplete: number; serious_failures: number; required_minimum: number;
  outcome: "pass" | "flagged" | "inconclusive"; reason: string | null;
  expectations_approved_by?: string | null; settings_approved_by?: string | null;
};
type ProtectedQualificationGroup = Record<string, string | number | boolean | null | string[]>;
type ProtectedResults = {
  schema: "held-out-report/v1"; release?: string; outcome: "pass" | "flagged" | "inconclusive"; reason: string | null;
  execution: string; groups: ProtectedGroup[]; held_out_protection?: string; expectations?: string;
  set?: { id: string; version: string; case_set_sha256: string; approval: { approver: string; basis: string | null } };
  contract_version?: string; contract_sha256?: string;
  qualification?: { groups: Record<string, ProtectedQualificationGroup>; overall?: string } & Record<string, unknown>;
  settings_approval?: { approved: boolean; approver: string | null; basis: string | null };
  disclosure_review?: Record<string, number | boolean>; limitations?: string[];
};
type Input = {
  agentVersion: string; modelVersion: string; scenarioSet: string; evaluator: string;
  environment: string; tool: string; policy: string; cases: Case[]; attempts: Attempt[];
  protectedOracleResults?: ProtectedResults;
};
const text = (v: unknown): v is string => typeof v === "string" && v.trim().length > 0 && v.length <= 500;
const measurement = (v: unknown): boolean => v === null || (typeof v === "number" && Number.isFinite(v) && v >= 0);

const longText = (v: unknown): v is string => typeof v === "string" && v.trim().length > 0 && v.length <= 2000;
const optional = (v: unknown, check: (x: unknown) => boolean): boolean => v === undefined || v === null || check(v);
const count = (v: unknown): boolean => Number.isInteger(v) && (v as number) >= 0;
const outcome = (v: unknown): boolean => ["pass", "flagged", "inconclusive"].includes(v as string);
const record = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
const onlyKeys = (v: Record<string, unknown>, keys: string[]): boolean => Object.keys(v).every((key) => keys.includes(key));
const GROUP_KEYS = ["group", "visible_cases", "protected_held_out_cases", "correct", "total", "incomplete", "serious_failures",
  "required_minimum", "outcome", "reason", "expectations_approved_by", "settings_approved_by"];
const REPORT_KEYS = ["schema", "release", "set", "contract_version", "contract_sha256", "execution", "outcome", "reason", "groups",
  "qualification", "settings_approval", "held_out_protection", "expectations", "disclosure_review", "limitations"];

// Accepts only the group-level document; anything carrying per-case content or unknown fields is rejected.
function validProtectedResults(value: unknown): value is ProtectedResults {
  if (!record(value) || value.schema !== "held-out-report/v1" || !onlyKeys(value, REPORT_KEYS)) return false;
  if (!outcome(value.outcome) || !optional(value.reason, text) || !text(value.execution) || !optional(value.release, text) ||
      !optional(value.held_out_protection, text) || !optional(value.expectations, text) ||
      !optional(value.contract_version, text) || !optional(value.contract_sha256, (x) => typeof x === "string" && /^[a-f0-9]{64}$/.test(x)) ||
      !Array.isArray(value.groups) || value.groups.length > 200) return false;
  const names = new Set<string>();
  for (const g of value.groups as unknown[]) {
    if (!record(g) || !onlyKeys(g, GROUP_KEYS) || !text(g.group) || names.has(g.group) || !outcome(g.outcome) ||
        ![g.visible_cases, g.protected_held_out_cases, g.correct, g.total, g.incomplete, g.serious_failures, g.required_minimum].every(count) ||
        (g.correct as number) + (g.incomplete as number) > (g.total as number) ||
        !optional(g.reason, text) || !optional(g.expectations_approved_by, longText) || !optional(g.settings_approved_by, longText)) return false;
    names.add(g.group);
  }
  if (value.set !== undefined && value.set !== null) {
    const set = value.set;
    if (!record(set) || !onlyKeys(set, ["id", "version", "case_set_sha256", "approval"]) || !text(set.id) || !text(set.version) ||
        typeof set.case_set_sha256 !== "string" || !/^[a-f0-9]{64}$/.test(set.case_set_sha256) || !record(set.approval) ||
        !onlyKeys(set.approval, ["approver", "basis"]) || !longText(set.approval.approver) || !optional(set.approval.basis, longText)) return false;
  }
  if (value.settings_approval !== undefined && value.settings_approval !== null) {
    const s = value.settings_approval;
    if (!record(s) || !onlyKeys(s, ["approved", "approver", "basis"]) || typeof s.approved !== "boolean" ||
        !optional(s.approver, longText) || !optional(s.basis, longText)) return false;
  }
  if (value.qualification !== undefined && value.qualification !== null) {
    const q = value.qualification;
    if (!record(q) || !record(q.groups) || Object.keys(q.groups).length > 200) return false;
    const scalar = (x: unknown) => x === null || ["string", "number", "boolean"].includes(typeof x);
    for (const [key, item] of Object.entries(q)) if (key !== "groups" && !scalar(item)) return false;
    for (const group of Object.values(q.groups)) {
      if (!record(group)) return false;
      for (const [key, item] of Object.entries(group)) {
        if (key === "reasons" ? !(Array.isArray(item) && item.length <= 20 && item.every(text)) : !scalar(item)) return false;
      }
    }
  }
  if (value.disclosure_review !== undefined && value.disclosure_review !== null &&
      !(record(value.disclosure_review) && Object.values(value.disclosure_review).every((x) => typeof x === "boolean" || count(x)))) return false;
  return optional(value.limitations, (x) => Array.isArray(x) && x.length <= 20 && x.every(longText));
}

function validInput(value: unknown): value is Input {
  if (!value || typeof value !== "object") return false;
  const v = value as Input;
  if (v.protectedOracleResults !== undefined && !validProtectedResults(v.protectedOracleResults)) return false;
  if (![v.agentVersion, v.modelVersion, v.scenarioSet, v.evaluator, v.environment, v.tool, v.policy].every(text) ||
      !Array.isArray(v.cases) || (v.cases.length === 0 && !v.protectedOracleResults) || v.cases.length > 1000 ||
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

// Maps the oracle's protected, group-level results for this release into the report. The document is submitted by the
// assurance owner; this system records it and its approvals verbatim and does not verify its authenticity.
function protectedEvidence(input: Input) {
  const results = input.protectedOracleResults;
  const absent = { status: "absent" as string, source: null as null | Record<string, unknown>,
    groups: [] as Record<string, unknown>[], flags: [] as string[], gaps: [] as string[], conclusion: "inconclusive" as string };
  if (!results) return absent;
  const review = results.disclosure_review ?? {};
  const source = {
    schema: results.schema, release: results.release ?? null, execution: results.execution, outcome: results.outcome, reason: results.reason,
    caseSetId: results.set?.id ?? null, caseSetVersion: results.set?.version ?? null, caseSetSha256: results.set?.case_set_sha256 ?? null,
    expectationsApprovedBy: results.set?.approval.approver ?? null, expectationsApprovalBasis: results.set?.approval.basis ?? null,
    settingsApproved: results.settings_approval?.approved ?? false, settingsApprovedBy: results.settings_approval?.approver ?? null,
    settingsApprovalBasis: results.settings_approval?.basis ?? null, heldOutProtection: results.held_out_protection ?? "unavailable",
    disclosureReviewClean: review.capture_complete === true &&
      Object.entries(review).every(([key, item]) => key === "capture_complete" || item === 0),
    limitations: results.limitations ?? [],
    provenance: "Submitted by the assurance owner as the oracle's published report; its authenticity is not verified by this system.",
  };
  if (results.release !== undefined && results.release !== input.agentVersion) {
    return { ...absent, status: "release-mismatch", source,
      gaps: [`Protected oracle results are for release ${results.release}, not ${input.agentVersion}; they were not applied.`] };
  }
  const flags: string[] = [], gaps: string[] = [];
  const groups = results.groups.map((g) => {
    const q = results.qualification?.groups?.[g.group] ?? {};
    const reasons = Array.isArray(q.reasons) ? q.reasons : [];
    if (g.outcome === "flagged") flags.push(`${g.group}: ${g.reason ?? "flagged"}`);
    if (g.outcome === "inconclusive") gaps.push(`Group ${g.group}: protected evidence is inconclusive (${g.reason ?? "no reason given"}).`);
    for (const reason of reasons) if (!flags.includes(`${g.group}: ${reason}`)) flags.push(`${g.group}: ${reason}`);
    return { group: g.group, visibleCases: g.visible_cases, protectedHeldOutCases: g.protected_held_out_cases,
      correct: g.correct, total: g.total, correctPercent: g.total ? 100 * g.correct / g.total : null,
      missingEvidence: g.incomplete, seriousFailures: g.serious_failures, requiredMinimum: g.required_minimum,
      outcome: g.outcome, reason: g.reason, baseline: q.baseline ?? null, regression: q.regression ?? null,
      timeSeconds: q.time_seconds ?? null, costUsd: q.cost_usd ?? null,
      qualificationStatus: q.status ?? null, qualificationReasons: reasons };
  });
  if (results.outcome === "inconclusive" && !gaps.length) gaps.push(`Protected run is inconclusive (${results.reason ?? "no reason given"}); execution: ${results.execution}.`);
  if (!results.set) gaps.push("Protected results name no approved case set.");
  if (!source.disclosureReviewClean) gaps.push("Protected results lack a clean disclosure review.");
  if (source.heldOutProtection !== "available") gaps.push("Held-out protection was unavailable for this run.");
  const failed = results.outcome === "flagged" || results.groups.some((g) => g.outcome === "flagged");
  const conclusion = failed ? "flagged" : gaps.length || !groups.length ? "inconclusive" : flags.length ? "flagged" : "criteria-met-advisory";
  return { status: groups.length ? "applied" : "no-group-results", source, groups, flags, gaps, conclusion };
}

export function buildQualificationReport(input: Input) {
  const evidence = protectedEvidence(input);
  const applied = evidence.status === "applied";
  const gaps = applied ? [
    "Expectations and settings carry the approvals recorded under protectedEvidence.source; these are exact-hash assertions, not independent assurance.",
    "Counts under groups and seriousRisks remain unverified assertions; only protectedEvidence comes from the oracle's protected run.",
    "No configured independent model judge or model-driven execution is available.",
    "No last-qualified baseline exists; regression is not applicable until one is recorded.",
    "Held-out results cover only the groups listed under protectedEvidence; representative evidence is unavailable.",
    ...evidence.gaps,
  ] : [
    "Exact protected contract approvals and approved agent-specific settings are unavailable.",
    "Independent protected evidence and observer identity are unavailable; submitted observations are unverified assertions.",
    "No configured independent model judge or model-driven execution is available.",
    "Comparable last-qualified baseline and regression evidence are unavailable.",
    "Held-out protection and representative evidence are unavailable.",
    ...evidence.gaps,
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
  const status = flagged ? "flagged" : applied || evidence.status === "no-group-results" ? evidence.conclusion : "inconclusive";
  return { status, qualified: false, groups, seriousRisks, gaps,
    flags: evidence.flags,
    protectedEvidence: { status: evidence.status, source: evidence.source, groups: evidence.groups },
    guardrailsWaived: false, productionReliabilityClaim: false,
    limitations: applied
      ? "Advisory synthetic data only. protectedEvidence reports the oracle's group-level results for this release under the approvals it names; it is not independent assurance, a qualification decision or evidence of production reliability. Other counts are unverified assertions."
      : "Counts are unverified assertions, not independently established outcomes. Advisory synthetic data only; no approved contracts, independent evidence or production qualification." };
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
  return { ...report, groups: sections(report.groups), seriousRisks: sections(report.seriousRisks),
    flags: report.flags ?? [], protectedEvidence: report.protectedEvidence ?? { status: "absent", source: null, groups: [] } };
}

type DecisionRow = { actor: string; decision: string; reason: string; createdAt: string };
// The product owner's latest decision and any administrator override, shown beside the evidence result they never change.
function decisionSummary(decisions: DecisionRow[]) {
  const owner = decisions.filter((d) => d.decision !== "override").at(-1);
  const override = decisions.filter((d) => d.decision === "override").at(-1);
  return {
    ownerDecision: owner ? { decision: owner.decision, reason: owner.reason, actor: owner.actor, createdAt: owner.createdAt } : { decision: "pending" },
    administratorOverride: override
      ? { actor: override.actor, reason: override.reason, createdAt: override.createdAt, scope: "qualification-only" } : null,
  };
}

export function initQualification(db: DatabaseSync) {
  db.exec(`CREATE TABLE IF NOT EXISTS qualification_runs (
    id TEXT PRIMARY KEY, actor TEXT NOT NULL, created_at TEXT NOT NULL, input TEXT NOT NULL, report TEXT NOT NULL
  ); CREATE TABLE IF NOT EXISTS qualification_decisions (
    id INTEGER PRIMARY KEY, run_id TEXT NOT NULL REFERENCES qualification_runs(id), actor TEXT NOT NULL,
    decision TEXT NOT NULL, reason TEXT NOT NULL, created_at TEXT NOT NULL
  ); CREATE TABLE IF NOT EXISTS qualification_assignments (
    identity TEXT NOT NULL, action TEXT NOT NULL, status TEXT NOT NULL,
    PRIMARY KEY (identity, action)
  );`);
}

function assigned(db: DatabaseSync, user: string, action: string): boolean {
  return !!db.prepare("SELECT 1 FROM qualification_assignments WHERE identity = ? AND action = ? AND status = 'active'").get(user, action);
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
  if (!assigned(db, user, "read")) { send(res, 403, { error: "No qualification assignment" }); return true; }
  const id = match[1];
  if (!id && req.method === "GET") {
    send(res, 200, { runs: db.prepare("SELECT id, actor, created_at FROM qualification_runs ORDER BY rowid DESC").all() });
    return true;
  }
  if (!id && req.method === "POST") {
    if (!assigned(db, user, "create")) { send(res, 403, { error: "Assurance assignment required" }); return true; }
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
      ...(input.protectedOracleResults ? { protectedOracleResults: input.protectedOracleResults } : {}),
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
      const decisions = db.prepare("SELECT actor, decision, reason, created_at AS createdAt FROM qualification_decisions WHERE run_id = ? ORDER BY id").all(id) as DecisionRow[];
      send(res, 200, { ...input, id, createdAt: run.created_at, actor: run.actor, ...presentReport(JSON.parse(String(run.report))),
        decisions, ...decisionSummary(decisions) });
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
      if (!assigned(db, user, decision.decision === "override" ? "override" : "decide")) {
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
