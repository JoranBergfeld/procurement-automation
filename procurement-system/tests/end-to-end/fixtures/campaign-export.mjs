// Builds synthetic campaign exports in the campaign session's shape: one workspace image per tender run plus a manifest.
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { initializeWorkspace } from "../../../src/storage/initialize.ts";

const sha = (text) => createHash("sha256").update(text).digest("hex");

export function workspaceImage(directory, name, fill) {
  const path = join(directory, name);
  const db = new DatabaseSync(path);
  initializeWorkspace(db);
  const run = (sql, ...params) => db.prepare(sql).run(...params);
  const api = {
    needCase(reference, createdAt, { approved = true } = {}) {
      run("INSERT INTO cases VALUES (?, 'Synthetic need', 'officer-case-001', 1, ?)", reference, createdAt);
      run("INSERT INTO versions VALUES (?, ?, 1, 3, 'officer-case-001', NULL, ?)", `${reference}-REQ-V1`, reference, createdAt);
      if (approved) run("INSERT INTO approvals VALUES (?, 'officer-case-001', 'human', 1, ?)", `${reference}-REQ-V1`, createdAt);
    },
    caseContext(reference, at, { procedure, buyerType, competitive }) {
      const provenance = Object.fromEntries(["procedureType", "workflow", "buyerContext", "competitive"].map((field) =>
        [field, { source: "synthetic-product-record", method: "fixture", actor: "officer-case-001", recordedAt: at }]));
      run("INSERT INTO case_measurement_context VALUES (?, ?, ?, 'procedure', 'SYN-BUYER-001', ?, ?, ?, ?)",
        reference, procedure, procedure, buyerType, competitive === null ? null : Number(competitive), JSON.stringify(provenance), at);
    },
    publish(reference, at) {
      run("INSERT INTO notice_events (case_reference, version, type, actor, details, created_at) VALUES (?, 1, 'platform-publication', 'officer-case-001', '{}', ?)", reference, at);
    },
    submission(tender, organisation, at, status, { evidence = "Synthetic evidence", storedDigest } = {}) {
      const action = `${tender}-${organisation}-${at}`;
      run(`INSERT INTO offer_submissions (action_id, tender_id, supplier_org, actor_id, offer_version, signed_version, amount_eur,
        payload, evidence_ids_json, request_hash, status, accepted, signature_mode, secondary_confirmation,
        confirmation_within_timeout, acknowledged, reason, created_at, action_kind)
        VALUES (?, ?, ?, 'synthetic-supplier', 'v1', 'v1', 41000, 'SYNTH-CONFIDENTIAL offer text', '[]', 'h', ?, ?, 'simulated',
        'positive-simulated', 1, 1, '', ?, 'submit')`, action, tender, organisation, status, Number(status === "accepted"), at);
      if (status === "accepted") run(`INSERT INTO offer_submission_evidence
        (action_id, evidence_id, content_snapshot, content_sha256, tender_id) VALUES (?, 'E1', ?, ?, ?)`,
      action, evidence, storedDigest ?? sha(evidence), tender);
    },
    responseSme(tender, organisation, submittedAt, status) {
      run(`INSERT INTO response_sme_confirmations VALUES (?, ?, ?, ?, 'supplier-self-declaration',
        'response-reconfirmation', 'synthetic-supplier', ?)`,
      tender, organisation, `${tender}-${organisation}-${submittedAt}`, status, submittedAt);
    },
    award(decidedAt, signedAt, { inspectedAt = decidedAt, officer = "officer-case-001", tender = "SYN-REVIEW-001" } = {}) {
      run("INSERT INTO award_comparisons (comparison_id, input_hash, snapshot, created_by, created_at, tender_id) VALUES ('C1', 'h', '{}', ?, ?, ?)", officer, decidedAt, tender);
      if (inspectedAt) run("INSERT INTO award_inspections (comparison_id, officer, inspected_at, tender_id) VALUES ('C1', ?, ?, ?)", officer, inspectedAt, tender);
      run(`INSERT INTO award_decisions (award_id, comparison_id, supplier_org, reason, officer, created_at, tender_id)
        VALUES ('A1', 'C1', 'org-amber-pine', 'Synthetic reason', ?, ?, ?)`, officer, decidedAt, tender);
      if (signedAt) run("INSERT INTO award_signatures (award_id, officer, signed_at) VALUES ('A1', ?, ?)", officer, signedAt);
    },
    effort(reference, subject, hours, kind, at, { supersedes = null, id = `${subject}-${at}-${hours}` } = {}) {
      run(`INSERT INTO effort_reports VALUES (?, ?, ?, ?, ?, 'synthetic stage', 'explicit self-declared report in the workspace', ?, ?, ?)`,
        id, reference, subject, hours, kind, subject === "buyer" ? "officer-case-001" : "supplier-amber-pine", supersedes, at);
      return id;
    },
    effortComplete(reference, subject, at) { run("INSERT INTO effort_completeness VALUES (?, ?, 'synthetic-declarer', ?)", reference, subject, at); },
    agentRun(reference, id, agent, status, at, { outputHash = `out-${id}`, durationMs = 1200 } = {}) {
      run(`INSERT INTO agent_runs VALUES (?, ?, ?, 'v1', '{}', 'synthetic-model', 'officer-case-001', ?, NULL, '[]', 'in', ?, '{}', '[]', '[]',
        '{"totalTokens":100}', ?, ?, ?, '[]')`, id, reference, agent, status, outputHash, at, at, durationMs);
    },
    decision(runId, decision, by, at, outputHash = `out-${runId}`) {
      run("INSERT INTO agent_run_decisions (run_id, decision, decided_by, output_hash, note, decided_at) VALUES (?, ?, ?, ?, NULL, ?)", runId, decision, by, outputHash, at);
    },
    applied(runId, by, at) { run("INSERT INTO agent_run_applications VALUES (?, ?, ?)", runId, by, at); },
    clarification(tender, id, at, recipients) {
      run(`INSERT INTO common_clarifications
        (id, case_reference, question_id, text, actor, created_at, case_limits_version, policy_version, policy_source, policy_effective_from, approval_basis)
        VALUES (?, ?, 'Q1', 'Synthetic answer', 'officer-case-001', ?, 'case-limits-v1', 'p1', 'synthetic', NULL, NULL)`, id, tender, at);
      for (const organisation of recipients) run("INSERT INTO clarification_recipients VALUES (?, ?)", id, organisation);
    },
    escalation(reference, id, kind, status, mandatory, at) {
      run(`INSERT INTO escalations VALUES (?, ?, NULL, 'Synthetic reason', ?, ?, 'p1', 'procurement-reviewer', ?, 'case', 'officer-case-001', 'officer', ?, NULL)`,
        id, reference, kind, Number(mandatory), status, at);
    },
    sql: run,
  };
  fill(api);
  db.close();
  return { image: name, imageSha256: sha(readFileSync(path)) };
}

// Three tender runs: a published open procedure run twice (scripted, model-driven) and a direct below-threshold purchase.
export function syntheticCampaign() {
  const directory = mkdtempSync(join(tmpdir(), "campaign-export-"));
  const limits = "SYN-LIMIT-001", fixtures = (needCase) => ({ needCase, limitsTender: limits, reviewTender: "SYN-REVIEW-001" });
  const a = workspaceImage(directory, "open-scripted.sqlite", (w) => {
    w.needCase("TENDER-A-SYNTHETIC", "2026-12-01T08:00:00.000Z");
    w.caseContext("TENDER-A-SYNTHETIC", "2026-12-01T08:00:00.000Z",
      { procedure: "open-procedure", buyerType: "local-authority", competitive: true });
    w.publish("TENDER-A-SYNTHETIC", "2026-12-01T10:00:00.000Z");
    w.submission(limits, "org-amber-pine", "2026-12-01T12:00:00.000Z", "accepted");
    w.responseSme(limits, "org-amber-pine", "2026-12-01T12:00:00.000Z", "yes");
    w.submission(limits, "org-silver-birch", "2026-12-01T12:30:00.000Z", "retryable-failure");
    w.award("2026-12-02T08:00:00.000Z", "2026-12-02T10:00:00.000Z");
    const first = w.effort("TENDER-A-SYNTHETIC", "buyer", 3, "stubbed-estimate", "2026-12-01T09:00:00.000Z");
    w.effort("TENDER-A-SYNTHETIC", "buyer", 1, "stubbed-estimate", "2026-12-01T09:30:00.000Z", { supersedes: first });
    w.effort("TENDER-A-SYNTHETIC", "buyer", 0.5, "measured", "2026-12-02T10:30:00.000Z");
    w.effortComplete("TENDER-A-SYNTHETIC", "buyer", "2026-12-02T10:30:00.000Z");
    w.effort("TENDER-A-SYNTHETIC", "org-amber-pine", 2, "stubbed-estimate", "2026-12-01T12:10:00.000Z");
    w.effortComplete("TENDER-A-SYNTHETIC", "org-amber-pine", "2026-12-01T12:10:00.000Z");
    w.agentRun("TENDER-A-SYNTHETIC", "RUN-REQ", "requirement-structuring", "applied", "2026-12-01T08:05:00.000Z");
    w.decision("RUN-REQ", "approved", "officer-case-001", "2026-12-01T08:10:00.000Z");
    w.applied("RUN-REQ", "officer-case-001", "2026-12-01T08:11:00.000Z");
    w.agentRun("SYN-REVIEW-001", "RUN-EVAL-1", "evaluation", "rejected", "2026-12-02T07:00:00.000Z");
    w.decision("RUN-EVAL-1", "rejected", "officer-case-001", "2026-12-02T07:10:00.000Z");
    w.agentRun("SYN-REVIEW-001", "RUN-EVAL-2", "evaluation", "proposed", "2026-12-02T07:20:00.000Z");
    w.agentRun("TENDER-A-SYNTHETIC", "RUN-AUDIT", "audit-transparency", "failed", "2026-12-02T10:40:00.000Z", { outputHash: null });
    w.clarification(limits, "CL-1", "2026-12-01T11:00:00.000Z", ["org-amber-pine", "org-silver-birch"]);
    w.escalation("TENDER-A-SYNTHETIC", "ESC-1", "mandatory-guardrail", "Open", true, "2026-12-01T11:30:00.000Z");
  });
  const b = workspaceImage(directory, "open-model.sqlite", (w) => {
    w.needCase("TENDER-A-SYNTHETIC", "2026-12-01T09:00:00.000Z");
    w.caseContext("TENDER-A-SYNTHETIC", "2026-12-01T09:00:00.000Z",
      { procedure: "open-procedure", buyerType: "local-authority", competitive: true });
    w.publish("TENDER-A-SYNTHETIC", "2026-12-01T09:30:00.000Z");
    w.agentRun("TENDER-A-SYNTHETIC", "RUN-REQ", "requirement-structuring", "applied", "2026-12-01T09:05:00.000Z");
    w.applied("RUN-REQ", "officer-case-001", "2026-12-01T09:06:00.000Z");
    w.clarification(limits, "CL-1", "2026-12-01T09:40:00.000Z", ["org-amber-pine"]);
  });
  const c = workspaceImage(directory, "direct-scripted.sqlite", (w) => {
    w.needCase("TENDER-C-SYNTHETIC", "2026-12-03T08:00:00.000Z");
    w.caseContext("TENDER-C-SYNTHETIC", "2026-12-03T08:00:00.000Z",
      { procedure: "below-threshold", buyerType: "regional-authority", competitive: false });
    w.award("2026-12-03T19:00:00.000Z", "2026-12-03T20:00:00.000Z", { inspectedAt: null });
    w.effort("TENDER-C-SYNTHETIC", "buyer", 0.5, "stubbed-estimate", "2026-12-03T20:05:00.000Z");
    w.effortComplete("TENDER-C-SYNTHETIC", "buyer", "2026-12-03T20:05:00.000Z");
    w.submission(limits, "org-amber-pine", "2026-12-03T10:00:00.000Z", "accepted", { storedDigest: "0".repeat(64) });
    w.responseSme(limits, "org-amber-pine", "2026-12-03T10:00:00.000Z", "yes");
  });
  const open = { workflow: "open-procedure", unit: "procedure", buyerContext: "local-authority", publicationApplicable: true, competitive: true, agentAssisted: true };
  const manifest = {
    campaign: "TEST-CAMPAIGN", synthetic: true, exportedAt: "2026-12-04T00:00:00Z",
    units: [
      { case: "TENDER-A-SYNTHETIC", workspace: "ws-a-scripted", mode: "scripted", ...open, ...a, fixtures: fixtures("TENDER-A-SYNTHETIC") },
      { case: "TENDER-A-SYNTHETIC", workspace: "ws-a-model", mode: "model-driven", ...open, ...b, fixtures: fixtures("TENDER-A-SYNTHETIC") },
      { case: "TENDER-C-SYNTHETIC", workspace: "ws-c-scripted", mode: "scripted", workflow: "below-threshold", unit: "procedure",
        buyerContext: "regional-authority", publicationApplicable: false, competitive: false, agentAssisted: true, ...c, fixtures: fixtures("TENDER-C-SYNTHETIC") },
    ],
    suppliers: { "org-amber-pine": { sme: "yes" } },
  };
  const manifestPath = join(directory, "campaign-manifest.json");
  writeFileSync(manifestPath, JSON.stringify(manifest, null, 2));
  return { directory, manifestPath, manifest };
}
