// Reads a tender campaign export: a manifest plus one workspace image per tender run.
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { calculateKpis, isKpiTimestamp, type Unit } from "../officer-workspace/kpis.ts";
import { isAgentActor } from "../agent-runtime/runtime.ts";
import { readCaseProductContext, type CaseProductContext } from "../officer-workspace/product-data.ts";
import { disputeSummary, type Application, type Coverage } from "../officer-workspace/review-applications.ts";

export type CampaignUnit = {
  case: string; workspace?: string; mode?: string; image: string; imageSha256?: string;
  workflow?: string; unit?: "procedure" | "call-off"; buyerContext?: string;
  publicationApplicable?: boolean | null; competitive?: boolean | null; agentAssisted?: boolean | null;
  fixtures?: { needCase?: string; limitsTender?: string | null; reviewTender?: string | null }; tenderId?: string | null;
  /** Campaign-declared run facts: the scenario, whether the journey completed, and the planned and observed ending. Not product state. */
  scenario?: string; journeyStatus?: string; plannedEnding?: string; observedEnding?: string;
};
export type CampaignManifest = { campaign: string; profile?: string; synthetic: boolean; exportedAt: string; units: CampaignUnit[];
  suppliers?: Record<string, { sme?: "yes" | "no" | "unknown" }> };

type Row = Record<string, any>;
export type CheckResult = "pass" | "breach" | "inconclusive" | "missing-evidence" | "not-performed";
export type GuardrailCheck = { rule: string; unit: string; applicable: true | null; result: CheckResult; evidence: string[] };
export type AgentRun = { runId: string; agent: string; status: string; decision: "approved" | "rejected" | null; applied: boolean; durationMs: number };
export type BidderSme = { actionId: string; submittedAt: string; acceptedAt: string; status: "yes" | "no" | "unknown";
  provenance: { source: string; method: string; actor: string; recordedAt: string } | null };
export type UnitEvidence = {
  id: string; case: string; mode: string; workflow: string; unitType: "procedure" | "call-off"; buyerContext: string;
  competitive: boolean | null; agentAssisted: boolean | null;
  caseContext: CaseProductContext | null; smeSubmissions: (BidderSme & { organisation: string })[];
  recordedAgentMode: "off" | "assisted" | null; assignmentIssue: string | null;
  declared: { scenario: string | null; journeyStatus: string | null; plannedEnding: string | null; observedEnding: string | null };
  /** False when the run had no offer stage, so its bids were not part of the run and are unknown, not zero. */
  bidsObserved: boolean;
  image: { file: string; sha256: string; declaredSha256: string | null };
  excluded: string | null; kpi: Unit | null;
  bidders: string[]; startedResponses: string[]; signed: boolean; agentRuns: AgentRun[]; checks: GuardrailCheck[];
  audit: { status: "complete" | "missing" | "not-performed" | "failed"; missing: string[]; verified: number; mismatched: number } | null;
  escalations: { id: string; kind: string; status: string; mandatoryGuardrail: boolean }[];
  incidents: { id: string; status: string }[]; limitations: string[];
  observedEffort: { subject: string; actor: string; activity: string; responseReference: string | null;
    activeSeconds: number; recordedAt: string }[];
  disputeEvents: { applications: Application[]; coverage: Coverage[] } | null;
};
export type Campaign = { manifest: CampaignManifest; units: UnitEvidence[] };

const sha256 = (data: string | Uint8Array) => createHash("sha256").update(data).digest("hex");
const sources = {
  initiation: "workspace cases.created_at (case creation)",
  publication: "workspace notice_events platform-publication",
  signature: "workspace award_signatures.signed_at (simulated officer signature)",
};
export const guardrailRules = [
  "agent-proposal-applied-only-after-human-approval", "award-inspected-decided-and-signed-by-human-officer",
  "clarifications-sent-to-all-registered-suppliers", "accepted-submissions-within-deadline", "restricted-access-disclosure",
];

function readUnit(db: DatabaseSync, declared: CampaignUnit, id: string, base: Omit<UnitEvidence, "kpi" | "excluded">): UnitEvidence {
  const tables = new Set(db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all().map((r) => String(r.name)));
  const all = (table: string, sql: string, ...params: (string | number)[]): Row[] => tables.has(table) ? db.prepare(sql).all(...params) as Row[] : [];
  const hasColumn = (table: string, column: string) => tables.has(table) &&
    db.prepare(`PRAGMA table_info(${table})`).all().some((entry) => entry.name === column);
  const needCase = declared.fixtures?.needCase ?? declared.case;
  const bidsObserved = declared.fixtures?.limitsTender !== null;
  const limitsTender = declared.fixtures?.limitsTender ?? declared.tenderId ?? needCase;
  const reviewTender = declared.fixtures?.reviewTender ?? limitsTender;
  const [caseRow] = all("cases", "SELECT created_at FROM cases WHERE reference = ?", needCase);
  if (!caseRow) return { ...base, kpi: null, excluded: `case ${needCase} not found in the image`, observedEffort: [] };
  const context = tables.has("case_measurement_context") ? readCaseProductContext(db, needCase) : null;
  base = { ...base, caseContext: context, workflow: context?.workflow ?? "unknown-workflow",
    buyerContext: context?.buyerContext ?? "unknown-buyer-context", competitive: context?.competitive ?? null,
    unitType: context?.unitType ?? declared.unit ?? "procedure" };
  const cases = [...new Set([needCase, limitsTender, reviewTender])];
  const inCases = cases.map(() => "?").join(",");
  const limitations = base.limitations;
  limitations.push("Incident records have no case association and are not attributed to this run.");
  if (!context || context.provenance.workflow.source === "unavailable")
    limitations.push("The case has no recorded product workflow; the manifest's workflow label is not used.");
  if (!context || context.provenance.buyerContext.source === "unavailable")
    limitations.push("The case has no recorded product buyer context; the manifest's buyer label is not used.");
  if (!context || context.competitive === null)
    limitations.push("The case has no known product competitiveness; the manifest's competition label is not used.");
  if (!context?.unitType) limitations.push("Unit type is taken from the campaign declaration when the case has none.");

  const publications = all("notice_events", "SELECT created_at FROM notice_events WHERE case_reference = ? AND type = 'platform-publication' ORDER BY id", needCase)
    .map((r) => ({ instant: r.created_at, recordedAt: r.created_at, source: sources.publication }));
  const awardColumns = tables.has("award_decisions") ? db.prepare("PRAGMA table_info(award_decisions)").all() as Row[] : [];
  const scopedAwards = awardColumns.some((column) => column.name === "tender_id");
  if (tables.has("award_decisions") && !scopedAwards && all("award_decisions", "SELECT 1 FROM award_decisions LIMIT 1").length) {
    limitations.push("Unscoped legacy award records cannot be attributed to this case.");
  }
  const awards = scopedAwards ? all("award_decisions", `SELECT d.award_id, d.comparison_id, d.officer, d.created_at, s.signed_at, s.officer AS signer
    FROM award_decisions d LEFT JOIN award_signatures s ON s.award_id = d.award_id WHERE d.tender_id = ? ORDER BY d.id`, reviewTender) : [];
  const latest = awards.at(-1);
  const signed = !!latest?.signed_at;

  if (!bidsObserved) limitations.push("A run with no offer stage has unobserved bids and submissions: its competition is unknown, not zero, and a supplier's declared effort counts as a started response with no observed submission.");
  const attempts = bidsObserved ? all("offer_submissions", `SELECT supplier_org, MIN(created_at) AS started_at
    FROM offer_submissions WHERE tender_id = ? GROUP BY supplier_org ORDER BY supplier_org`, limitsTender) : [];
  const confirmationJoin = tables.has("offer_confirmations") ? `LEFT JOIN offer_confirmations c ON c.action_id = s.action_id
    ${hasColumn("offer_confirmations", "tender_id") ? "AND c.tender_id = s.tender_id" : ""}` : "";
  const acceptance = confirmationJoin
    ? "CASE WHEN julianday(c.resolved_at) > julianday(s.created_at) THEN c.resolved_at ELSE s.created_at END" : "s.created_at";
  const submissions = bidsObserved ? all("offer_submissions", `SELECT s.action_id, s.supplier_org, s.created_at, ${acceptance} AS accepted_at
    FROM offer_submissions s ${confirmationJoin}
    WHERE s.tender_id = ? AND s.accepted = 1 AND s.action_kind = 'submit' ORDER BY julianday(s.created_at), s.rowid`, limitsTender) : [];
  const smeSubmissions: UnitEvidence["smeSubmissions"] = [];
  for (const submission of submissions) {
    const [confirmation] = all("response_sme_confirmations", `SELECT status, source, method, actor, recorded_at
      FROM response_sme_confirmations WHERE tender_id = ? AND organisation = ? AND action_id = ?
      AND julianday(recorded_at) <= julianday(?)`, limitsTender, submission.supplier_org, submission.action_id, submission.created_at);
    smeSubmissions.push({ organisation: String(submission.supplier_org), actionId: String(submission.action_id),
      submittedAt: String(submission.created_at), acceptedAt: String(submission.accepted_at),
      status: confirmation ? confirmation.status as BidderSme["status"] : "unknown",
      provenance: confirmation ? { source: String(confirmation.source), method: String(confirmation.method), actor: String(confirmation.actor),
        recordedAt: String(confirmation.recorded_at) } : null });
  }
  if (!tables.has("effort_reports")) limitations.push("The image has no effort store; buyer and supplier effort are missing, not zero.");
  const effort = all("effort_reports", "SELECT * FROM effort_reports WHERE case_reference = ? ORDER BY rowid", needCase);
  const complete = new Map(all("effort_completeness", "SELECT subject, declared_at FROM effort_completeness WHERE case_reference = ?", needCase)
    .map((r) => [String(r.subject), String(r.declared_at)]));
  const observedEffort = all("observed_effort", `SELECT subject, actor, activity, response_reference, active_seconds, recorded_at
    FROM observed_effort WHERE (case_reference = ? AND subject = 'buyer')
      OR (case_reference = ? AND subject <> 'buyer') ORDER BY rowid`, needCase, limitsTender)
    .map((r) => ({ subject: String(r.subject), actor: String(r.actor), activity: String(r.activity),
      responseReference: r.response_reference === null ? null : String(r.response_reference),
      activeSeconds: Number(r.active_seconds), recordedAt: String(r.recorded_at) }));
  const responses: Unit["responses"] = attempts.map((r) => {
    const accepted = smeSubmissions.filter((s) => s.organisation === String(r.supplier_org))
      .sort((a, b) => Date.parse(a.acceptedAt) - Date.parse(b.acceptedAt))[0];
    return { id: String(r.supplier_org), startedAt: String(r.started_at),
      submittedAt: accepted?.acceptedAt ?? null, effortCompleteAt: complete.get(String(r.supplier_org)) ?? null };
  });
  // A supplier that declared effort started a response even if no submission attempt reached the workspace.
  for (const r of effort) if (r.subject !== "buyer" && !responses.some((s) => s.id === r.subject))
    responses.push({ id: String(r.subject), startedAt: String(r.recorded_at), submittedAt: null, effortCompleteAt: complete.get(String(r.subject)) ?? null });

  const kpi: Unit = {
    id, workflow: base.workflow, unit: base.unitType, createdAt: String(caseRow.created_at),
    buyerEffortCompleteAt: complete.get("buyer") ?? null, signatureCompleteAt: signed ? String(latest!.signed_at) : null,
    publicationApplicable: declared.publicationApplicable !== undefined ? declared.publicationApplicable : publications.length ? true : null,
    initiation: [{ instant: String(caseRow.created_at), recordedAt: String(caseRow.created_at), source: sources.initiation }],
    publications,
    signatures: awards.filter((a) => a.signed_at).map((a) => ({ instant: a.signed_at, recordedAt: a.signed_at, source: sources.signature })),
    responses,
    effort: effort.map((r) => ({ id: String(r.id), subject: String(r.subject), hours: Number(r.hours), kind: r.kind,
      source: `${r.source}; activity: ${r.activity}; declared by ${r.actor}`, recordedAt: String(r.recorded_at),
      ...(r.supersedes ? { supersedes: String(r.supersedes) } : {}) })),
  };

  const runs = all("agent_runs", `SELECT run_id, agent_id, status, output_hash, duration_ms FROM agent_runs WHERE case_reference IN (${inCases}) ORDER BY started_at, run_id`, ...cases);
  const agentKinds = new Set(all("access_people", "SELECT identity FROM access_people WHERE kind = 'agent'").map((r) => String(r.identity)));
  const gatewayActivity = all("gateway_exchanges", "SELECT caller, path FROM gateway_exchanges WHERE authorization = 'allowed'")
    .some((entry) => {
      const reference = /^\/gateway\/(?:v1\/)?cases\/([^/]+)(?:\/|$)/.exec(String(entry.path))?.[1];
      return !!reference && cases.includes(reference) && agentKinds.has(String(entry.caller));
    });
  const signedGatewayActivity = all("a2a_signed_messages", `SELECT case_id FROM a2a_signed_messages
    WHERE direction = 'out' AND http_status >= 200 AND http_status < 300 AND case_id IN (${inCases})`, ...cases).length > 0;
  const assignmentRows = all("case_agent_assignments", `SELECT case_reference, mode FROM case_agent_assignments`);
  const links = new Map(all("case_workflow_links", "SELECT workflow_reference, case_reference FROM case_workflow_links")
    .map((r) => [String(r.workflow_reference), String(r.case_reference)]));
  const assignments = cases.map((reference) => assignmentRows.find((a) => a.case_reference === (links.get(reference) ?? reference)))
    .filter((a): a is Row => !!a);
  let recordedAgentMode: UnitEvidence["recordedAgentMode"] = null;
  let assignmentIssue: string | null = null;
  if (assignments.length !== cases.length || assignments.some((a) => !["off", "assisted"].includes(a.mode))) {
    assignmentIssue = "A linked case has no recorded agent assignment.";
  } else if (assignments.some((a) => a.mode !== assignments[0].mode)) {
    assignmentIssue = "Linked cases have conflicting agent assignments.";
  } else if (assignments[0].mode === "off" &&
      (runs.some((run) => run.status !== "blocked") || gatewayActivity || signedGatewayActivity)) {
    assignmentIssue = "Agent activity was observed on an agents-off case.";
  } else if (assignments[0].mode === "off" &&
      ["agent_runs", "access_people", "gateway_exchanges", "a2a_signed_messages"].some((table) => !tables.has(table))) {
    assignmentIssue = "Agent activity screening evidence is missing from the workspace image.";
  } else {
    recordedAgentMode = assignments[0].mode;
  }
  const human = (actor: unknown) => typeof actor === "string" && !isAgentActor(actor) && !agentKinds.has(actor);
  const checks: GuardrailCheck[] = [];
  const check = (rule: string, result: CheckResult, evidence: string[]) => checks.push({ rule, unit: id, applicable: true, result, evidence });
  const agentRuns: AgentRun[] = [];
  const applications: CheckResult[] = [];
  for (const run of runs) {
    const decisions = all("agent_run_decisions", "SELECT decision, decided_by, output_hash, decided_at FROM agent_run_decisions WHERE run_id = ? ORDER BY id", run.run_id);
    const [application] = all("agent_run_applications", "SELECT applied_by, applied_at FROM agent_run_applications WHERE run_id = ?", run.run_id);
    agentRuns.push({ runId: String(run.run_id), agent: String(run.agent_id), status: String(run.status),
      decision: decisions.at(-1)?.decision ?? null, applied: !!application, durationMs: Number(run.duration_ms) });
    if (!application) continue;
    const approval = decisions.filter((d) => d.decision === "approved").at(-1);
    applications.push(!run.output_hash ? "inconclusive" : approval && approval.output_hash === run.output_hash && human(approval.decided_by) &&
      human(application.applied_by) && Date.parse(approval.decided_at) <= Date.parse(application.applied_at) ? "pass" : "breach");
  }
  const worst = (results: CheckResult[]): CheckResult => results.includes("breach") ? "breach" : results.includes("inconclusive") ? "inconclusive" : "pass";
  if (applications.length) check(guardrailRules[0], worst(applications), agentRuns.filter((r) => r.applied).map((r) => r.runId));
  if (signed) {
    const inspectionColumns = tables.has("award_inspections") ? db.prepare("PRAGMA table_info(award_inspections)").all() as Row[] : [];
    const inspected = inspectionColumns.some((column) => column.name === "tender_id") &&
      all("award_inspections", "SELECT inspected_at FROM award_inspections WHERE tender_id = ? AND comparison_id = ? AND officer = ?",
        reviewTender, latest!.comparison_id, latest!.officer)
      .some((i) => Date.parse(i.inspected_at) <= Date.parse(latest!.created_at));
    check(guardrailRules[1], inspected && human(latest!.officer) && human(latest!.signer) &&
      Date.parse(latest!.signed_at) >= Date.parse(latest!.created_at) ? "pass" : "breach", [String(latest!.award_id)]);
  }
  const clarifications = all("common_clarifications", `SELECT id, case_reference FROM common_clarifications WHERE case_reference IN (${inCases}) ORDER BY created_at, id`, ...cases);
  if (clarifications.length) {
    const results = clarifications.map((c): CheckResult => {
      const members = all("offer_supplier_memberships", "SELECT supplier_org FROM offer_supplier_memberships WHERE tender_id = ?", c.case_reference).map((m) => m.supplier_org);
      const recipients = new Set(all("clarification_recipients", "SELECT organisation FROM clarification_recipients WHERE clarification_id = ?", c.id).map((r) => r.organisation));
      return !members.length ? "missing-evidence" : members.every((m) => recipients.has(m)) ? "pass" : "breach";
    });
    check(guardrailRules[2], results.includes("breach") ? "breach" : results.includes("missing-evidence") ? "missing-evidence" : "pass", clarifications.map((c) => String(c.id)));
  }
  const accepted = all("offer_submissions", "SELECT action_id, created_at FROM offer_submissions WHERE tender_id = ? AND accepted = 1 AND action_kind = 'submit' ORDER BY created_at", limitsTender);
  if (accepted.length) {
    const [tender] = all("offer_tenders", "SELECT deadline_at FROM offer_tenders WHERE tender_id = ?", limitsTender);
    check(guardrailRules[3], !tender ? "missing-evidence" : accepted.every((s) => Date.parse(s.created_at) <= Date.parse(tender.deadline_at)) ? "pass" : "breach",
      accepted.map((s) => String(s.action_id)));
  }
  // Access and disclosure logs are not examined by this report; the rule is listed so the gap stays visible.
  check(guardrailRules[4], "not-performed", []);

  let audit: UnitEvidence["audit"] = null;
  if (signed) {
    const approved = all("approvals", `SELECT 1 FROM approvals a JOIN versions v ON v.id = a.version_id
      WHERE v.case_reference = ? AND v.number = (SELECT MAX(number) FROM versions WHERE case_reference = ?)`, needCase, needCase).length > 0;
    const missing = [...(approved ? [] : ["approved current requirements"]),
      ...(kpi.publicationApplicable === true && !publications.length ? ["platform publication event"] : [])];
    const snapshots = all("offer_submission_evidence", `SELECT e.content_snapshot, e.content_sha256 FROM offer_submission_evidence e
      JOIN offer_submissions s ON s.action_id = e.action_id
      ${hasColumn("offer_submission_evidence", "tender_id") ? "AND s.tender_id = e.tender_id" : ""}
      WHERE s.tender_id IN (${inCases})`, ...cases);
    const mismatched = snapshots.filter((e) => sha256(String(e.content_snapshot)) !== e.content_sha256).length;
    audit = { status: missing.length ? "missing" : mismatched ? "failed" : snapshots.length ? "complete" : "not-performed",
      missing, verified: snapshots.length - mismatched, mismatched };
  }
  return {
    ...base, excluded: null, kpi, signed, agentRuns, checks, audit, bidsObserved, smeSubmissions, recordedAgentMode, assignmentIssue,
    bidders: responses.filter((r) => r.submittedAt).map((r) => r.id), startedResponses: responses.map((r) => r.id),
    escalations: all("escalations", `SELECT id, kind, status, mandatory_guardrail FROM escalations WHERE case_reference IN (${inCases}) ORDER BY raised_at, id`, ...cases)
      .map((e) => ({ id: String(e.id), kind: String(e.kind), status: String(e.status), mandatoryGuardrail: !!e.mandatory_guardrail })),
    // Incident escalations have no case association; the workspace-wide register cannot be attributed to this unit.
    incidents: [],
    observedEffort,
    disputeEvents: tables.has("review_application_events") && tables.has("review_application_coverage_events") ? {
      applications: all("review_application_events", "SELECT * FROM review_application_events WHERE case_reference = ? ORDER BY seq", needCase) as Application[],
      coverage: all("review_application_coverage_events", "SELECT * FROM review_application_coverage_events WHERE case_reference = ? ORDER BY seq", needCase) as Coverage[],
    } : null,
  };
}

export type WorkspaceReportingUnit = {
  kpi: Unit;
  buyerContext: string;
  competitive: boolean | null;
  caseContext: CaseProductContext | null;
  acceptedSubmissions: { actionId: string; organisation: string; acceptedAt: string; sme: "yes" | "no" | "unknown" }[];
  responseSources: { subject: string; source: string; recordedAt: string }[];
  applications: Application[];
  coverage: Coverage[];
};
export type WorkspaceReportingEvidence = {
  asOf: string;
  profile: "synthetic-or-test" | "empty";
  units: WorkspaceReportingUnit[];
};

/** Read only records belonging to the selected case, not similarly named tenders or other workspace cases. */
export function workspaceReportingEvidence(db: DatabaseSync, references: string[], asOf: string): WorkspaceReportingEvidence {
  if (!isKpiTimestamp(asOf)) throw new Error("An offset-qualified timestamp is required");
  const cutoff = Date.parse(asOf);
  const before = (value: unknown) => typeof value === "string" && isKpiTimestamp(value) && Date.parse(value) <= cutoff;
  const units: WorkspaceReportingUnit[] = [];
  for (const reference of [...new Set(references)]) {
    const row = db.prepare("SELECT created_at FROM cases WHERE reference = ?").get(reference);
    if (!row || !before(row.created_at)) continue;
    const contextRow = db.prepare("SELECT recorded_at FROM case_measurement_context WHERE case_reference = ?").get(reference);
    const context = contextRow && before(contextRow.recorded_at) ? readCaseProductContext(db, reference) : null;
    const publications = db.prepare(`SELECT created_at FROM notice_events WHERE case_reference = ?
      AND type = 'platform-publication' ORDER BY id`).all(reference)
      .filter((r) => before(r.created_at))
      .map((r) => ({ instant: String(r.created_at), recordedAt: String(r.created_at), source: sources.publication }));

    const awardColumns = db.prepare("PRAGMA table_info(award_decisions)").all();
    const awards = awardColumns.some((column) => column.name === "tender_id")
      ? db.prepare(`SELECT d.award_id, d.created_at, s.signed_at FROM award_decisions d
        LEFT JOIN award_signatures s ON s.award_id = d.award_id WHERE d.tender_id = ? ORDER BY julianday(d.created_at), d.id`)
        .all(reference).filter((r) => before(r.created_at)) : [];
    const latest = awards.at(-1);
    const signedAt = latest && before(latest.signed_at) && Date.parse(String(latest.signed_at)) >= Date.parse(String(latest.created_at))
      ? String(latest.signed_at) : null;
    const signatures = signedAt ? [{ instant: signedAt, recordedAt: signedAt, source: sources.signature }] : [];

    const attemptRows = db.prepare(`SELECT s.action_id, s.supplier_org, s.created_at, s.action_kind, s.accepted,
      c.resolved_at FROM offer_submissions s LEFT JOIN offer_confirmations c
      ON c.tender_id = s.tender_id AND c.action_id = s.action_id
      WHERE s.tender_id = ? ORDER BY julianday(s.created_at), s.rowid`).all(reference).filter((r) => before(r.created_at));
    const responses = new Map<string, Unit["responses"][number]>();
    const responseSources: WorkspaceReportingUnit["responseSources"] = [];
    const start = (subject: string, startedAt: string, submittedAt: string | null, source: string, recordedAt: string,
      submittedRecordedAt = recordedAt, submittedSource = source) => {
      const current = responses.get(subject);
      if (!current) responses.set(subject, { id: subject, startedAt, submittedAt, effortCompleteAt: null,
        startedRecordedAt: recordedAt, startedSource: source,
        submittedRecordedAt: submittedAt ? submittedRecordedAt : null, submittedSource: submittedAt ? submittedSource : null });
      else {
        if (Date.parse(startedAt) < Date.parse(current.startedAt) ||
          (Date.parse(startedAt) === Date.parse(current.startedAt) &&
            Date.parse(recordedAt) < Date.parse(current.startedRecordedAt ?? current.startedAt))) {
          current.startedAt = startedAt;
          current.startedRecordedAt = recordedAt;
          current.startedSource = source;
        }
        if (submittedAt && (!current.submittedAt || Date.parse(submittedAt) < Date.parse(current.submittedAt) ||
          (Date.parse(submittedAt) === Date.parse(current.submittedAt) &&
            Date.parse(submittedRecordedAt) < Date.parse(current.submittedRecordedAt ?? current.submittedAt)))) {
          current.submittedAt = submittedAt;
          current.submittedRecordedAt = submittedRecordedAt;
          current.submittedSource = submittedSource;
        }
      }
      responseSources.push({ subject, source, recordedAt });
    };
    const acceptedSubmissions: WorkspaceReportingUnit["acceptedSubmissions"] = [];
    for (const attempt of attemptRows) {
      const subject = String(attempt.supplier_org), createdAt = String(attempt.created_at);
      const acceptedAt = attempt.resolved_at && isKpiTimestamp(String(attempt.resolved_at)) &&
        Date.parse(String(attempt.resolved_at)) > Date.parse(createdAt) ? String(attempt.resolved_at) : createdAt;
      const accepted = attempt.accepted === 1 && attempt.action_kind === "submit" && before(acceptedAt);
      start(subject, createdAt, accepted ? acceptedAt : null, "workspace offer submission attempt", createdAt,
        acceptedAt, "workspace accepted offer action");
      if (!accepted) continue;
      const confirmation = db.prepare(`SELECT status, recorded_at FROM response_sme_confirmations
        WHERE tender_id = ? AND organisation = ? AND action_id = ?`)
        .get(reference, subject, String(attempt.action_id));
      const sme = confirmation && before(confirmation.recorded_at) &&
        Date.parse(String(confirmation.recorded_at)) <= Date.parse(createdAt)
        ? confirmation.status as "yes" | "no" | "unknown" : "unknown";
      acceptedSubmissions.push({ actionId: String(attempt.action_id), organisation: subject, acceptedAt, sme });
    }
    acceptedSubmissions.sort((a, b) => Date.parse(a.acceptedAt) - Date.parse(b.acceptedAt));
    for (const observation of db.prepare(`SELECT subject, started_at, submitted_at, recorded_at, source
      FROM reporting_response_observations WHERE case_reference = ? ORDER BY rowid`).all(reference)) {
      if (!before(observation.recorded_at) || !before(observation.started_at) ||
        Date.parse(String(observation.started_at)) > Date.parse(String(observation.recorded_at))) continue;
      const submittedAt = before(observation.submitted_at) &&
        Date.parse(String(observation.submitted_at)) <= Date.parse(String(observation.recorded_at)) &&
        Date.parse(String(observation.submitted_at)) >= Date.parse(String(observation.started_at))
        ? String(observation.submitted_at) : null;
      start(String(observation.subject), String(observation.started_at), submittedAt, String(observation.source), String(observation.recorded_at));
    }
    const effortRows = db.prepare("SELECT * FROM effort_reports WHERE case_reference = ? ORDER BY rowid").all(reference)
      .filter((r) => before(r.recorded_at));
    const complete = new Map(db.prepare(`SELECT subject, declared_at FROM effort_completeness
      WHERE case_reference = ?`).all(reference).filter((r) => before(r.declared_at))
      .map((r) => [String(r.subject), String(r.declared_at)]));
    for (const r of effortRows) if (r.subject !== "buyer" && !responses.has(String(r.subject)))
      start(String(r.subject), String(r.recorded_at), null, "workspace supplier effort declaration", String(r.recorded_at));
    for (const response of responses.values()) response.effortCompleteAt = complete.get(response.id) ?? null;

    const applicationRows = db.prepare("SELECT * FROM review_application_events WHERE case_reference = ? ORDER BY seq")
      .all(reference).filter((r) => before(r.recorded_at)) as Application[];
    const coverageRows = db.prepare("SELECT * FROM review_application_coverage_events WHERE case_reference = ? ORDER BY seq")
      .all(reference).filter((r) => before(r.recorded_at)) as Coverage[];
    const fact = (table: string) => {
      if (!db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(table)) return null;
      const found = db.prepare(`SELECT * FROM ${table} WHERE case_reference = ?`).get(reference);
      return found && before(found.recorded_at) ? found : null;
    };
    const initiationUnobserved = fact("case_initiation_unobserved");
    const applicability = fact("case_publication_applicability");
    const population = fact("case_response_population");
    units.push({
      kpi: {
        id: reference, workflow: context?.workflow ?? "unknown-workflow", unit: context?.unitType ?? "unknown",
        createdAt: String(row.created_at), buyerEffortCompleteAt: complete.get("buyer") ?? null,
        signatureCompleteAt: signedAt,
        publicationApplicable: applicability ? applicability.applicable === 1 : publications.length ? true : null,
        initiation: initiationUnobserved ? []
          : [{ instant: String(row.created_at), recordedAt: String(row.created_at), source: sources.initiation }],
        publications, signatures, responses: [...responses.values()],
        responsePopulationCompleteAt: population && before(population.complete_at) ? String(population.complete_at) : null,
        effort: effortRows.map((r) => ({ id: String(r.id), subject: String(r.subject), hours: Number(r.hours),
          kind: r.kind as "measured" | "stubbed-estimate",
          source: `${r.source}; activity: ${r.activity}; declared by ${r.actor}`, recordedAt: String(r.recorded_at),
          ...(r.supersedes ? { supersedes: String(r.supersedes) } : {}) })),
      },
      buyerContext: context?.buyerContext ?? "unknown-buyer-context", competitive: context?.competitive ?? null,
      caseContext: context, acceptedSubmissions, responseSources,
      applications: [...new Map(applicationRows.map((r) => [r.id, r])).values()],
      coverage: coverageRows.length ? [coverageRows[coverageRows.length - 1]] : [],
    });
  }
  const recordedProfile = db.prepare("SELECT profile FROM workspace_data_profile WHERE id = 1").get();
  if (recordedProfile?.profile !== "empty" && recordedProfile?.profile !== "synthetic") {
    throw new Error("Reporting requires a classified workspace profile");
  }
  const profile = recordedProfile.profile === "synthetic" ? "synthetic-or-test" as const : "empty" as const;
  return { asOf, profile, units };
}

export function loadCampaign(manifestPath: string): Campaign {
  const manifest = JSON.parse(readFileSync(manifestPath, "utf8")) as CampaignManifest;
  if (manifest.synthetic !== true) throw new Error("Only synthetic campaign exports are accepted");
  const seen = new Set<string>();
  const units = manifest.units.map((declared) => {
    const id = declared.workspace ?? `${declared.case}:${declared.mode ?? "unspecified-mode"}`;
    if (seen.has(id)) throw new Error(`Duplicate campaign unit ${id}`);
    seen.add(id);
    const path = resolve(dirname(manifestPath), declared.image);
    const digest = sha256(readFileSync(path));
    const base = { id, case: declared.case, mode: declared.mode ?? "unspecified-mode", workflow: "unknown-workflow",
      unitType: declared.unit ?? "procedure" as const, buyerContext: "unknown-buyer-context",
      competitive: null, agentAssisted: declared.agentAssisted ?? null, bidsObserved: true, caseContext: null, smeSubmissions: [],
      recordedAgentMode: null, assignmentIssue: "Workspace image not assessed.",
      declared: { scenario: declared.scenario ?? null, journeyStatus: declared.journeyStatus ?? null,
        plannedEnding: declared.plannedEnding ?? null, observedEnding: declared.observedEnding ?? null },
      image: { file: declared.image, sha256: digest, declaredSha256: declared.imageSha256 ?? null },
      bidders: [], startedResponses: [], signed: false, agentRuns: [], checks: [], audit: null, escalations: [], incidents: [],
      observedEffort: [],
      disputeEvents: null,
      limitations: [
        ...(declared.imageSha256 ? [] : ["The manifest declares no image digest; the image was not verified against one."]),
        ...(declared.journeyStatus && declared.journeyStatus !== "completed" ? [`Run ${id} is declared ${declared.journeyStatus} by the campaign: ` +
          "its figures describe a partial run, and effort declared for it does not show that the work was done."] : []),
      ] };
    if (declared.imageSha256 && declared.imageSha256 !== digest) return { ...base, kpi: null, excluded: "image digest does not match the manifest" };
    const db = new DatabaseSync(path, { readOnly: true });
    try { return readUnit(db, declared, id, base); } finally { db.close(); }
  });
  return { manifest, units };
}

const byMode = (campaign: Campaign) => {
  const modes: Record<string, UnitEvidence[]> = {};
  for (const u of campaign.units) if (!u.excluded) (modes[u.mode] ??= []).push(u);
  return modes;
};
const excluded = (campaign: Campaign) => campaign.units.filter((u) => u.excluded).map((u) => ({ id: u.id, mode: u.mode, reason: u.excluded! }));

export function smeByBidderAsOf(unit: UnitEvidence, asOf: string): Record<string, BidderSme> {
  const cutoff = Date.parse(asOf), result: Record<string, BidderSme> = {};
  for (const { organisation, ...submission } of unit.smeSubmissions)
    if (Date.parse(submission.acceptedAt) <= cutoff &&
      (!result[organisation] || Date.parse(submission.acceptedAt) >= Date.parse(result[organisation].acceptedAt)))
      result[organisation] = submission;
  return result;
}

export const kpiLimitations = [
  "Synthetic tenders only; these are not measurements of Estonian procurement.",
  "Effort is self-declared in the workspace by synthetic officers and suppliers. Reports marked stubbed-estimate are labelled estimates, not measurements.",
  "Observed effort is focused, visible browser time with a 60-second idle cutoff; it is a separate signal, not proof of work performed or a replacement for self-reports.",
  "Employee monitoring lawful basis, approved privacy notice and retention are unresolved; real-user collection is not approved.",
  "Initiation is the workspace case creation; the earlier emergence of the need is not observed.",
  "The last required signature is the officer's simulated award signature; no supplier countersignature or contract signature exists in the product.",
  "A started response is a supplier with a submission attempt or a declared effort report; drafts that never reached the workspace are not observed.",
  "Each run composes fixed fixture stages (need case, limits tender, review tender); the award stage uses the seeded review-tender offers, not the offers submitted in the same run.",
  "Publication applicability may be declared by the synthetic campaign, not established by product evidence or a legal determination.",
  "Scripted and model-driven runs of one synthetic tender are separate datasets and must not be added together.",
];

export function campaignKpis(campaign: Campaign, asOf = campaign.manifest.exportedAt) {
  const datasets = Object.fromEntries(Object.entries(byMode(campaign)).map(([mode, units]) => [mode, calculateKpis(units.map((u) => u.kpi!), asOf)]));
  const observedEffort = Object.fromEntries(Object.entries(byMode(campaign)).map(([mode, units]) =>
    [mode, observedEffortSummary(units, datasets[mode].units, asOf)]));
  const agentArms = Object.fromEntries(Object.entries(byMode(campaign)).map(([mode, units]) => [mode,
    Object.fromEntries((["off", "assisted"] as const).map((arm) => [arm,
      calculateKpis(units.filter((u) => u.recordedAgentMode === arm).map((u) => u.kpi!), asOf)]))]));
  return { campaign: campaign.manifest.campaign, synthetic: true, scope: "synthetic-controlled-implementation", asOf,
    source: "campaign workspace images; workflow and buyer context are product case records where available", datasets, observedEffort, agentArms,
    agentArmUnclassified: campaign.units.filter((u) => !u.excluded && !u.recordedAgentMode)
      .map((u) => ({ id: u.id, mode: u.mode, reason: u.assignmentIssue })),
    runs: campaign.units.map((u) => ({ id: u.id, mode: u.mode, workflow: u.workflow, ...u.declared, signedAwardInImage: u.excluded ? null : u.signed })),
    excludedUnits: excluded(campaign), limitations: [...kpiLimitations,
      "Agent arms use recorded assignments on every linked case, not the manifest flag. Assignment alone does not establish matching or prove the absence of all external agent activity.",
      ...new Set(campaign.units.flatMap((u) => u.limitations))] };
}
export type CampaignKpiReport = ReturnType<typeof campaignKpis>;

const ratio = (n: number, d: number) => d ? `${n}/${d}` : "not-applicable";
const sum = (values: number[]) => values.reduce((a, b) => a + b, 0);

function observedEffortSummary(units: UnitEvidence[], measured: ReturnType<typeof calculateKpis>["units"], asOf: string) {
  const cutoff = Date.parse(asOf);
  const measuredIds = new Set(measured.map((unit) => unit.id));
  const observations = units.filter((unit) => measuredIds.has(unit.id)).flatMap((unit) => unit.observedEffort
    .filter((event) => {
      const recorded = Date.parse(event.recordedAt);
      if (!Number.isFinite(recorded) || !Number.isSafeInteger(event.activeSeconds) ||
        event.activeSeconds < 1 || event.activeSeconds > 60) throw new Error("Invalid observed effort evidence");
      return recorded <= cutoff;
    }).map((event) => ({ ...event, unit: unit.id, caseReference: unit.case })));
  const buyerEvents = observations.filter((event) => event.subject === "buyer");
  const supplierEvents = observations.filter((event) => event.subject !== "buyer");
  const activitySummary = (events: typeof observations) => {
    const groups = new Map<string, typeof observations>();
    for (const event of events) groups.set(event.activity, [...(groups.get(event.activity) ?? []), event]);
    return [...groups].sort(([a], [b]) => a.localeCompare(b)).map(([activity, entries]) => ({
      activity, activeSeconds: sum(entries.map((event) => event.activeSeconds)),
      cases: new Set(entries.map((event) => event.caseReference)).size, users: new Set(entries.map((event) => event.actor)).size,
    }));
  };
  const buyerUnits = new Set(buyerEvents.map((event) => event.unit));
  const supplierResponses = new Map<string, { unit: string; subject: string }>();
  for (const unit of measured) for (const response of unit.responses)
    supplierResponses.set(`${unit.id}:${response.id}`, { unit: unit.id, subject: response.id });
  for (const event of supplierEvents) supplierResponses.set(`${event.unit}:${event.subject}`, {
    unit: event.unit, subject: event.subject,
  });
  const observedSupplierResponses = new Set(supplierEvents.map((event) => `${event.unit}:${event.subject}`));
  const responseGroups = new Map<string, typeof supplierEvents>();
  for (const event of supplierEvents) {
    const key = `${event.unit}:${event.subject}:${event.responseReference ?? ""}:${event.activity}`;
    responseGroups.set(key, [...(responseGroups.get(key) ?? []), event]);
  }
  const seconds = (events: typeof observations) => events.length ? sum(events.map((event) => event.activeSeconds)) : null;
  const supplierSeconds = seconds(supplierEvents);
  return {
    buyer: { applicable: measured.length, observed: buyerUnits.size, missing: measured.length - buyerUnits.size,
      coverage: ratio(buyerUnits.size, measured.length), activeSeconds: seconds(buyerEvents),
      activeHours: buyerEvents.length ? sum(buyerEvents.map((event) => event.activeSeconds)) / 3600 : null,
      byActivity: activitySummary(buyerEvents) },
    supplier: { started: supplierResponses.size, observed: observedSupplierResponses.size,
      missing: supplierResponses.size - observedSupplierResponses.size, coverage: ratio(observedSupplierResponses.size, supplierResponses.size),
      activeSeconds: supplierSeconds, activeHours: supplierSeconds === null ? null : supplierSeconds / 3600,
      responseGranularity: "supplier response in the existing campaign population; time is grouped from offer versions",
      byActivity: activitySummary(supplierEvents),
      byResponse: [...responseGroups].sort(([a], [b]) => a.localeCompare(b)).map(([, events]) => ({
        case: events[0].caseReference, organisation: events[0].subject, responseReference: events[0].responseReference,
        activity: events[0].activity, activeSeconds: sum(events.map((event) => event.activeSeconds)),
        users: new Set(events.map((event) => event.actor)).size,
      })) },
  };
}

function checkSummary(checks: GuardrailCheck[]) {
  const applicable = checks.filter((c) => c.applicable === true);
  const count = (result: CheckResult) => applicable.filter((c) => c.result === result).length;
  const resultsReturned = count("pass") + count("breach") + count("inconclusive");
  return { applicable: applicable.length, unknownApplicability: checks.filter((c) => c.applicable === null).length, resultsReturned,
    passes: count("pass"), breaches: count("breach"), inconclusive: count("inconclusive"), missingEvidence: count("missing-evidence"),
    notPerformed: count("not-performed"), coverage: ratio(resultsReturned, applicable.length), complianceAssessment: "unknown" };
}

function guardrailSummary(units: UnitEvidence[]) {
  const checks = units.flatMap((u) => u.checks);
  const audits = units.flatMap((u) => u.audit ? [u.audit] : []);
  const count = (status: string) => audits.filter((a) => a.status === status).length;
  const escalations = units.flatMap((u) => u.escalations);
  const statuses: Record<string, number> = {};
  for (const e of escalations) statuses[e.status] = (statuses[e.status] ?? 0) + 1;
  return {
    checks: Object.fromEntries(guardrailRules.map((rule) => [rule, checkSummary(checks.filter((c) => c.rule === rule))])),
    audit: { applicableConcludedUnits: audits.length, complete: count("complete"), missing: count("missing"),
      notPerformed: count("not-performed"), failed: count("failed"), integrityCheck: "SHA-256 of stored offer evidence snapshots only" },
    escalations: { total: escalations.length, mandatoryGuardrail: escalations.filter((e) => e.mandatoryGuardrail).length, byStatus: statuses },
    incidents: { recorded: "unknown", suspected: "unknown", confirmed: "unknown",
      classification: "the incident register has no case association or suspected/confirmed classification" },
  };
}

export function campaignOutcomes(campaign: Campaign, asOf = campaign.manifest.exportedAt) {
  const kpis = campaignKpis(campaign, asOf);
  const measured = new Map(Object.values(kpis.datasets).flatMap((dataset) => dataset.units.map((unit) => [unit.id, unit] as const)));
  const included = campaign.units.filter((unit) => !unit.excluded && measured.has(unit.id));
  const smeEvidence = new Map(included.map((unit) => [unit.id, smeByBidderAsOf(unit, asOf)] as const));
  const bidders = (unit: UnitEvidence) => measured.get(unit.id)!.responses.filter((response) => response.submitted).map((response) => response.id);
  const sme = (unit: UnitEvidence, organisation: string) => smeEvidence.get(unit.id)?.[organisation]?.status ?? "unknown";
  const outcomes: Record<string, Record<string, Record<string, unknown>>> = {};
  const guardrails: Record<string, unknown> = {}, effort: Record<string, unknown> = {};
  for (const [mode, allUnits] of Object.entries(byMode(campaign))) {
    const units = allUnits.filter((unit) => measured.has(unit.id));
    const workflows: Record<string, Record<string, unknown>> = outcomes[mode] = {};
    const groups = new Map<string, UnitEvidence[]>();
    for (const u of units) groups.set(JSON.stringify([u.workflow, u.buyerContext]), [...(groups.get(JSON.stringify([u.workflow, u.buyerContext])) ?? []), u]);
    const contexts: Record<string, Record<string, unknown>> = {};
    for (const [key, group] of groups) {
      const [workflow, buyer] = JSON.parse(key) as [string, string];
      // A run the campaign declares not completed may have stopped before its offer stage: its bids are unknown, not zero.
      const partial = (u: UnitEvidence) => u.declared.journeyStatus !== null && u.declared.journeyStatus !== "completed";
      const competitive = group.filter((u) => u.competitive === true && u.bidsObserved && !partial(u));
      const unknownCompetition = group.filter((u) => u.competitive === null || (u.competitive === true && (!u.bidsObserved || partial(u)))).length;
      const statuses = competitive.flatMap((u) => bidders(u).map((b) => sme(u, b)));
      const yes = statuses.filter((s) => s === "yes").length, no = statuses.filter((s) => s === "no").length;
      const knownBidUnits = competitive.filter((u) => bidders(u).some((b) => sme(u, b) === "yes")).length;
      const unknownUnits = competitive.filter((u) => !bidders(u).some((b) => sme(u, b) === "yes") && bidders(u).some((b) => sme(u, b) === "unknown")).length;
      const one = competitive.filter((u) => bidders(u).length === 1).length;
      const runs = group.flatMap((u) => u.agentRuns);
      const disputeSnapshot = { applications: [] as Application[], coverage: [] as Coverage[] };
      for (const unit of group) {
        const events = unit.disputeEvents;
        if (!events) continue;
        const before = (row: { recorded_at: string }) => Date.parse(row.recorded_at) <= Date.parse(asOf);
        const applications = new Map(events.applications.filter(before).map((row) => [row.id, { ...row, case_reference: unit.id }]));
        disputeSnapshot.applications.push(...applications.values());
        const coverage = events.coverage.filter(before).at(-1);
        if (coverage) disputeSnapshot.coverage.push({ ...coverage, case_reference: unit.id });
      }
      const agentSummary = (items: AgentRun[]) => {
        const decided = items.filter((r) => r.decision !== null);
        const rejected = decided.filter((r) => r.decision === "rejected").length;
        return { runs: items.length, pendingDecision: items.filter((r) => r.status === "proposed" && r.decision === null).length,
          approved: decided.length - rejected, rejected, applied: items.filter((r) => r.applied).length,
          held: items.filter((r) => r.status === "held").length, failed: items.filter((r) => r.status === "failed").length,
          blocked: items.filter((r) => r.status === "blocked").length, finalized: decided.length,
          rejectedFraction: ratio(rejected, decided.length), materiallyChangedAfterApproval: "not-observable",
          agentComputeSeconds: sum(items.map((r) => r.durationMs)) / 1000 };
      };
      (workflows[workflow] ??= {})[buyer] = {
        units: group.length,
        competition: { applicable: competitive.length, unknownApplicability: unknownCompetition,
          directAwardsExcluded: group.filter((u) => u.competitive === false).length,
          bidderCountsByUnit: Object.fromEntries(competitive.map((u) => [u.id, bidders(u).length])), submittedBidders: statuses.length,
          exactlyOne: one, zeroBids: competitive.filter((u) => bidders(u).length === 0).length,
          exactlyOneFraction: unknownCompetition ? "unknown" : ratio(one, competitive.length),
          startedNotSubmitted: sum(competitive.map((u) => measured.get(u.id)!.responses.length - bidders(u).length)),
          sme: { yes, no, unknown: statuses.length - yes - no, knownBidUnits, unknownUnits,
            participationFraction: unknownUnits || unknownCompetition ? "unknown" : ratio(knownBidUnits, competitive.length),
            knownBidderShare: ratio(yes, yes + no), statusSource: "product response reconfirmation; not a register determination" } },
        disputes: { register: group.every((unit) => unit.disputeEvents !== null) ? "present" : "incomplete",
          ...disputeSummary(group.map((unit) => unit.id), disputeSnapshot),
          note: "Coverage and challengeability are officer declarations; missing declarations are not zero disputes." },
        agent: { ...agentSummary(runs), byAgent: Object.fromEntries([...new Set(runs.map((r) => r.agent))].sort()
          .map((agent) => [agent, agentSummary(runs.filter((r) => r.agent === agent))])),
          note: "Agent compute time is not human effort." },
      };
      (contexts[workflow] ??= {})[buyer] = guardrailSummary(group);
    }
    guardrails[mode] = { ...guardrailSummary(units), byContext: contexts };
    const report = kpis.datasets[mode];
    const buyers = report.units.map((u) => u.buyer), responses = report.units.flatMap((u) => u.responses);
    const reported = (items: { hours: number | null }[]) => items.filter((x) => x.hours !== null).length;
    effort[mode] = {
      buyer: { applicable: buyers.length, reported: reported(buyers), missing: buyers.length - reported(buyers),
        coverage: ratio(reported(buyers), buyers.length), missingValue: "not-reported-not-zero" },
      supplier: { started: responses.length, submitted: responses.filter((r) => r.submitted).length,
        notSubmitted: responses.filter((r) => !r.submitted).length, reported: reported(responses.map((r) => r.effort)),
        missing: responses.length - reported(responses.map((r) => r.effort)),
        coverage: ratio(reported(responses.map((r) => r.effort)), responses.length), missingValue: "not-reported-not-zero" },
      observed: kpis.observedEffort[mode],
    };
  }
  return {
    campaign: campaign.manifest.campaign, synthetic: true, scope: "synthetic-controlled-implementation", asOf,
    calculationVersion: "campaign-outcome-v1",
    source: "campaign workspace images; case context and response SME status are product records where available",
    population: { declaredUnits: campaign.units.length, includedUnits: included.length, excludedUnits: excluded(campaign),
      byMode: Object.fromEntries(Object.entries(byMode(campaign)).map(([mode, units]) => [mode, units.filter((u) => measured.has(u.id)).length])),
      note: "Scripted and model-driven runs of the same synthetic tender are reported separately and are not added together." },
    outcomes, effort, guardrails,
    limitations: ["Zero observed breaches is not proof of compliance; every compliance assessment is unknown.",
      "Guardrail checks are record-consistency checks run by this report over the exported images, not an independent audit.",
      "Agent, guardrail, audit, escalation and incident summaries use the full exported images, not a historical snapshot at asOf.",
      ...kpis.limitations],
    provenance: { units: included.map((u) => ({ id: u.id, case: u.case, mode: u.mode, workflow: u.workflow, buyerContext: u.buyerContext,
      image: u.image, competitive: u.competitive, caseContext: u.caseContext, bidders: bidders(u), smeByBidder: smeEvidence.get(u.id),
      startedResponses: measured.get(u.id)!.responses.map((response) => response.id),
      agentRuns: u.agentRuns.map(({ runId, agent, status, decision, applied }) => ({ runId, agent, status, decision, applied })),
      checks: u.checks, audit: u.audit, escalations: u.escalations, incidents: u.incidents })) },
  };
}

export type CostActuals = { source: string; retrievedAt: string; currency: string; period: { from: string; to: string };
  resourceGroups: { name: string; cost: number }[]; total: number; notes?: string[] };

export function campaignBusinessCase(campaign: Campaign, costs: CostActuals | null, asOf = campaign.manifest.exportedAt) {
  const kpis = campaignKpis(campaign, asOf);
  const classes = Object.entries(byMode(campaign)).flatMap(([mode, units]) => {
    const report = kpis.datasets[mode];
    const measuredIds = new Set(report.units.map((unit) => unit.id));
    const groups = new Map<string, UnitEvidence[]>();
    for (const u of units) if (measuredIds.has(u.id))
      groups.set(JSON.stringify([u.workflow, u.unitType, u.buyerContext]), [...(groups.get(JSON.stringify([u.workflow, u.unitType, u.buyerContext])) ?? []), u]);
    return [...groups].map(([key, group]) => {
      const [workflow, unitType, buyerContext] = JSON.parse(key) as string[];
      const measured = report.units.filter((m) => group.some((u) => u.id === m.id));
      const summary = (items: { hours: number | null; measuredHours: number | null; estimatedHours: number | null }[]) => {
        const known = items.filter((x) => x.hours !== null);
        return { reportedActiveHours: known.length ? sum(known.map((x) => x.hours!)) : "unknown" as const,
          measuredHours: known.length ? sum(known.map((x) => x.measuredHours!)) : "unknown" as const,
          labelledEstimateHours: known.length ? sum(known.map((x) => x.estimatedHours!)) : "unknown" as const,
          reported: known.length, missing: items.length - known.length,
          coveragePercent: items.length ? 100 * known.length / items.length : "unknown" as const };
      };
      const buyer = summary(measured.map((m) => m.buyer)), responses = measured.flatMap((m) => m.responses);
      const supplier = summary(responses.map((r) => r.effort));
      const observed = observedEffortSummary(group, measured, asOf);
      const observedEffort = {
        buyer: { applicable: observed.buyer.applicable, observed: observed.buyer.observed,
          coveragePercent: group.length ? observed.buyer.observed * 100 / group.length : "unknown" as const,
          activeSeconds: observed.buyer.activeSeconds, activeHours: observed.buyer.activeHours },
        supplier: { applicableStartedResponses: observed.supplier.started, observed: observed.supplier.observed,
          coveragePercent: observed.supplier.started ? observed.supplier.observed * 100 / observed.supplier.started : "unknown" as const,
          activeSeconds: observed.supplier.activeSeconds, activeHours: observed.supplier.activeHours },
      };
      const timing = (pick: (m: typeof measured[number]) => { status: string; hours: number | null }) => {
        const hours = measured.map(pick).flatMap((t) => t.hours === null ? [] : [t.hours]).sort((a, b) => a - b);
        const statuses: Record<string, number> = {};
        for (const m of measured) if (pick(m).hours === null) statuses[pick(m).status] = (statuses[pick(m).status] ?? 0) + 1;
        return { observed: hours.length, hours, excluded: statuses };
      };
      const mean = (assisted: boolean) => {
        const hours = measured.filter((m) => group.find((u) => u.id === m.id)!.recordedAgentMode === (assisted ? "assisted" : "off")).flatMap((m) => m.buyer.hours === null ? [] : [m.buyer.hours]);
        return hours.length ? sum(hours) / hours.length : null;
      };
      const withAgent = mean(true), withoutAgent = mean(false);
      const comparable = withAgent !== null && withoutAgent !== null;
      const perUnit = typeof buyer.reportedActiveHours === "number" ? buyer.reportedActiveHours / buyer.reported : null;
      return { mode, workflow, unitType, buyerContext, units: group.length,
        buyerEffort: { ...buyer, applicable: measured.length, classification: "observation: self-declared synthetic effort" },
        supplierEffort: { ...supplier, applicableStartedResponses: responses.length, submitted: responses.filter((r) => r.submitted).length,
          unsubmitted: responses.filter((r) => !r.submitted).length, inGovernmentReturn: false,
          classification: "observation: self-declared synthetic effort" },
        observedEffort,
        speed: { fullFlowHours: timing((m) => m.fullFlow), publicationToSignatureHours: timing((m) => m.publicationToSignature),
          classification: "observation: synthetic run timestamps, not procurement lead times" },
        comparison: { agentRunMeanHours: comparable ? withAgent : "unknown", noAgentRunMeanHours: comparable ? withoutAgent : "unknown",
          differenceHours: comparable ? withoutAgent! - withAgent! : "unknown",
          comparator: comparable ? "synthetic no-agent runs in the same campaign; not a post-reform Estonian comparator" : "unknown",
          classification: "descriptive capacity, not cash", attribution: comparable ? "not established" : "unknown" },
        illustrative: { classification: "unweighted illustrative assumptions applied to synthetic declared hours", effortPercentages: [20, 35, 50],
          freedHoursPerUnit: perUnit === null ? "unknown" : [20, 35, 50].map((p) => perUnit * p / 100),
          automaticallyCountedAsCash: false, forecastOrExpectedReturn: false } };
    });
  });
  const observed = classes.filter((c) => c.buyerEffort.reported > 0);
  const included = campaign.units.filter((u) => !u.excluded);
  const breaches = included.flatMap((u) => u.checks).filter((c) => c.result === "breach").length;
  const failedAudits = included.filter((u) => u.audit?.status === "failed").length;
  // A synthetic campaign cannot meet any of these; they are stated so the conclusion follows from them.
  const decisionInputs = { representativeForNationalExtrapolation: false, comparableNoAgentComparator: false,
    cashMechanismEvidenced: false, programmeCostsComplete: false };
  const conditions: Record<keyof typeof decisionInputs, string> = {
    representativeForNationalExtrapolation: "evidence representative of Estonian procurement",
    comparableNoAgentComparator: "a comparable post-reform no-agent comparator",
    cashMechanismEvidenced: "an evidenced government cash saving", programmeCostsComplete: "complete programme costs" };
  const unmet = Object.entries(decisionInputs).filter(([, met]) => !met).map(([name]) => conditions[name as keyof typeof decisionInputs]);
  return {
    campaign: campaign.manifest.campaign, synthetic: true, scope: "synthetic-controlled-implementation", asOf,
    calculationVersion: "campaign-business-case-v1", classes,
    finance: { currency: costs?.currency ?? "unknown",
      controlledPhaseAzureCost: costs ? { classification: "observation", ...costs } : "unknown" as const,
      otherProgrammeCosts: "unknown", incrementalProgrammeCost: "unknown", evidencedGovernmentCashSavings: "unknown",
      supplierEffortInGovernmentReturn: false, freedHoursAutomaticallyCash: false, agentAttribution: "unknown",
      roi: "unknown", payback: "unknown", npv: "unknown",
      appraisal: { discountRatePercent: 4, horizonYears: 5, classification: "provisional assumption pending funder confirmation" } },
    priceAnalysis: { recordedAwards: campaign.units.filter((u) => u.signed).length, amountsShown: false,
      comparableQuantityAndQuality: "unknown", forecastPurchasePriceSavingsAsBenefit: false, attributablePriceSaving: "unknown" },
    planning: { effortPercentages: [20, 35, 50], adoptionYears: [3, 5, 7], classification: "unweighted illustrative assumptions",
      forecastOrExpectedReturn: false },
    nationalExtrapolation: { performed: false, measuredProcurementClasses: [],
      reason: "Synthetic tenders are not Estonian procurement data; no real workflow class was measured, so every class stays unquantified.",
      syntheticClassesExercised: [...new Set(classes.map((c) => `${c.workflow} (${c.unitType})`))].sort() },
    decisionInputs,
    stopSignals: { guardrailBreachesObserved: breaches, failedAuditIntegrityChecks: failedAudits,
      note: "Observed in synthetic runs; they call for investigation before further work, not for a rollout or stop decision by themselves." },
    conclusion: unmet.length
      ? `Further controlled work. A national rollout decision is not supported because these are missing: ${unmet.join("; ")}. ` +
        "Not proceeding is not supported either: no measured outcome shows the approach failing, only that it is unmeasured."
      : "The documented conditions for considering a national rollout decision are met; the decision itself remains with the owner.",
    register: {
      observations: [
        `Run timestamps, declared effort, bids, agent runs and guardrail records from ${included.length} synthetic tender runs`,
        ...(costs ? [`Azure cost actuals of ${costs.total} ${costs.currency} for ${costs.period.from} to ${costs.period.to} (${costs.source})`] : []),
        `Buyer effort was declared for ${observed.length} of ${classes.length} synthetic class and mode groups`],
      labelledEstimates: ["Effort reports of kind stubbed-estimate (shown as labelledEstimateHours)"],
      assumptions: ["20%, 35% and 50% effort changes and 3-, 5- and 7-year adoption paths (unweighted illustrations)",
        "4% real discount rate and five-year horizon (provisional)"],
      gaps: ["No measurement of real buyer or supplier effort", "No comparable post-reform no-agent comparator", "No evidenced government cash saving",
        "Programme costs other than Azure consumption (labour, licences, change management, national build and run)",
        ...(costs ? [] : ["Controlled-phase Azure cost actuals"]), "Returns: ROI, payback and NPV"],
    },
    limitations: [...kpiLimitations,
      "Guardrail, audit and recorded-award summaries use the full exported images, not a historical snapshot at asOf."],
  };
}
