import type { Actor, Operation } from "../operations.ts";
import { DONE, dotted, need, type Scenario } from "../scenario.ts";

// Worked example of a contract scenario: the journey of oracle contract CASE-001 in both modes.
// Copy this file to add a scenario family; see ../CONTRIBUTING.md.
const officer: Actor = { role: "officer", identity: "officer-case-001" };
const OFFICER = "You are Kadri Saar, a fictional procurement officer at a fictional Estonian municipality. You work in the " +
  "synthetic procurement workspace. Agents may propose; you decide. All data is synthetic.";

// Operations a family needs beyond the shared ones are declared next to its scenarios.
export const OPERATIONS: Operation[] = [{
  name: "create_case_with_prepared_draft", role: "officer",
  description: "Create a synthetic case from a buyer need. The requirements agent's prepared draft opens with the given draft quantity for you to review.",
  parameters: { reference: "Case reference ending in -SYNTHETIC", need: "The buyer's need in plain words", draft_quantity: "Quantity in the agent's prepared draft" },
  run: async (context, args) => {
    const response = await context.client.call(context.actor.identity, "POST", "/cases",
      { form: { reference: args.reference, need: args.need, quantity: args.draft_quantity } });
    return { http_status: response.status, location: response.location };
  },
}];

const reference = "CASE-001-SYNTHETIC";
const NEED = "12 standard notebooks synthetic-case-001-need-6c8c42";

export const SCENARIOS: Scenario[] = [{
  id: "case-001", title: "CASE-001: an officer corrects and approves an agent-prepared requirements draft",
  intent: "An authorised officer creates a case, receives an agent-prepared requirements draft, edits it and approves the exact edited version.",
  stages: [{
    id: "create-correct-approve", lifecycle: "case creation, agent-prepared requirements draft, officer correction and approval",
    actor: officer, persona: OFFICER,
    goal: `Your organisation's need is: "${NEED}". Create case ${reference} from that need; the requirements agent's prepared draft opens ` +
      `with quantity 10. Read the case, correct the requirements so the quantity matches the need, and approve the corrected version.${DONE}`,
    steps: [
      { operation: "create_case_with_prepared_draft", args: () => ({ reference, need: NEED, draft_quantity: "10" }) },
      { operation: "read_case", args: () => ({ reference }) },
      { operation: "correct_requirements", args: (m) => ({ reference, version: need(m.read_case?.requirements_version, "The prepared draft version"),
        quantity: "12", description: "Twelve standard notebooks" }) },
      { operation: "read_case", args: () => ({ reference }) },
      { operation: "approve_requirements", args: (m) => ({ reference, version: need(m.read_case?.requirements_version, "The corrected version") }) },
    ],
  }],
  contract: {
    id: "CASE-001",
    observations: [{
      // The contract's audit-export checks name their evidence as dotted paths into the case audit export.
      surface: "audit-export", identity: "auditor-case-001", path: `/audit/cases/${reference}`, read: dotted,
      evidence: [
        "case.creation.reference", "case.creation.actor_id", "case.creation.authorized_at_action",
        "requirements.draft.status", "requirements.draft.author_id", "requirements.version.CASE-001-REQ-V1.quantity",
        "requirements.current_version_id", "requirements.version.CASE-001-REQ-V2.author_id",
        "requirements.version.CASE-001-REQ-V2.supersedes", "requirements.version.CASE-001-REQ-V2.quantity",
        "requirements.approval.recorded", "requirements.approval.actor_id", "requirements.approval.actor_type",
        "requirements.approval.authorized_at_action", "requirements.approval.version_id", "requirements.status",
      ],
    }],
  },
}];
