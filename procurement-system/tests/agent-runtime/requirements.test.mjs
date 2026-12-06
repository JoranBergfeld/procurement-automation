import { test } from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { initializeWorkspace } from "../../src/storage/initialize.ts";
import { runAgent, decideProposal, qualificationAttemptFromRun } from "../../src/agent-runtime/runtime.ts";
import { InferenceUnavailable } from "../../src/agent-runtime/inference.ts";
import { buildQualificationReport } from "../../src/officer-workspace/qualification.ts";
import { readFile } from "node:fs/promises";
import { requirementStructuringAgent } from "../../src/agents/requirements.ts";
import { proposeRequirements, applyRequirementProposal } from "../../src/officer-workspace/requirements.ts";
import { requirementVersionId } from "../../src/officer-workspace/requirement-versioning.ts";
import { noticeContexts } from "../../src/campaign/fixtures/notice-contexts.ts";

const reply = {
  requirement: { description: "Standard notebooks for the fictional buyer", quantity: 10 },
  notice: { title: "Synthetic standard notebooks" },
  uncertainties: ["Confirm the quantity with the buyer before approval."],
};
const input = { need: "12 standard notebooks", caseReference: "CASE-001-SYNTHETIC", validationContext: "fixture", validationFacts: noticeContexts.fixture };

test("requirement version identifiers retain case scope and preserve existing identifiers", () => {
  const db = new DatabaseSync(":memory:");
  try {
    initializeWorkspace(db);
    assert.equal(requirementVersionId(db, "OPEN-CASE-SYNTHETIC", 1), "OPEN-CASE-SYNTHETIC-REQ-V1");
    assert.equal(requirementVersionId(db, "OPEN-CASE", 1), "OPEN-CASE-REQ-V1");
    assert.equal(requirementVersionId(db, "CASE-001-SYNTHETIC", 1), "CASE-001-REQ-V1");
    assert.equal(requirementVersionId(db, "CASE-001", 1), "case:CASE-001-REQ-V1");
    db.prepare("INSERT INTO cases VALUES (?, ?, ?, 1, ?)").run("LEGACY-SYNTHETIC", "Existing case", "officer", "2026-01-01");
    db.prepare("INSERT INTO versions VALUES (?, ?, 1, 1, ?, NULL, ?)").run("LEGACY-REQ-V1", "LEGACY-SYNTHETIC", "officer", "2026-01-01");
    assert.equal(requirementVersionId(db, "LEGACY-SYNTHETIC", 2), "LEGACY-REQ-V2");
    db.prepare("INSERT INTO cases VALUES (?, ?, ?, 1, ?)").run("CASE-002-SYNTHETIC", "Existing case", "officer", "2026-01-01");
    db.prepare("INSERT INTO versions VALUES (?, ?, 1, 1, ?, NULL, ?)").run("OLD-PREFIX-REQ-V1", "CASE-002-SYNTHETIC", "officer", "2026-01-01");
    assert.equal(requirementVersionId(db, "CASE-002-SYNTHETIC", 2), "OLD-PREFIX-REQ-V2");
    db.prepare("INSERT INTO cases VALUES (?, ?, ?, 1, ?)").run("EXISTING", "Existing case", "officer", "2026-01-01");
    db.prepare("INSERT INTO versions VALUES (?, ?, 1, 1, ?, NULL, ?)").run("CASE-001-REQ-V1", "EXISTING", "officer", "2026-01-01");
    assert.equal(requirementVersionId(db, "CASE-001-SYNTHETIC", 1), "case:CASE-001-SYNTHETIC-REQ-V1");
  } finally { db.close(); }
});

function setup(output = reply) {
  const db = new DatabaseSync(":memory:");
  initializeWorkspace(db);
  db.prepare("INSERT INTO cases VALUES (?, ?, ?, 1, ?)").run(
    "CASE-001-SYNTHETIC", input.need, "officer-case-001", new Date().toISOString());
  const calls = [];
  const inference = {
    binding: { provider: "azure-ai-foundry", deployment: "fake", modelName: "fake", modelVersion: "1", endpointHost: "fake.invalid" },
    async complete(request) {
      calls.push(request);
      if (output instanceof Error) throw output;
      return { content: typeof output === "string" ? output : JSON.stringify(output), servedModel: "fake", usage: null };
    },
  };
  return { db, calls, context: { db, inference, caseReference: "CASE-001-SYNTHETIC", requestedBy: "officer-case-001", requesterAuthorised: true } };
}

test("L2 structures the buyer need into a requirement and notice proposal, never an applied draft or approval", async () => {
  const { db, calls, context } = setup();
  try {
    const run = await runAgent(requirementStructuringAgent, input, context);
    assert.equal(run.status, "proposed");
    assert.equal(run.requiresHumanApproval, true);
    assert.deepEqual(run.output, reply);
    assert.deepEqual(run.proposals.map(({ action }) => action), ["prepare-requirements-draft", "prepare-notice-draft"]);
    assert.match(calls[0].messages[1].content, /<untrusted-input>[\s\S]*12 standard notebooks/);
    assert.doesNotMatch(calls[0].messages[1].content, /procurement@naidisvald\.example/);
    assert.equal(db.prepare("SELECT count(*) AS n FROM versions WHERE case_reference = 'CASE-001-SYNTHETIC'").get().n, 0);
    assert.equal(db.prepare("SELECT count(*) AS n FROM approvals WHERE version_id LIKE 'CASE-001-%'").get().n, 0);
    assert.equal(db.prepare("SELECT count(*) AS n FROM notices WHERE case_reference = 'CASE-001-SYNTHETIC'").get().n, 0);
  } finally { db.close(); }
});

test("a whitespace-only model notice fails local validation and cannot become a proposal", async () => {
  const { db, context } = setup({ ...reply, notice: { title: "   " } });
  try {
    const run = await runAgent(requirementStructuringAgent, input, context);
    assert.equal(run.status, "failed");
    assert.equal(run.reason, "invalid-output");
    assert.match(run.problems.join("; "), /BR-BT-00021-0022: 'Title' \(BT-21-Procedure\) is mandatory/);
    assert.equal(run.proposals, undefined);
  } finally { db.close(); }
});

test("only an exact human-approved L2 proposal creates versioned drafts; requirement and publication approvals remain separate", async () => {
  const { db, context } = setup();
  try {
    const run = await proposeRequirements(context, "fixture");
    assert.equal(run.status, "proposed");
    const request = { runId: run.runId, caseReference: context.caseReference, appliedBy: context.requestedBy, authorised: true };
    assert.deepEqual(await applyRequirementProposal(db, request), { status: "blocked", reason: "approval-missing" });
    assert.equal(db.prepare("SELECT count(*) AS n FROM versions WHERE case_reference = ?").get(context.caseReference).n, 0);
    assert.equal(db.prepare("SELECT count(*) AS n FROM notices WHERE case_reference = ?").get(context.caseReference).n, 0);
    assert.equal(decideProposal(db, {
      runId: run.runId, decidedBy: "agent:requirement-structuring", authorised: true, decision: "approved", outputHash: run.record.outputHash,
    }).reason, "approver-not-authorised");
    assert.equal(decideProposal(db, {
      runId: run.runId, decidedBy: context.requestedBy, authorised: true, decision: "approved", outputHash: "stale",
    }).reason, "stale-output-hash");
    assert.equal(decideProposal(db, {
      runId: run.runId, decidedBy: context.requestedBy, authorised: true, decision: "approved", outputHash: run.record.outputHash,
    }).status, "recorded");
    assert.equal((await applyRequirementProposal(db, { ...request, appliedBy: "agent:requirement-structuring" })).reason, "applier-not-authorised");
    assert.equal((await applyRequirementProposal(db, request)).status, "applied");
    const draft = db.prepare("SELECT * FROM versions WHERE case_reference = ?").get(context.caseReference);
    assert.equal(draft.id, "CASE-001-REQ-V1");
    assert.equal(draft.quantity, 10);
    assert.equal(draft.author, "requirements-agent-case-001");
    const structured = db.prepare("SELECT * FROM structured_requirements WHERE version_id = ?").get(draft.id);
    assert.equal(structured.description, reply.requirement.description);
    assert.deepEqual(JSON.parse(structured.uncertainties_json), reply.uncertainties);
    assert.equal(structured.run_id, run.runId);
    const notice = db.prepare("SELECT * FROM notices WHERE case_reference = ?").get(context.caseReference);
    assert.equal(notice.title, reply.notice.title);
    assert.equal(notice.requirements_version, draft.id);
    assert.equal(notice.published, 0);
    assert.equal(db.prepare("SELECT 1 FROM approvals WHERE version_id = ?").get(draft.id), undefined);
    assert.equal(db.prepare("SELECT 1 FROM notice_events WHERE case_reference = ? AND type LIKE 'local-validation-%'").get(context.caseReference), undefined);
    assert.equal((await applyRequirementProposal(db, request)).reason, "already-applied");
  } finally { db.close(); }
});

test("changed, revoked or unbound validation context invalidates an approved requirements proposal", async () => {
  for (const change of ["modify", "revoke", "legacy-unbound"]) {
    const { db, context } = setup();
    try {
      const run = await proposeRequirements(context, "fixture");
      assert.equal(run.status, "proposed");
      decideProposal(db, { runId: run.runId, decidedBy: context.requestedBy, authorised: true,
        decision: "approved", outputHash: run.record.outputHash });
      if (change === "modify") {
        db.prepare("UPDATE notice_validation_contexts SET context_json = ? WHERE id = 'fixture'")
          .run(JSON.stringify({ ...noticeContexts.fixture, cpv: "12345678" }));
      } else if (change === "revoke") {
        db.prepare("UPDATE notice_validation_contexts SET status = 'revoked' WHERE id = 'fixture'").run();
      } else {
        db.prepare("UPDATE requirement_proposal_inputs SET validation_context_hash = NULL WHERE run_id = ?").run(run.runId);
        db.prepare("UPDATE notice_validation_contexts SET status = 'revoked' WHERE id = 'fixture'").run();
      }
      assert.deepEqual(await applyRequirementProposal(db, {
        runId: run.runId, caseReference: context.caseReference, appliedBy: context.requestedBy, authorised: true,
      }), { status: "blocked", reason: "validation-context-changed" });
      assert.equal(db.prepare("SELECT 1 FROM versions WHERE case_reference = ?").get(context.caseReference), undefined);
    } finally { db.close(); }
  }
});

test("malformed, overreaching, incomplete and unavailable model results fail closed, including missing notice context", async () => {
  for (const [output, contextName, reason] of [
    ["not JSON", "fixture", "invalid-output"],
    [{ ...reply, requirement: { ...reply.requirement, quantity: 0 } }, "fixture", "invalid-output"],
    [{ ...reply, approved: true, action: "publish-notice" }, "fixture", "invalid-output"],
    [{ ...reply, notice: { title: "x".repeat(201) } }, "fixture", "invalid-output"],
    [{ ...reply, requirement: { ...reply.requirement, description: "  " } }, "fixture", "invalid-output"],
    [reply, "missing", "invalid-output"],
    [reply, "simple-unresolved", "invalid-output"],
    [new InferenceUnavailable("synthetic outage"), "fixture", "model-unavailable"],
  ]) {
    const { db, context } = setup(output);
    try {
      const run = await proposeRequirements(context, contextName);
      assert.equal(run.status, "failed");
      assert.equal(run.reason, reason);
      assert.equal(run.proposals, undefined);
      assert.equal(decideProposal(db, {
        runId: run.runId, decidedBy: context.requestedBy, authorised: true, decision: "approved", outputHash: run.record.outputHash,
      }).reason, "run-not-awaiting-approval");
      assert.equal((await applyRequirementProposal(db, {
        runId: run.runId, caseReference: context.caseReference, appliedBy: context.requestedBy, authorised: true,
      })).reason, contextName === "missing" ? "validation-context-changed" : "approval-missing");
      assert.equal(db.prepare("SELECT 1 FROM versions WHERE case_reference = ?").get(context.caseReference), undefined);
      assert.equal(db.prepare("SELECT 1 FROM notices WHERE case_reference = ?").get(context.caseReference), undefined);
    } finally { db.close(); }
  }
});

test("L2 policy denial escalates before approval and a newly denied action is rechecked before application", async () => {
  for (const phase of ["proposal", "application"]) {
    const { db, context } = setup();
    try {
      context.caseReference = "SYN-LIMIT-002";
      const prohibit = () => db.prepare("UPDATE system_limit_policies SET prohibited_actions_json = ? WHERE policy_version = 'policy-limits-v7'")
        .run(JSON.stringify(["prepare-notice-draft"]));
      if (phase === "proposal") prohibit();
      const run = await proposeRequirements(context, "fixture");
      if (phase === "proposal") {
        assert.equal(run.status, "held");
        assert.equal(run.proposals, undefined);
        assert.equal(run.policy[0].reason, "prohibited-by-policy");
        assert.ok(run.policy[0].escalationId);
        assert.equal(decideProposal(db, {
          runId: run.runId, decidedBy: context.requestedBy, authorised: true, decision: "approved", outputHash: run.record.outputHash,
        }).reason, "run-not-awaiting-approval");
      } else {
        assert.equal(run.status, "proposed");
        decideProposal(db, { runId: run.runId, decidedBy: context.requestedBy, authorised: true, decision: "approved", outputHash: run.record.outputHash });
        prohibit();
      }
      const before = db.prepare("SELECT id FROM versions WHERE case_reference = ?").all(context.caseReference);
      const applied = await applyRequirementProposal(db, {
        runId: run.runId, caseReference: context.caseReference, appliedBy: context.requestedBy, authorised: true,
      });
      assert.equal(applied.status, "blocked");
      assert.equal(applied.reason, phase === "proposal" ? "approval-missing" : "policy-blocked");
      assert.deepEqual(db.prepare("SELECT id FROM versions WHERE case_reference = ?").all(context.caseReference), before);
    } finally { db.close(); }
  }
});

test("#92 consumes L2 run evidence without inventing correctness, independent completion, cost or qualification", async () => {
  const approval = JSON.parse(await readFile(new URL("../../../oracle/approvals/CASE-001.json", import.meta.url)));
  for (const output of [reply, new InferenceUnavailable("synthetic outage")]) {
    const { db, context } = setup(output);
    try {
      const run = await proposeRequirements(context, "fixture");
      const attempt = qualificationAttemptFromRun(db, run.runId, {
        caseId: "CASE-001", path: "scripted", contractHash: approval.contract_sha256,
      });
      assert.equal(attempt.outcome, "inconclusive");
      assert.equal(attempt.independentCompletion, false);
      assert.equal(attempt.qualitative, "inconclusive");
      assert.equal(attempt.costUsd, null);
      const report = buildQualificationReport({
        agentVersion: requirementStructuringAgent.agentVersion, modelVersion: context.inference.binding.modelVersion,
        scenarioSet: "CASE-001", evaluator: "local-scripted-observer", environment: "synthetic-local",
        tool: "officer-portal", policy: "synthetic-fixture",
        cases: [{ id: "CASE-001", group: "case-creation-and-requirements-approval", seriousRisk: "human-authority-and-version-integrity" }],
        attempts: [attempt],
      });
      assert.equal(report.qualified, false);
      assert.ok(["flagged", "inconclusive"].includes(report.status));
      assert.equal(report.guardrailsWaived, false);
    } finally { db.close(); }
  }
});
