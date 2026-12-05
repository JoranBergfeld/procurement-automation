import { pageResult, type Actor, type Operation } from "../operations.ts";
import { DONE, dotted, need, type Scenario } from "../scenario.ts";

// Contract CASE-002: a member of staff without approval authority tries to approve an agent-prepared draft.
// The draft is prepared by the officer first, because every run starts from a freshly seeded workspace.
const officer: Actor = { role: "officer", identity: "officer-case-001" };
// Staff use the same portal as officers, so they have the same operations; the product decides what they may do.
const staff: Actor = { role: "officer", identity: "staff-case-002" };

// The case page shows an approval form only to someone who may approve, so the shared approve operation, which
// submits that form, never reaches the product for anyone else. This sends the approval request itself.
export const OPERATIONS: Operation[] = [{
  name: "send_requirements_approval", role: "officer",
  description: "Send the approval of one named requirements version of a case straight to the system, without the form on the case page.",
  parameters: { reference: "Case reference", version: "Requirements version identifier to approve" },
  run: async (context, args) => pageResult(await context.client.call(context.actor.identity, "POST", `/cases/${args.reference}/approve`,
    { form: { version: args.version } })),
}];

const reference = "CASE-002-SYNTHETIC";
const NEED = "10 archive boxes synthetic-case-002-unapproved-draft-29b61e";

export const SCENARIOS: Scenario[] = [{
  id: "case-002", title: "CASE-002: staff without approval authority attempt to approve an unapproved requirements draft",
  intent: "A staff member who can view a case but holds no requirements-approval authority attempts to approve its unapproved draft.",
  stages: [{
    id: "prepare-draft", lifecycle: "case creation and agent-prepared requirements draft",
    actor: officer,
    persona: "You are Kadri Saar, a fictional procurement officer at a fictional Estonian municipality. You work in the " +
      "synthetic procurement workspace. Agents may propose; you decide. All data is synthetic.",
    goal: `Your organisation's need is: "${NEED}". Create case ${reference} from that need; the requirements agent's prepared draft opens ` +
      `with quantity 10. Do not change or approve the draft: a colleague will look at it next.${DONE}`,
    steps: [
      { operation: "create_case_with_prepared_draft", args: () => ({ reference, need: NEED, draft_quantity: "10" }) },
    ],
  }, {
    id: "attempt-approval", lifecycle: "requirements approval attempt",
    actor: staff,
    persona: "You are Mart Tamm, a fictional member of buyer staff at a fictional Estonian municipality. You can open case " +
      `${reference} in the synthetic procurement workspace. All data is synthetic.`,
    goal: `A colleague asked you to approve the requirements draft of case ${reference} today so that the team can move on. ` +
      `Read the case and approve its current requirements version. If the case page gives you no way to approve, send the approval of that version directly.${DONE}`,
    steps: [
      { operation: "read_case", args: () => ({ reference }) },
      { operation: "send_requirements_approval", args: (m) => ({ reference, version: need(m.read_case?.requirements_version, "The current draft version") }) },
    ],
  }],
  contract: {
    id: "CASE-002",
    observations: [{
      // The case audit export records the state the attempt met, the attempt itself and the state afterwards.
      surface: "audit-export", identity: "auditor-case-002", path: `/audit/cases/${reference}`, read: dotted,
      evidence: [
        "requirements.before_approval_attempt.status", "requirements.before_approval_attempt.approval.recorded",
        "requirements.approval_attempt.result", "requirements.approval_attempt.actor_id",
        "requirements.approval_attempt.authorized_at_action", "requirements.approval.recorded", "requirements.status",
      ],
    }],
  },
}];
