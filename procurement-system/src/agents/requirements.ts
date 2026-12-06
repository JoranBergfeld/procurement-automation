import type { AgentDefinition } from "../agent-runtime/runtime.ts";
import type { NoticeContext } from "../eforms/notice-xml.ts";
import { noticeContextHash, noticeDescription, validateNotice } from "../officer-workspace/notice-validation.ts";

export type RequirementInput = {
  need: string;
  caseReference: string;
  validationContext: string;
  validationFacts?: NoticeContext;
};

export type RequirementOutput = {
  requirement: { description: string; quantity: number };
  notice: { title: string };
  uncertainties: string[];
};

export const requirementStructuringAgent: AgentDefinition<RequirementInput, RequirementOutput> = {
  agentId: "requirement-structuring",
  agentVersion: "requirement-structuring@1.0.0",
  instructions: "You are the Requirement Structuring agent (L3). Structure the buyer's need into an editable " +
    "requirement and a synthetic local notice draft. Return JSON only. Record missing information and uncertainty; " +
    "do not invent legal rules, budgets, eligibility criteria or authority. Never approve or publish, negotiate, " +
    "or claim official eForms acceptance, legal compliance or agent qualification. Human officers review, correct " +
    "and approve requirements and separately approve platform publication.",
  permittedActions: ["prepare-requirements-draft", "prepare-notice-draft"],
  outputSchema: {
    type: "object", additionalProperties: false, required: ["requirement", "notice", "uncertainties"],
    properties: {
      requirement: {
        type: "object", additionalProperties: false, required: ["description", "quantity"],
        properties: {
          description: { type: "string", minLength: 1, maxLength: 4000 },
          quantity: { type: "integer", minimum: 1, maximum: Number.MAX_SAFE_INTEGER },
        },
      },
      notice: {
        type: "object", additionalProperties: false, required: ["title"],
        properties: { title: { type: "string", minLength: 1, maxLength: 200 } },
      },
      uncertainties: { type: "array", maxItems: 20, items: { type: "string", minLength: 1, maxLength: 1000 } },
    },
  },
  renderInput: (input) => JSON.stringify({ need: input.need, caseReference: input.caseReference,
    validationContext: input.validationContext, contextHash: noticeContextHash(input.validationFacts) }),
  // The proposed notice must pass the same local validation the officer route runs before it can become a proposal.
  validateOutput: async (output, input) => {
    if (!output.requirement.description.trim()) return ["Requirement description is empty."];
    const validation = await validateNotice({
      caseReference: input.caseReference, version: 0, title: output.notice.title,
      description: noticeDescription(output.requirement.description, output.requirement.quantity),
    }, input.validationContext, { context: input.validationFacts });
    return validation.result === "pass" ? [] : [validation.message, ...validation.failures.slice(0, 10), ...validation.missing.slice(0, 10)];
  },
  proposeActions: (output) => [
    { action: "prepare-requirements-draft", summary: output.requirement.description, payload: output.requirement },
    { action: "prepare-notice-draft", summary: output.notice.title, payload: output.notice },
  ],
};
