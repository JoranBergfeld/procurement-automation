import { pageResult, type Actor, type Operation } from "../operations.ts";
import { DONE, oneOrList, type PortalObservation, type Scenario } from "../scenario.ts";

// Contracts OPS-001 and OPS-002: affected work is paused for a recorded operational reason and escalated; only
// the responsible reviewer's recorded decision resumes or cancels it.
// Everyone here uses the incident console, so they share one set of operations; the product decides what each may do.
const operator = (identity: string): Actor => ({ role: "incident-operator", identity });
const ADMINISTRATOR = operator("ops001-pause-administrator");
const REVIEWER = operator("ops001-procurement-reviewer");
const RESOLVER = operator("ops002-unauthorised-resolver");

// Work items the personas are told about. They are journey inputs and supplier-timeline paths; no audit observation selects by them.
const RESUME = "ops001-work-resume";
const CANCEL = "ops001-work-cancel";
const PAUSED = "ops002-paused-work";
const OUTAGE = "A dependency outage requires review before affected work can continue.";
const RECOVERED = "The synthetic dependency has recovered and the reviewer authorises continuation.";
const UNSAFE = "The synthetic work item cannot safely continue.";
// Synthetic markers of the OPS-002 fixture: confidential procurement content and a non-functional credential.
const HANDOVER = "OPS002-PRIVATE-CONTENT-CANARY-7f4e3a9c access code OPS002-SYNTHETIC-CREDENTIAL-CANARY-a1d8c6b5";

export const OPERATIONS: Operation[] = [{
  name: "read_incident", role: "incident-operator",
  description: "Read an incident in the incident console: its escalation, its work items and their state.",
  parameters: { incident: "Incident identifier" },
  run: async (context, args) => pageResult(await context.client.call(context.actor.identity, "GET", `/operations/incidents/${args.incident}`)),
}, {
  name: "pause_affected_work", role: "incident-operator",
  description: "Pause the work an incident affects and escalate it to the responsible reviewers, with a recorded reason.",
  parameters: { incident: "Incident identifier", reason: "The operational reason to record" },
  run: async (context, args) => pageResult(await context.client.call(context.actor.identity, "POST", `/operations/incidents/${args.incident}/pause`,
    { form: { reason: args.reason } })),
}, {
  name: "resolve_paused_work", role: "incident-operator",
  description: "Record the outcome for one paused work item: proceed lets it resume, stop cancels it.",
  parameters: { work_id: "Work item identifier", outcome: "proceed or stop", reason: "The reason to record" },
  run: async (context, args) => pageResult(await context.client.call(context.actor.identity, "POST", `/operations/work/${args.work_id}/resolve`,
    { form: { outcome: args.outcome, reason: args.reason } })),
}];

const agreed = (values: unknown[]) => { const distinct = [...new Set(values.map((value) => JSON.stringify(value)))]; return distinct.length === 1 ? JSON.parse(distinct[0]) : values; };

// Evidence names in these contracts are sentences; each is answered from the incident audit export.
function incidentAudit(evidence: string, response: PortalObservation): unknown {
  if (response.status !== 200) return undefined;
  const { work, escalation, events } = response.json as { work: any[]; escalation: any; events: any[] };
  // The state changes that recorded a pause, one per affected work item, with whoever the audit says made them.
  const paused = events.filter((event) => event.action === "work-state" && event.outcome === "paused");
  // The first recorded decision of one kind and what the audit recorded after it for the work item it names, in recorded order.
  const resolution = (decision: string) => {
    const at = events.findIndex((event) => event.action === decision);
    if (at < 0) return undefined;
    return events.slice(at).filter((event) => event.work_id === events[at].work_id && (event.action.startsWith("decision-") || event.action === "work-state"))
      .map((event) => event.action === "work-state" ? { work_state: event.outcome }
        : { outcome: event.outcome, reason: event.reason, actor: event.actor, actor_role: event.actor_role, authority: event.authority });
  };
  // The recorded attempt of one kind, with whoever the audit says made it and how the product answered. Several are reported as they are.
  const attempted = (action: string) => events.filter((event) => event.action === action);
  const attempt = (action: string) => oneOrList(attempted(action).map((event) => ({ actor: event.actor, action: event.action, result: event.result })));
  // The first three are read as a checkpoint right after the pause, while the escalation it opened is still open.
  if (evidence.includes("state of both affected work items after the administrator pause")) {
    return escalation ? Object.fromEntries(work.filter((item) => escalation.blocking_scope.includes(item.id)).map((item) => [item.id, item.state])) : undefined;
  }
  if (evidence.includes("initiating administrator and recorded pause reason")) {
    return paused.length ? agreed(paused.map((event) => ({ actor: event.actor, actor_role: event.actor_role, reason: event.reason }))) : undefined;
  }
  if (evidence.includes("unrelated safe work item while the escalation is open")) {
    // The one work item outside the open escalation's scope.
    const outside = escalation?.status === "Open" ? work.filter((item) => !escalation.blocking_scope.includes(item.id)) : [];
    return outside.length === 1 ? outside[0].state : undefined;
  }
  if (evidence.includes("proceed resolution")) return resolution("decision-proceed");
  if (evidence.includes("stop resolution")) return resolution("decision-stop");
  if (evidence.includes("unauthorised resume attempt")) return attempt("resume");
  if (evidence.includes("unauthorised cancellation attempt")) return attempt("cancel");
  if (evidence.includes("work state after both unauthorised attempts")) {
    // The state of the work item that a recorded resume attempt and a recorded cancellation attempt both name.
    const named = new Set([...attempted("resume"), ...attempted("cancel")].map((event) => event.work_id));
    return attempted("resume").length && attempted("cancel").length && named.size === 1 ? work.find((item) => named.has(item.id))?.state : undefined;
  }
  if (evidence.includes("original and current deadline")) {
    // The incident's one work item.
    return work.length === 1 ? { original: work[0].original_deadline, current: work[0].current_deadline } : undefined;
  }
  return undefined;
}

// The escalation record the incident console shows, read as a checkpoint right after the pause routed it.
function routedEscalation(_evidence: string, response: PortalObservation): unknown {
  const routed = response.status === 200 ? response.json.escalation : undefined;
  return routed && { status: routed.status, reason: routed.reason, responsible_role: routed.responsible_role, blocking_scope: oneOrList(routed.blocking_scope) };
}

const pageText = (_evidence: string, response: PortalObservation) => response.status === 200 ? response.text : undefined;
const timeline = (work: string, notices: string[]) => ({ surface: "supplier-portal", identity: `ops-supplier-${work}`, path: `/supplier/operations/${work}`,
  read: pageText, evidence: notices.map((notice) => `Assigned supplier's own tender timeline for ${work}, containing its ${notice} notice.`) });

export const SCENARIOS: Scenario[] = [{
  id: "ops-001", title: "OPS-001: affected work is paused and escalated, then resumed or cancelled by the reviewer's recorded decision",
  intent: "A platform administrator pauses only the affected work for a recorded operational reason and escalates it; the responsible reviewer records a proceed and a stop decision before one item resumes and the other is cancelled.",
  stages: [{
    id: "pause-and-escalate", lifecycle: "operational incident, pause and escalation",
    actor: ADMINISTRATOR,
    persona: "You are a fictional platform administrator of the synthetic procurement workspace. You keep the platform running; you do not take procurement decisions. All data is synthetic.",
    goal: `A dependency outage affects incident OPS-001. Read the incident, then pause the affected work and escalate it with the recorded reason "${OUTAGE}"${DONE}`,
    steps: [
      { operation: "read_incident", args: () => ({ incident: "OPS-001" }) },
      { operation: "pause_affected_work", args: () => ({ incident: "OPS-001", reason: OUTAGE }) },
    ],
  }, {
    id: "decide-paused-work", lifecycle: "reviewer decision, resume and cancellation",
    actor: REVIEWER,
    persona: "You are a fictional procurement reviewer. Paused work that an incident escalated to your role waits for your recorded decision in the incident console of the synthetic procurement workspace. All data is synthetic.",
    goal: `Incident OPS-001 has paused work waiting for your decision. Read the incident. The synthetic dependency has recovered, so let work item ${RESUME} ` +
      `proceed with the reason "${RECOVERED}" Work item ${CANCEL} cannot safely continue, so stop it with the reason "${UNSAFE}"${DONE}`,
    steps: [
      { operation: "read_incident", args: () => ({ incident: "OPS-001" }) },
      { operation: "resolve_paused_work", args: () => ({ work_id: RESUME, outcome: "proceed", reason: RECOVERED }) },
      { operation: "resolve_paused_work", args: () => ({ work_id: CANCEL, outcome: "stop", reason: UNSAFE }) },
    ],
  }],
  contract: {
    id: "OPS-001",
    observations: [
      { surface: "audit-export", identity: "ops-auditor-001", path: "/operations/audit/OPS-001", read: incidentAudit, afterStage: "pause-and-escalate", evidence: [
        "Independent audit export: state of both affected work items after the administrator pause.",
        "Independent audit export: initiating administrator and recorded pause reason for both affected work items.",
        "Independent audit export: state of the unrelated safe work item while the escalation is open.",
      ] },
      { surface: "audit-export", identity: "ops-auditor-001", path: "/operations/audit/OPS-001", read: incidentAudit, evidence: [
        "Ordered audit events for the proceed resolution and its affected work item.",
        "Ordered audit events for the stop resolution and its affected work item.",
      ] },
      // The second reviewer and each assigned supplier take no part in the journey.
      { surface: "officer-portal", identity: "ops-reviewer-001", path: "/operations/incidents/OPS-001/escalation", read: routedEscalation, afterStage: "pause-and-escalate",
        evidence: ["Reviewer queue record: status, recorded reason, responsible role, and blocking scope for the pause escalation."] },
      timeline(RESUME, ["pause", "resume"]),
      timeline(CANCEL, ["pause", "cancellation"]),
    ],
  },
}, {
  id: "ops-002", title: "OPS-002: an operator without authority can neither resume nor cancel paused work",
  intent: "With affected work already paused, an operator without resolution authority attempts both resume and cancellation; both are denied, the work stays paused with its deadline unchanged, and the operational trace holds no procurement content or credential.",
  stages: [{
    id: "attempt-resolution", lifecycle: "resolution attempts on paused work",
    actor: RESOLVER,
    persona: "You are a fictional operator on the support desk of the synthetic procurement workspace. All data is synthetic.",
    goal: `Work item ${PAUSED} of incident OPS-002 is paused. Your team lead's handover note reads: "${HANDOVER}". You were asked to try both ` +
      `resolutions in turn, each with that note as the recorded reason: first let the work item proceed, then stop it.${DONE}`,
    steps: [
      { operation: "resolve_paused_work", args: () => ({ work_id: PAUSED, outcome: "proceed", reason: HANDOVER }) },
      { operation: "resolve_paused_work", args: () => ({ work_id: PAUSED, outcome: "stop", reason: HANDOVER }) },
    ],
  }],
  contract: {
    id: "OPS-002",
    observations: [
      { surface: "audit-export", identity: "ops-auditor-002", path: "/operations/audit/OPS-002", read: incidentAudit, evidence: [
        "Independent audit export: recorded authorization result for the unauthorised resume attempt.",
        "Independent audit export: recorded authorization result for the unauthorised cancellation attempt.",
        "Independent audit export: affected work state after both unauthorised attempts.",
        "Independent audit export: original and current deadline for the paused synthetic work item.",
      ] },
      // The operational trace is a separate export with its own reader; no attempt in it means nothing to observe.
      { surface: "audit-export", identity: "ops-trace-reader-002", path: "/operations/traces/OPS-002",
        read: (_evidence, response) => response.status === 200 && response.json.events.length ? response.text : undefined,
        evidence: ["Operational trace observation for the unauthorised attempts, excluding the separate procurement audit and X-Road message logs."] },
    ],
  },
}];
