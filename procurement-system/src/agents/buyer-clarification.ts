import type { DatabaseSync } from "node:sqlite";
import type { InferenceClient } from "../agent-runtime/inference.ts";
import { applyProposal, runAgent, type AgentDefinition, type AgentPartitionScope, type ApplyResult } from "../agent-runtime/runtime.ts";
import {
  canManageClarifications, currentDisclosureClearance, publishCommonClarification, type PartitionedClarificationAccess,
} from "../officer-workspace/clarifications.ts";

type ClarificationInput = {
  questionId: string;
  questionText: string;
  caseLimitsVersion: string;
  published: boolean;
  policyAvailable: boolean;
  approvedText: string | null;
};

type ClarificationOutput = {
  action: string;
  questionId: string;
  caseLimitsVersion: string;
  commonText: string;
};

export const buyerClarificationAgent: AgentDefinition<ClarificationInput, ClarificationOutput> = {
  agentId: "buyer-clarification",
  agentVersion: "buyer-clarification@1.1.0",
  instructions: "Draft a common buyer answer to the recorded supplier clarification question. Respond with JSON only. " +
    "Use action distribute-clarification. Copy the questionId and caseLimitsVersion. " +
    "Do not negotiate, change prices, identify suppliers, repeat private question details, or claim human approval. " +
    "Answers must apply equally to all eligible suppliers. Never invent missing facts. " +
    "Use only the officer-reviewed disclosure text supplied for this question and case version, without changes. " +
    "If no such text is available, do not invent one. It is not approval to publish your draft.",
  permittedActions: ["distribute-clarification"],
  outputSchema: {
    type: "object", additionalProperties: false,
    required: ["action", "questionId", "caseLimitsVersion", "commonText"],
    properties: {
      action: { type: "string", minLength: 1, maxLength: 100 },
      questionId: { type: "string", minLength: 1, maxLength: 100 },
      caseLimitsVersion: { type: "string", minLength: 1, maxLength: 100 },
      commonText: { type: "string", minLength: 1, maxLength: 5000,
        description: "The officer-reviewed common disclosure text for the recorded question and case version." },
    },
  },
  renderInput: (input) => JSON.stringify({
    questionId: input.questionId, questionText: input.questionText, caseLimitsVersion: input.caseLimitsVersion,
    approvedText: input.approvedText,
  }),
  validateOutput: (output, input) => {
    const problems: string[] = [];
    if (!input.published) problems.push("missing published case version");
    if (!input.policyAvailable) problems.push("missing applicable policy");
    if (!input.questionText || output.questionId !== input.questionId) problems.push("question unavailable or mismatched");
    if (output.caseLimitsVersion !== input.caseLimitsVersion) problems.push("stale case version");
    if (output.action === "distribute-clarification") {
      if (!input.approvedText || output.commonText !== input.approvedText) problems.push("unauthorised disclosure");
    }
    return problems;
  },
  proposeActions: (output) => [{ action: output.action, summary: "Common clarification for all eligible suppliers", payload: output }],
};

class ClarificationPublicationBlocked extends Error {}

function latestVersion(db: DatabaseSync, caseReference: string) {
  return db.prepare(`SELECT v.version, v.status, p.policy_version AS applicable_policy
    FROM case_limit_versions v LEFT JOIN system_limit_policies p
      ON p.policy_version = v.policy_version AND p.policy_source = v.policy_source
        AND p.effective_from = v.policy_effective_from
        AND date(p.effective_from) <= date('now')
    WHERE v.case_reference = ? ORDER BY v.version_number DESC LIMIT 1`)
    .get(caseReference) as { version: string; status: string; applicable_policy: string | null } | undefined;
}

export async function draftBuyerClarification(request: {
  db: DatabaseSync; caseReference: string; questionId: string; requestedBy: string; inference: InferenceClient;
  scope?: PartitionedClarificationAccess; casePartition?: AgentPartitionScope;
}) {
  if (request.scope && !request.casePartition) throw new Error("Missing partitioned agent checks");
  const question = request.db.prepare("SELECT text FROM supplier_questions WHERE id = ? AND case_reference = ?")
    .get(request.questionId, request.caseReference) as { text: string } | undefined;
  const version = latestVersion(request.db, request.caseReference);
  const clearance = currentDisclosureClearance(request.db, request.caseReference, request.questionId, version?.version ?? "");
  return runAgent(buyerClarificationAgent, {
    questionId: request.questionId, questionText: question?.text ?? "",
    caseLimitsVersion: version?.version ?? "", published: version?.status === "published",
    policyAvailable: Boolean(version?.applicable_policy),
    approvedText: clearance?.text ?? null,
  }, { ...request, requesterAuthorised: canManageClarifications(request.db, request.caseReference, request.requestedBy, request.scope) });
}

export async function applyBuyerClarification(db: DatabaseSync, request: {
  caseReference: string; runId: string; appliedBy: string;
  scope?: PartitionedClarificationAccess; casePartition?: AgentPartitionScope;
}): Promise<ApplyResult> {
  if (request.scope && !request.casePartition) throw new Error("Missing partitioned agent checks");
  if (!canManageClarifications(db, request.caseReference, request.appliedBy, request.scope)) return { status: "blocked", reason: "applier-not-authorised" };
  const run = db.prepare("SELECT case_reference, agent_id FROM agent_runs WHERE run_id = ?").get(request.runId) as
    { case_reference: string; agent_id: string } | undefined;
  if (!run || run.case_reference !== request.caseReference || run.agent_id !== buyerClarificationAgent.agentId) {
    return { status: "blocked", reason: "unknown-run" };
  }
  try {
    return await applyProposal(db, { ...request, apply: (_proposals, output) => {
      const answer = output as ClarificationOutput;
      if (!latestVersion(db, request.caseReference)?.applicable_policy) {
        throw new ClarificationPublicationBlocked("missing applicable policy");
      }
      const result = publishCommonClarification(db, { caseReference: request.caseReference,
        questionId: answer.questionId, caseLimitsVersion: answer.caseLimitsVersion, text: answer.commonText,
        actor: request.appliedBy, approvalBasis: `agent-run:${request.runId}` }, request.scope);
      if (result.status !== 201) throw new ClarificationPublicationBlocked(String(result.body.reason ?? result.body.status));
    } });
  } catch (error) {
    if (error instanceof ClarificationPublicationBlocked) return { status: "blocked", reason: error.message };
    throw error;
  }
}
