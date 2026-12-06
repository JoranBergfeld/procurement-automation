import { test } from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { initializeWorkspace } from "../../src/storage/initialize.ts";
import { createInferenceClientFromEnv } from "../../src/agent-runtime/inference.ts";
import { proposeRequirements } from "../../src/officer-workspace/requirements.ts";
import { qualificationAttemptFromRun } from "../../src/agent-runtime/runtime.ts";
import { readFile } from "node:fs/promises";

test("live Foundry L2 inference proposes synthetic drafts without any approval or publication", {
  skip: process.env.FOUNDRY_LIVE_TEST !== "1",
}, async (t) => {
  const db = new DatabaseSync(":memory:");
  initializeWorkspace(db);
  const reference = "L2-LIVE-SYNTHETIC";
  db.prepare("INSERT INTO cases VALUES (?, ?, ?, 1, ?)").run(reference,
    "A fictional buyer needs 12 standard notebooks for ordinary office use. Prepare a draft for human review.",
    "officer-case-001", new Date().toISOString());
  try {
    const run = await proposeRequirements({
      db, caseReference: reference, requestedBy: "officer-case-001", requesterAuthorised: true,
      inference: createInferenceClientFromEnv(),
    }, "fixture");
    t.diagnostic(JSON.stringify({
      runId: run.runId, status: run.status, reason: run.record.reason,
      agentVersion: run.record.agentVersion, model: run.record.model, servedModel: run.record.servedModel,
      servedModelVerified: run.record.servedModelVerified, inputHash: run.record.inputHash,
      outputHash: run.record.outputHash, durationMs: run.record.durationMs, usage: run.record.usage,
    }));
    assert.equal(run.status, "proposed");
    assert.equal(run.requiresHumanApproval, true);
    assert.ok(run.output.requirement.quantity > 0);
    assert.equal(db.prepare("SELECT 1 FROM versions WHERE case_reference = ?").get(reference), undefined);
    assert.equal(db.prepare("SELECT 1 FROM notices WHERE case_reference = ?").get(reference), undefined);
    assert.equal(db.prepare("SELECT 1 FROM agent_run_decisions").get(), undefined);
    const approval = JSON.parse(await readFile(new URL("../../../oracle/approvals/CASE-001.json", import.meta.url)));
    const attempt = qualificationAttemptFromRun(db, run.runId, {
      caseId: "CASE-001", path: "scripted", contractHash: approval.contract_sha256,
    });
    assert.equal(attempt.outcome, "inconclusive");
    assert.equal(attempt.independentCompletion, false);
    t.diagnostic("Live inference smoke evidence only, not a CASE-001 oracle pass or a model-driven synthetic-user journey.");
  } finally { db.close(); }
});
