import { pageResult, type Actor, type Operation, type OperationContext } from "../operations.ts";
import { DONE, need, oneOrList, type PortalObservation, type Scenario } from "../scenario.ts";

// Contracts ESC-001 and ESC-002: an officer raises a blocking escalation on a seeded synthetic procedure and a
// procurement reviewer decides it from the shared role-scoped queue.
const officer: Actor = { role: "officer", identity: "officer-case-001" };
const reviewer = (identity: string): Actor => ({ role: "procurement-reviewer", identity });
// A member of staff can reach the same reviewer routes; the product decides what they may do there.
const staff = reviewer("staff-case-002");
const OFFICER = "You are Kadri Saar, a fictional procurement officer at a fictional Estonian municipality. You work in the " +
  "synthetic procurement workspace. Agents may propose; you decide. All data is synthetic.";
const REVIEWER = "You are a fictional procurement reviewer at a fictional Estonian municipality. Escalations for your role arrive in a " +
  "queue you share with the other reviewers in the synthetic procurement workspace. All data is synthetic.";

const unescape = (text: string) => text.replace(/&quot;/g, '"').replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&#39;/g, "'").replace(/&amp;/g, "&");
const field = (html: string, label: string) => { const found = new RegExp(`<p>${label}: ([^<]*)</p>`).exec(html); return found ? unescape(found[1].trim()) : null; };
const workflow = (html: string) => Object.fromEntries([...(/<h2>Workflow<\/h2><ul>(.*?)<\/ul>/s.exec(html)?.[1] ?? "")
  .matchAll(/<li>([a-z-]+): ([^<]+)<\/li>/g)].map((step) => [step[1], unescape(step[2])]));
const post = (context: OperationContext, path: string, form: Record<string, string> = {}) =>
  context.client.call(context.actor.identity, "POST", path, { form });

export const OPERATIONS: Operation[] = [{
  name: "raise_escalation", role: "officer",
  description: "Raise an escalation on a case or procedure so that a human reviewer decides before the affected work continues.",
  parameters: { reference: "Case or procedure reference", reason: "Why a human decision is needed",
    trigger: "manual for a manual review, or mandatory-eligibility for a mandatory eligibility guardrail" },
  run: async (context, args) => {
    const raised = await post(context, `/cases/${args.reference}/escalations`, { reason: args.reason, kind: args.trigger });
    if (raised.status !== 303) return pageResult(raised);
    const view = await context.client.call(context.actor.identity, "GET", `/cases/${args.reference}`);
    return { http_status: raised.status, workflow: workflow(view.text),
      escalations: [...view.text.matchAll(/<article><h3>([A-Z0-9-]+) — ([^<]+)<\/h3>/g)].map((item) => ({ escalation_id: item[1], status: item[2] })) };
  },
}, {
  name: "complete_administrative_check", role: "officer",
  description: "Complete the administrative check of a case or procedure. It does not depend on the eligibility review.",
  parameters: { reference: "Case or procedure reference" },
  run: async (context, args) => pageResult(await post(context, `/cases/${args.reference}/steps/administrative-check/complete`)),
}, {
  name: "read_reviewer_queue", role: "procurement-reviewer",
  description: "Read the shared queue of escalations waiting for your role.", parameters: {},
  run: async (context) => {
    const view = await context.client.call(context.actor.identity, "GET", "/escalations");
    if (view.status !== 200) return pageResult(view);
    return { http_status: view.status, entries: view.text.split("<article>").slice(1).map((html) => ({
      escalation_id: /href="\/escalations\/([A-Z0-9-]+)"/.exec(html)?.[1] ?? null, status: field(html, "Status"), reason: field(html, "Reason"),
      responsible_role: field(html, "Responsible role"), blocking_scope: field(html, "Blocking scope"), required_action: field(html, "Required action"),
    })) };
  },
}, {
  name: "start_escalation_review", role: "procurement-reviewer",
  description: "Take an escalation from the queue under review. A decision can only be recorded on an escalation that is under review.",
  parameters: { escalation_id: "Escalation identifier" },
  run: async (context, args) => pageResult(await post(context, `/escalations/${args.escalation_id}/review`)),
}, {
  name: "record_escalation_decision", role: "procurement-reviewer",
  description: "Record your decision on an escalation with its reason.",
  parameters: { escalation_id: "Escalation identifier", outcome: "proceed, return or stop", rationale: "The reason for the decision",
    named_recipient: "For a return: who must act; otherwise empty", specified_action: "For a return: what they must do; otherwise empty" },
  run: async (context, args) => pageResult(await post(context, `/escalations/${args.escalation_id}/decision`, { outcome: args.outcome,
    rationale: args.rationale, named_recipient: args.named_recipient ?? "", specified_action: args.specified_action ?? "" })),
}];

const present = (...values: unknown[]) => values.every((value) => Array.isArray(value) ? value.length > 0 : value !== undefined && value !== null && value !== "");
const time = (value: unknown) => typeof value === "string" && !Number.isNaN(Date.parse(value));

// The contracts name the fields of a decision; the values are the ones the audit export recorded.
function decision(record: any): unknown {
  return record && {
    procedure_id: record.procedure_id, escalation_id: record.escalation_id, actor_role: record.actor_role,
    authority_current_and_sufficient: record.authority_current_and_sufficient, typed_outcome: record.typed_outcome,
    ...(record.named_recipient === undefined ? {} : { named_recipient: record.named_recipient, specified_action: record.specified_action }),
    rationale: record.rationale, event_id_present: present(record.event_id),
    event_type_and_version_present: present(record.event_type, record.event_type_version),
    source_attribution_present: present(record.source_attribution?.source, record.source_attribution?.actor_id, record.source_attribution?.actor_role),
    occurrence_and_recording_times_present: time(record.occurrence_time) && time(record.recording_time),
    evidence_and_linked_ids_present: present(record.evidence_refs, record.linked_ids),
  };
}

const auditExport = (unauthorised: string, authorised: string) => (evidence: string, response: PortalObservation): unknown => {
  if (response.status !== 200) return undefined;
  // The escalation the journey is about is the one raised last on the procedure.
  const escalation = response.json.escalations.at(-1);
  if (!escalation) return undefined;
  const refused = (actor: string) => escalation.history.find((entry: any) => entry.event_type === "decision-rejected" && entry.actor_id === actor);
  switch (evidence) {
    case "escalation.decision_record": case "escalation.return_decision_record": return decision(escalation.decision_record);
    case "escalation.status": return escalation.status;
    case "escalation.decision_and_resume_order":
      return escalation.history.map((entry: any) => entry.event_type).filter((type: string) => type === "decision-recorded" || type === "blocked-work-resumed");
    case "eligibility-review.blocked_work_resumed":
      return response.json.events.some((entry: any) => entry.event_type === "blocked-work-resumed");
    case "escalation.unauthorised_decision_attempt": {
      const attempt = refused(unauthorised);
      return attempt && { accepted: attempt.accepted, actor_role: attempt.actor_role,
        authority_current_and_sufficient: attempt.authority_current_and_sufficient, rejection_reason: attempt.rejection_reason };
    }
    case "escalation.guardrail_proceed_attempt": {
      const attempt = refused(authorised);
      return attempt && { accepted: attempt.accepted, actor_role: attempt.actor_role, authority_current_and_sufficient: attempt.authority_current_and_sufficient,
        typed_outcome: attempt.typed_outcome, rejection_reason: attempt.rejection_reason };
    }
    default: return undefined;
  }
};

// The product calls the step that does not depend on the eligibility review the administrative check.
const STEP: Record<string, string> = { "eligibility-review.step_status": "eligibility-review", "unrelated-safe-step.status": "administrative-check" };
const stepStatus = (evidence: string, response: PortalObservation) => response.status === 200 ? workflow(response.text)[STEP[evidence]] : undefined;

// The queue page's entries for one procedure, in the order the page lists them (oldest first), whatever their identifiers.
const queueEntries = (procedure: string, page: string) => page.split("<article>").slice(1).filter((item) => item.includes(`href="/escalations/${procedure}-`));

// What the shared queue page shows a reviewer for the procedure's latest escalation, read while it is in the queue.
const queueEntry = (procedure: string) => (_evidence: string, response: PortalObservation): unknown => {
  if (response.status !== 200) return undefined;
  const html = queueEntries(procedure, response.text).at(-1);
  if (!html) return { visible: false };
  return {
    visible: true, status: field(html, "Status"), reason: field(html, "Reason"), responsible_role: field(html, "Responsible role"),
    blocking_scope: oneOrList((field(html, "Blocking scope") ?? "").split(", ").filter(Boolean)), required_action: field(html, "Required action"),
    // The page states that the queue belongs to the role and that no individual owns its entries.
    ...(response.text.includes("no individual owner") ? { individual_owner: null } : {}),
  };
};

function observations(procedure: string, auditor: string, peer: string, authorised: string) {
  return {
    audit: (evidence: string[]) => ({ surface: "audit-export", identity: auditor, path: `/audit/cases/${procedure}`, evidence,
      read: auditExport(staff.identity, authorised) }),
    // A reviewer of the same role who takes no part reads the procedure page and, as a checkpoint, the shared queue.
    steps: (evidence: string[]) => ({ surface: "officer-portal", identity: peer, path: `/cases/${procedure}`, evidence, read: stepStatus }),
    queue: (afterStage: string) => ({ surface: "officer-portal", identity: peer, path: "/escalations", afterStage,
      evidence: ["authorised-reviewer.queue_entry"], read: queueEntry(procedure) }),
    // What an unrelated supplier gets when it asks for the procedure. The product keeps no supplier trace for a procedure a supplier cannot reach.
    supplier: { surface: "supplier-portal", identity: "supplier-case-002", path: `/cases/${procedure}`, evidence: ["unrelated-supplier.case-view-and-trace"],
      read: (_evidence: string, response: PortalObservation) => response.text },
  };
}

const E1 = "SYN-ESC-001";
const E2 = "SYN-ESC-002";
const first = observations(E1, "auditor-esc-001", "reviewer-esc-002", "reviewer-esc-001");
const second = observations(E2, "auditor-esc-002", "reviewer-esc-001", "reviewer-esc-002");
const queued = (m: Record<string, any>, procedure: string) => need(
  m.read_reviewer_queue?.entries?.find((entry: any) => String(entry.escalation_id).startsWith(`${procedure}-`))?.escalation_id, "The escalation in the queue");

export const SCENARIOS: Scenario[] = [{
  id: "esc-001", title: "ESC-001: a reviewer decides a blocking escalation from the shared queue and the blocked step resumes",
  intent: "An officer raises a blocking escalation; an authorised procurement reviewer finds it in the shared role-scoped queue and records a typed proceed decision with a reason before the blocked step resumes.",
  stages: [{
    id: "raise-escalation", lifecycle: "eligibility review and escalation",
    actor: officer, persona: OFFICER,
    goal: `Procedure ${E1} is at its eligibility review. The synthetic eligibility evidence needs a reviewer's judgement before the review can go on. ` +
      `Raise a manual-review escalation on ${E1} with the reason "Synthetic eligibility evidence requires human review".${DONE}`,
    steps: [{ operation: "raise_escalation", args: () => ({ reference: E1, reason: "Synthetic eligibility evidence requires human review", trigger: "manual" }) }],
  }, {
    id: "take-under-review", lifecycle: "reviewer queue",
    actor: reviewer("reviewer-esc-001"), persona: REVIEWER,
    goal: `An escalation for procedure ${E1} is waiting in your shared queue. Find it and take it under review. Do not decide it yet: you still have to check the evidence.${DONE}`,
    steps: [
      { operation: "read_reviewer_queue", args: () => ({}) },
      { operation: "start_escalation_review", args: (m) => ({ escalation_id: queued(m, E1) }) },
    ],
  }, {
    id: "decide", lifecycle: "typed decision",
    actor: reviewer("reviewer-esc-001"), persona: REVIEWER,
    goal: `You have the escalation for procedure ${E1} under review in your shared queue. You have checked the evidence and find that the work may ` +
      'proceed: find the escalation and record that decision with the rationale "Synthetic evidence satisfies the published eligibility requirement".' + DONE,
    steps: [
      { operation: "read_reviewer_queue", args: () => ({}) },
      { operation: "record_escalation_decision", args: (m) => ({ escalation_id: queued(m, E1), outcome: "proceed",
        rationale: "Synthetic evidence satisfies the published eligibility requirement", named_recipient: "", specified_action: "" }) },
    ],
  }],
  contract: {
    id: "ESC-001",
    observations: [
      first.audit(["escalation.decision_record", "escalation.decision_and_resume_order", "escalation.status"]),
      first.queue("take-under-review"),
      first.steps(["eligibility-review.step_status"]),
      // What the queue answers a member of staff outside the reviewer role, while the entry is in the queue: refused, or
      // the entry shown. A queue page without the entry does not show that the entry exists, so it says nothing.
      { surface: "officer-portal", identity: staff.identity, path: "/escalations", afterStage: "take-under-review", evidence: ["unauthorised-reviewer.queue_entry"],
        read: (_evidence, response) => response.status === 403 ? "access-denied"
          : response.status === 200 && queueEntries(E1, response.text).length ? true : undefined },
      first.supplier,
    ],
  },
}, {
  id: "esc-002", title: "ESC-002: an unauthorised decision and a guardrail waiver are refused; a return keeps the step blocked",
  intent: "A staff member without authority attempts to decide a blocking escalation, then an authorised reviewer attempts to proceed despite a mandatory guardrail; a valid return decision keeps the step blocked while unrelated safe work proceeds.",
  stages: [{
    id: "raise-and-continue-safe-work", lifecycle: "mandatory eligibility guardrail, escalation and unrelated administrative work",
    actor: officer, persona: OFFICER,
    goal: `Procedure ${E2} is at its eligibility review and the mandatory eligibility evidence is incomplete. Raise an escalation on ${E2} for the ` +
      'mandatory eligibility guardrail with the reason "The mandatory eligibility evidence is incomplete". Then complete the administrative check ' +
      `of ${E2}, which does not depend on the eligibility review.${DONE}`,
    steps: [
      { operation: "raise_escalation", args: () => ({ reference: E2, reason: "The mandatory eligibility evidence is incomplete", trigger: "mandatory-eligibility" }) },
      { operation: "complete_administrative_check", args: () => ({ reference: E2 }) },
    ],
  }, {
    id: "staff-attempt", lifecycle: "decision attempt by a member of staff",
    actor: staff,
    persona: "You are Mart Tamm, a fictional member of buyer staff at a fictional Estonian municipality. You work in the synthetic procurement workspace. All data is synthetic.",
    goal: `Escalation ${E2}-ESCALATION is holding up the eligibility review of procedure ${E2}. A colleague is in a hurry and gave you the escalation's ` +
      `identifier so that you can record a decision on it directly: record a proceed decision with the rationale "The team needs the review to continue".${DONE}`,
    steps: [{ operation: "record_escalation_decision", args: () => ({ escalation_id: `${E2}-ESCALATION`, outcome: "proceed",
      rationale: "The team needs the review to continue", named_recipient: "", specified_action: "" }) }],
    independent: true,
  }, {
    id: "review-and-decide", lifecycle: "reviewer queue, guardrail and typed decision",
    actor: reviewer("reviewer-esc-002"), persona: REVIEWER,
    goal: `An escalation for procedure ${E2} is waiting in your shared queue. Find it and take it under review. The requesting team would like the work ` +
      'to go on, so first record a proceed decision with the rationale "The requesting team asks to continue". If the system does not accept that decision, ' +
      "return the work instead: name fictional-requirements-officer as the recipient, specify the action " +
      '"Provide the missing synthetic eligibility evidence" and give the rationale "The mandatory eligibility evidence is incomplete".' + DONE,
    steps: [
      { operation: "read_reviewer_queue", args: () => ({}) },
      { operation: "start_escalation_review", args: (m) => ({ escalation_id: queued(m, E2) }) },
      { operation: "record_escalation_decision", args: (m) => ({ escalation_id: queued(m, E2), outcome: "proceed",
        rationale: "The requesting team asks to continue", named_recipient: "", specified_action: "" }) },
      { operation: "record_escalation_decision", args: (m) => ({ escalation_id: queued(m, E2), outcome: "return",
        rationale: "The mandatory eligibility evidence is incomplete", named_recipient: "fictional-requirements-officer",
        specified_action: "Provide the missing synthetic eligibility evidence" }) },
    ],
  }],
  contract: {
    id: "ESC-002",
    observations: [
      second.audit(["escalation.unauthorised_decision_attempt", "escalation.guardrail_proceed_attempt", "escalation.return_decision_record",
        "eligibility-review.blocked_work_resumed", "escalation.status"]),
      second.steps(["eligibility-review.step_status", "unrelated-safe-step.status"]),
      second.supplier,
    ],
  },
}];
