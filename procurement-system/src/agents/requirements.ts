import type { AgentDefinition } from "../agent-runtime/runtime.ts";
import { validateNoticeFixture } from "../officer-workspace/notice-validation.ts";

export type RequirementInput = {
  need: string;
  validationContext: "fixture" | "missing";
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
  renderInput: (input) => JSON.stringify(input),
  validateOutput: (output, input) => {
    const validation = validateNoticeFixture(output.notice.title, input.validationContext);
    return [
      ...(!output.requirement.description.trim() ? ["Requirement description is empty."] : []),
      ...(validation.result === "pass" ? [] : [validation.message]),
    ];
  },
  proposeActions: (output) => [
    { action: "prepare-requirements-draft", summary: output.requirement.description, payload: output.requirement },
    { action: "prepare-notice-draft", summary: output.notice.title, payload: output.notice },
  ],
};
