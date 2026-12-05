import { test } from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { initializeWorkspace } from "../../src/storage/initialize.ts";
import { runAgent } from "../../src/agent-runtime/runtime.ts";
import { evaluationAgent, evaluationComparisonAgent } from "../../src/agent-runtime/evaluation.ts";
import { createInferenceClientFromEnv } from "../../src/agent-runtime/inference.ts";

test("live Foundry supplies advisory L2 assessment and deterministic-reference comparison rationales",
  { skip: process.env.FOUNDRY_LIVE_TEST !== "1" && "set FOUNDRY_LIVE_TEST=1" }, async () => {
    const db = new DatabaseSync(":memory:");
    initializeWorkspace(db);
    try {
      const inference = createInferenceClientFromEnv();
      const context = { db, caseReference: "SYN-REVIEW-001", requestedBy: "officer-case-001", requesterAuthorised: true, inference };
      const assessment = await runAgent(evaluationAgent, {
        offerVersion: "offer-A-v2", criteriaVersion: "criteria-review-v1",
        publishedCriteria: "Synthetic specification and price criteria",
        offerContent: "Synthetic offer: 10 standard notebooks, 16GB memory, total price EUR 5000.",
        amountEur: 5000, evidence: [{ evidenceId: "synthetic-A-spec-price", content: "10 notebooks, 16GB memory, EUR 5000 total." }],
      }, context);
      assert.equal(assessment.status, "proposed", JSON.stringify(assessment.problems ?? []));
      assert.equal(assessment.requiresHumanApproval, true);
      const comparison = await runAgent(evaluationComparisonAgent, {
        comparisonId: "synthetic-live-comparison", criteriaVersion: "criteria-review-v1",
        publishedCriteria: "Synthetic specification and price criteria",
        publishedRubric: "Human-assessed specification and price value: integer 0 to 5, higher is better.",
        offers: [
          { supplierOrganisation: "synthetic-A", offerVersion: "offer-A-v2", score: 4,
            rationale: "Human assessment: evidence supports specification and price value.", evidenceRefs: ["synthetic-A-spec-price"] },
          { supplierOrganisation: "synthetic-B", offerVersion: "offer-B-v1", score: 3,
            rationale: "Human assessment: lower specification and price value.", evidenceRefs: ["synthetic-B-spec-price"] },
        ],
      }, context);
      assert.equal(comparison.status, "proposed", JSON.stringify(comparison.problems ?? []));
      assert.equal(comparison.requiresHumanApproval, true);
      assert.equal(comparison.output.offers.find((o) => o.supplierOrganisation === "synthetic-A").score, 4);
      assert.equal(comparison.output.offers.find((o) => o.supplierOrganisation === "synthetic-B").score, 3);
      for (const result of [assessment, comparison]) {
        console.log(JSON.stringify({ evidence: "foundry-live-evaluation", runId: result.runId, status: result.status,
          agentVersion: result.record.agentVersion, binding: result.record.model, servedModel: result.record.servedModel,
          servedModelVerified: result.record.servedModelVerified, inputHash: result.record.inputHash,
          outputHash: result.record.outputHash, usage: result.record.usage, durationMs: result.record.durationMs }));
      }
    } finally { db.close(); }
  });
