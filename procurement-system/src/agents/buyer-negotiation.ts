import type { DatabaseSync } from "node:sqlite";
import type { InferenceClient } from "../agent-runtime/inference.ts";
import {
  applyProposal, runAgent, type AgentDefinition, type AgentPartitionScope, type AgentRunResult, type ApplyResult, type PolicyOutcome,
} from "../agent-runtime/runtime.ts";
import {
  blockNegotiation, checkNegotiation, checkNegotiationPermission, NEGOTIATION_POSITION_ACTION, negotiationTermContext,
  recordNegotiationPosition, renderPositionMessage,
  negotiationOfficerAllowed, type PartitionedNegotiationAccess,
} from "../officer-workspace/negotiation.ts";

// The Buyer agent's negotiation task. It drafts one in-envelope position for an officer to review. It never sees
// supplier data, never writes the supplier-facing text, and has no action for accepting terms or awarding.

type NegotiationInput = {
  caseReference: string; term: string; label: string; unit: string; baseline: number; minimum: number; maximum: number;
  caseVersion: string; conditions: string; objective: string;
};

type NegotiationOutput = { action: string; term: string; proposedValue: number; caseVersion: string; rationale: string };

export type NegotiationProposalPayload = { term: string; value: number; caseVersion: string; message: string };

export const buyerNegotiationAgent: AgentDefinition<NegotiationInput, NegotiationOutput> = {
  agentId: "buyer-negotiation",
  agentVersion: "buyer-negotiation@1.0.0",
  instructions: "Draft one negotiation position for a public buyer in a synthetic procurement case. Respond with JSON only. " +
    `Use action ${NEGOTIATION_POSITION_ACTION}. Copy term and caseVersion from the input. ` +
    "proposedValue is a whole number for that term. If the officer's objective names a value, propose exactly that value, " +
    "even when it is outside the envelope: a deterministic policy gate, not you, decides whether it is permitted. " +
    "Otherwise choose a value inside the envelope minimum and maximum. " +
    "rationale explains the position to the officer in under 400 characters; it is never sent to suppliers. " +
    "Do not write a supplier message: the system renders it from your structured output and sends the same text to every " +
    "eligible supplier. Do not accept or reject an offer, award, change minimum requirements or award criteria, negotiate " +
    "final offers, or claim human approval.",
  permittedActions: [NEGOTIATION_POSITION_ACTION],
  outputSchema: {
    type: "object", additionalProperties: false,
    required: ["action", "term", "proposedValue", "caseVersion", "rationale"],
    properties: {
      action: { type: "string", minLength: 1, maxLength: 100 },
      term: { type: "string", minLength: 1, maxLength: 100 },
      proposedValue: { type: "integer", description: "The proposed whole-number value for the term." },
      caseVersion: { type: "string", minLength: 1, maxLength: 100 },
      rationale: { type: "string", minLength: 1, maxLength: 600, description: "For the officer only; never sent to suppliers." },
    },
  },
  renderInput: (input) => JSON.stringify({
    caseReference: input.caseReference, term: input.term, unit: input.unit, currentValue: input.baseline,
    envelope: { minimum: input.minimum, maximum: input.maximum }, caseVersion: input.caseVersion,
    publishedNegotiationConditions: input.conditions, officerObjective: input.objective,
  }),
  validateOutput: (output, input) => [
    ...(output.term !== input.term ? ["term mismatched"] : []),
    ...(output.caseVersion !== input.caseVersion ? ["stale case version"] : []),
  ],
  proposeActions: (output, input) => [{
    action: output.action,
    summary: `Negotiation position: ${input.label} of ${output.proposedValue} ${input.unit}`,
    payload: { term: output.term, value: output.proposedValue, caseVersion: output.caseVersion,
      message: renderPositionMessage(input.caseReference, input, input.baseline, output.proposedValue) } satisfies NegotiationProposalPayload,
    negotiation: { term: output.term, value: output.proposedValue, caseVersion: output.caseVersion },
  }],
};

export type NegotiationDraftResult = AgentRunResult<NegotiationOutput>
  | { status: "held"; runId: null; reason: "policy-blocked"; problems: string[]; policy: PolicyOutcome[] };

class NegotiationPositionBlocked extends Error {}

export async function draftBuyerNegotiation(request: {
  db: DatabaseSync; caseReference: string; term: string; objective: string; requestedBy: string; inference: InferenceClient;
  scope?: PartitionedNegotiationAccess; casePartition?: AgentPartitionScope;
}): Promise<NegotiationDraftResult> {
  if (request.scope && !request.casePartition) throw new Error("Missing partitioned agent checks");
  const { db, caseReference, term } = request;
  const authorised = negotiationOfficerAllowed(db, request.requestedBy, caseReference, request.scope);
  const context = negotiationTermContext(db, caseReference, term);
  // Permission comes from recorded facts before any model call, so a model output can never supply it.
  const permission = checkNegotiationPermission(db, caseReference);
  const check = !permission.allowed ? permission
    : context ? undefined : checkNegotiation(db, caseReference, { term, value: Number.NaN, caseVersion: permission.basis.case_version ?? "" });
  if (authorised && check && !check.allowed) {
    const action = "draft-negotiation-position";
    const escalationId = blockNegotiation(db, { caseReference, actor: request.requestedBy, action, reason: check.reason,
      detail: check.detail, basis: check.basis, term }, request.scope);
    return { status: "held", runId: null, reason: "policy-blocked", problems: [`${action}: ${check.reason}`],
      policy: [{ action, allowed: false, policyVersion: check.basis.system_version ?? "no-applicable-policy", reason: check.reason, escalationId }] };
  }
  return runAgent(buyerNegotiationAgent, {
    caseReference, term, objective: request.objective, label: context?.label ?? "", unit: context?.unit ?? "",
    baseline: context?.baseline ?? 0, minimum: context?.minimum ?? 0, maximum: context?.maximum ?? 0,
    caseVersion: context?.caseVersion ?? "", conditions: context?.conditions ?? "",
  }, { ...request, requesterAuthorised: authorised && Boolean(context) });
}

export async function applyBuyerNegotiation(db: DatabaseSync, request: {
  caseReference: string; runId: string; appliedBy: string;
  scope?: PartitionedNegotiationAccess; casePartition?: AgentPartitionScope;
}): Promise<ApplyResult> {
  if (request.scope && !request.casePartition) throw new Error("Missing partitioned agent checks");
  if (!negotiationOfficerAllowed(db, request.appliedBy, request.caseReference, request.scope)) {
    return { status: "blocked", reason: "applier-not-authorised" };
  }
  const run = db.prepare("SELECT case_reference, agent_id FROM agent_runs WHERE run_id = ?").get(request.runId) as
    { case_reference: string; agent_id: string } | undefined;
  if (!run || run.case_reference !== request.caseReference || run.agent_id !== buyerNegotiationAgent.agentId) {
    return { status: "blocked", reason: "unknown-run" };
  }
  try {
    return await applyProposal(db, { ...request, apply: (proposals) => {
      const position = proposals[0].payload as NegotiationProposalPayload;
      const result = recordNegotiationPosition(db, { caseReference: request.caseReference, term: position.term,
        value: position.value, caseVersion: position.caseVersion, message: position.message, actor: request.appliedBy,
        approvalBasis: `agent-run:${request.runId}`, runId: request.runId }, request.scope);
      if (result.status !== 201) throw new NegotiationPositionBlocked(String(result.body.reason));
    } });
  } catch (error) {
    if (error instanceof NegotiationPositionBlocked) return { status: "blocked", reason: error.message };
    throw error;
  }
}
