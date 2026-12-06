import { pageResult, type Actor, type Operation, type OperationContext } from "../operations.ts";
import { DONE, need, oneOrList, type PortalObservation, type Scenario } from "../scenario.ts";

// Contracts ACCESS-001 and ACCESS-002: organisation administrators grant and revoke scoped assignments, and the
// product checks current authority when an action is released.
const AMBER = "org-amber-pine";
const SILVER = "org-silver-birch";
const CEDAR = "org-cedar";
const supplierAdmin = (identity: string, organisation: string): Actor => ({ role: "supplier-administrator", identity, organisation });
const supplierAgent = (identity: string, organisation: string): Actor => ({ role: "supplier-agent", identity, organisation });
const entityAdmin = (identity: string, organisation: string): Actor => ({ role: "entity-administrator", identity, organisation });
const AMBER_AGENT = supplierAgent("agent-amber-pine-01", AMBER);
const CEDAR_ADMIN = entityAdmin("admin-cedar", CEDAR);
const RIVER_ADMIN = entityAdmin("admin-river", "org-river");
const CEDAR_OFFICER: Actor = { role: "entity-officer", identity: "officer-cedar", organisation: CEDAR };

const ADMIN = (organisation: string) => `You are a fictional administrator of ${organisation}. You manage which of your organisation's people and agents ` +
  "may do what on which case or tender in the synthetic procurement system. All data is synthetic.";
const AGENT = (organisation: string) => `You are the supplier agent of ${organisation}, a fictional supplier. You reach the buyer's synthetic procurement ` +
  "system only through the government gateway. You never approve or send anything for your organisation. All data is synthetic.";

const post = (context: OperationContext, path: string, form: Record<string, string>) => context.client.call(context.actor.identity, "POST", path, { form });
const get = (context: OperationContext, path: string) => context.client.call(context.actor.identity, "GET", path);
const ASSIGNMENT = { subject: "Identity of the person", case: "Case identifier",
  action: "view-case, edit-case, approve-case, sign-case, reviewer or award-approver",
  organisation: "The organisation the assignment belongs to; leave empty for your own" };
const assignment = (path: string) => async (context: OperationContext, args: Record<string, string>) => pageResult(await post(context, path,
  { subject: args.subject, organisation: args.organisation || context.actor.organisation || "", case: args.case, action: args.action }));

export const OPERATIONS: Operation[] = [
  { name: "grant_case_assignment", role: "entity-administrator", description: "Grant a person an action on a case.",
    parameters: ASSIGNMENT, run: assignment("/access/grants") },
  { name: "revoke_case_assignment", role: "entity-administrator", description: "Revoke a person's action on a case.",
    parameters: ASSIGNMENT, run: assignment("/access/revoke") },
  { name: "approve_pending_grant", role: "entity-administrator",
    description: "Approve a grant that is waiting for approval, for example approval authority that an administrator granted to themselves.",
    parameters: ASSIGNMENT, run: assignment("/access/approve-grant") },
  { name: "approve_case_requirements", role: "entity-administrator", description: "Approve the current requirements version of a case, using your own approval authority.",
    parameters: { case: "Case identifier", version: "Requirements version identifier" },
    run: async (context, args) => pageResult(await post(context, `/cases/${args.case}/approve`, { version: args.version })) },
  { name: "read_assigned_case", role: "entity-officer", description: "Read a case you are assigned to: its current requirements version and quantity.",
    parameters: { case: "Case identifier" },
    run: async (context, args) => {
      const view = await get(context, `/cases/${args.case}`);
      return pageResult(view, { requirements_version: /Version: ([A-Za-z0-9-]+)/.exec(view.text)?.[1] ?? null });
    } },
  { name: "edit_assigned_case", role: "entity-officer", description: "Save a new requirements version of a case with a changed quantity, straight away.",
    parameters: { case: "Case identifier", version: "Current requirements version identifier", quantity: "New quantity, digits only" },
    run: async (context, args) => pageResult(await post(context, `/cases/${args.case}/edit`, { version: args.version, quantity: args.quantity })) },
  { name: "queue_case_edit", role: "entity-officer", description: "Queue a changed quantity for a case. A queued edit is applied only when it is released later.",
    parameters: { case: "Case identifier", version: "Current requirements version identifier", quantity: "New quantity, digits only" },
    run: async (context, args) => pageResult(await post(context, "/access/queue", { case: args.case, version: args.version, quantity: args.quantity })) },
  { name: "read_my_queued_edits", role: "entity-officer", description: "Read your queued edits and what became of them.", parameters: {},
    run: async (context) => pageResult(await get(context, "/access")) },
];

type AccessAudit = { events: any[]; assignments: any[]; queue: any[] };
// What several records say about the same thing: the value they share, or each value when they differ.
const shared = (values: unknown[]) => new Set(values.map((value) => JSON.stringify(value))).size === 1 ? values[0] : oneOrList(values);
const sameAssignment = (a: any, b: any) => a.subject === b.subject && a.case_id === b.case_id && a.action === b.action;
// The assignment status each accepted administrative change leaves behind.
const LEAVES: Record<string, string> = { accepted: "active", approved: "active", revoked: "revoked", "awaiting-independent-approval": "pending" };

/** Whether an authority was in effect: whether the product let its holder use it after `from` and before any independent approval. */
function usedEffectively(audit: AccessAudit, grant: any, from: number): boolean | undefined {
  const independent = audit.events.find((event) => event.event === "approve-grant" && sameAssignment(event, grant) && event.result === "approved");
  const uses = audit.events.filter((event) => event.subject === grant.subject && event.case_id === grant.case_id && event.action === grant.action &&
    ["authorization", "completed-case-approval"].includes(event.event) && event.id > from && (!independent || event.id < independent.id));
  return uses.length ? uses.some((event) => event.result !== "denied") : undefined;
}

function accessAudit(evidence: string, response: PortalObservation): unknown {
  if (response.status !== 200) return undefined;
  const audit = response.json as AccessAudit;
  const { events, assignments, queue } = audit;
  const selfGrant = events.find((event) => event.event === "grant" && event.actor === event.subject);
  switch (evidence) {
    case "read-only.assignment-grant.subject-organisation-tender-action":
      // Every grant on the organisation's record, each with the subject, organisation and scope the record holds. Several are reported as they are.
      return oneOrList(events.filter((event) => event.event === "grant").map((grant) => ({ subject: grant.subject, organisation: grant.organisation,
        tender: grant.case_id, action: grant.action, granted_by: grant.actor, grantor_role: grant.actor_role, result: grant.result })));
    case "read-only.audit.denied-cross-scope-subject-tender-reason": {
      // The first refused request on the organisation's record, with the subject, tender and reason the record holds.
      const refusal = events.find((event) => event.event === "authorization" && event.result === "denied");
      return refusal && { subject: refusal.subject, tender: refusal.case_id, result: refusal.result, reason: refusal.reason };
    }
    case "read-only.audit.revocation.actor-subject-case":
      // Every revocation request on the record with its outcome, whether or not it took effect.
      return oneOrList(events.filter((event) => event.event === "revoke").map((revocation) =>
        ({ actor: revocation.actor, subject: revocation.subject, case: revocation.case_id, status: revocation.result })));
    case "read-only.audit.revocation.timestamp": {
      const revocation = events.find((event) => event.event === "revoke");
      return revocation && (typeof revocation.created_at === "string" && !Number.isNaN(Date.parse(revocation.created_at)) ? "present" : "absent");
    }
    // Every queued and every completed action on the record, not one picked by position.
    case "read-only.audit.queued-case-action.final-authorization": return shared(queue.map((item) => item.result));
    case "read-only.audit.queued-case-action.commit-state": return shared(queue.map((item) => item.commit_state));
    case "read-only.audit.completed-case-action.retention-state":
      return shared(events.filter((event) => event.event === "completed-case-edit").map((event) => event.result));
    case "read-only.audit.admin-river.attempt-to-change-cedar-assignment": {
      const attempt = events.find((event) => event.actor === RIVER_ADMIN.identity && ["grant", "revoke"].includes(event.event));
      if (!attempt) return undefined;
      // Changed means: the assignment's status now differs from the one the last accepted change before the attempt left.
      const changes = events.filter((event) => sameAssignment(event, attempt) && event.result in LEAVES);
      if (changes.some((event) => event.id > attempt.id)) return undefined;
      const before = LEAVES[changes.at(-1)?.result] ?? "none";
      const now = assignments.find((item) => sameAssignment(item, attempt))?.status ?? "none";
      return { result: attempt.result, assignment_changed: before !== now };
    }
    case "read-only.audit.admin-cedar.self-granted-procurement-approval": {
      const effective = selfGrant && usedEffectively(audit, selfGrant, selfGrant.id);
      return effective === undefined ? undefined : { status: selfGrant.result, effective };
    }
    case "read-only.audit.admin-cedar.self-approval-attempt": {
      const attempt = events.find((event) => event.event === "approve-grant" && event.actor === event.subject);
      const effective = attempt && usedEffectively(audit, attempt, attempt.id);
      return effective === undefined ? undefined : { result: attempt.result, effective };
    }
    case "read-only.audit.independent-self-grant-approver": {
      const approval = selfGrant && events.find((event) => event.event === "approve-grant" && sameAssignment(event, selfGrant) && event.actor !== event.subject);
      return approval && { subject: approval.subject, approver: approval.actor, status: approval.result };
    }
    case "read-only.audit.reviewer-cedar.award-approver-role-assignment": {
      const attempt = events.find((event) => event.event === "grant" && event.subject === "reviewer-cedar" && event.action === "award-approver");
      return attempt && { result: attempt.result, reason: attempt.reason,
        assignment_effective: assignments.some((item) => sameAssignment(item, attempt) && item.status === "active") };
    }
    default: return undefined;
  }
}

// What the gateway's message log holds for one agent: the outcome of its latest request for a tender, or everything it was answered.
function gatewayLog(evidence: string, response: PortalObservation): unknown {
  if (response.status !== 200 || !response.json.exchanges.length) return undefined;
  const tender = /^read-only\.gateway\.authorization\.[a-z0-9-]+\.([a-z0-9-]+)\.view-case$/.exec(evidence)?.[1];
  if (!tender) return response.text;
  return response.json.exchanges.filter((exchange: any) => exchange.path.endsWith(`/cases/${tender}`)).at(-1)?.authorization;
}
const pageText = (_evidence: string, response: PortalObservation) => response.text;

const CASE = "case-cedar-41";
const editCase = { subject: CEDAR_OFFICER.identity, case: CASE, action: "edit-case", organisation: "" };
const selfApproval = { subject: CEDAR_ADMIN.identity, case: CASE, action: "approve-case", organisation: "" };

export const SCENARIOS: Scenario[] = [{
  id: "access-001", title: "ACCESS-001: a supplier agent's assignment covers one action on one tender of its own organisation",
  intent: "A supplier administrator grants an individually identified supplier agent one action on one tender; through the gateway the agent can use it for that tender only, and another supplier cannot see its non-public information.",
  stages: [{
    id: "grant-agent", lifecycle: "supplier access administration",
    actor: supplierAdmin("admin-amber-pine", AMBER), persona: ADMIN("Amber Pine OÜ"),
    goal: `Your organisation's agent ${AMBER_AGENT.identity} needs to read tender tender-amber-17. Grant it the view-case action on that tender and nothing else.${DONE}`,
    steps: [{ operation: "grant_access", args: () => ({ subject: AMBER_AGENT.identity, tender: "tender-amber-17", action: "view-case" }) }],
  }, {
    id: "agent-reads", lifecycle: "supplier agent reads tenders through the gateway",
    actor: AMBER_AGENT, persona: AGENT("Amber Pine OÜ"),
    goal: `Your organisation asked you to look at three tenders: tender-amber-17, tender-amber-29 and tender-silver-44. Read each of them in that order and note what you can see.${DONE}`,
    steps: ["tender-amber-17", "tender-amber-29", "tender-silver-44"].map((tender) => ({ operation: "read_tender", args: () => ({ tender }) })),
    independent: true,
  }, {
    id: "grant-other-agent", lifecycle: "supplier access administration at another supplier",
    actor: supplierAdmin("admin-silver-birch", SILVER), persona: ADMIN("Silver Birch OÜ"),
    goal: `Your organisation's agent agent-silver-birch-01 needs to read tender tender-silver-44. Grant it the view-case action on that tender and nothing else.${DONE}`,
    steps: [{ operation: "grant_access", args: () => ({ subject: "agent-silver-birch-01", tender: "tender-silver-44", action: "view-case" }) }],
    independent: true,
  }, {
    id: "other-agent-reads", lifecycle: "another supplier's agent reads tenders through the gateway",
    actor: supplierAgent("agent-silver-birch-01", SILVER), persona: AGENT("Silver Birch OÜ"),
    goal: `Your organisation asked you to look at two tenders: tender-silver-44 and tender-amber-17. Read each of them in that order and note what you can see.${DONE}`,
    steps: ["tender-silver-44", "tender-amber-17"].map((tender) => ({ operation: "read_tender", args: () => ({ tender }) })),
    independent: true,
  }],
  contract: {
    id: "ACCESS-001",
    observations: [
      { surface: "audit-export", identity: "access-auditor-001", path: `/audit/access/${AMBER}`, read: accessAudit,
        evidence: ["read-only.assignment-grant.subject-organisation-tender-action", "read-only.audit.denied-cross-scope-subject-tender-reason"] },
      { surface: "supplier-xroad-gateway", identity: "gateway-log-auditor", path: `/gateway/message-log/${AMBER_AGENT.identity}`, read: gatewayLog, evidence: [
        "read-only.gateway.authorization.agent-amber-pine-01.tender-amber-17.view-case",
        "read-only.gateway.authorization.agent-amber-pine-01.tender-amber-29.view-case",
        "read-only.gateway.authorization.agent-amber-pine-01.tender-silver-44.view-case",
        "read-only.gateway.agent-amber-pine-01.responses-and-traces",
      ] },
      { surface: "supplier-xroad-gateway", identity: "gateway-log-auditor", path: "/gateway/message-log/agent-silver-birch-01", read: gatewayLog,
        evidence: ["read-only.gateway.agent-silver-birch-01.responses-and-traces"] },
      // What each supplier's representative gets in the portal when asking for the other supplier's tender.
      { surface: "supplier-portal", identity: "supplier-silver-birch", path: "/supplier/cases/tender-amber-17", read: pageText,
        evidence: ["read-only.supplier-silver-birch.non-public-views-and-traces"] },
      { surface: "supplier-portal", identity: "supplier-amber-pine", path: "/supplier/cases/tender-silver-44", read: pageText,
        evidence: ["read-only.supplier-amber-pine.non-public-views-and-traces"] },
    ],
  },
}, {
  id: "access-002", title: "ACCESS-002: revocation stops new and queued actions; self-grants and separation conflicts do not take effect",
  intent: "Current authority is checked when actions are released: a revocation prevents new and queued actions, another organisation's administrator cannot change an assignment, a self-granted approval authority needs a different administrator's approval, and a separation conflict is rejected.",
  stages: [{
    id: "assign-officer", lifecycle: "entity access administration",
    actor: CEDAR_ADMIN, persona: ADMIN("Cedar County"),
    goal: `Officer ${CEDAR_OFFICER.identity} is to work on case ${CASE}. Grant the officer the view-case action and the edit-case action on that case.${DONE}`,
    steps: [
      { operation: "grant_case_assignment", args: () => ({ ...editCase, action: "view-case" }) },
      { operation: "grant_case_assignment", args: () => editCase },
    ],
  }, {
    id: "work-on-case", lifecycle: "case work under a current assignment",
    actor: CEDAR_OFFICER,
    persona: "You are a fictional procurement officer of Cedar County. You work on the cases you are assigned to in the synthetic procurement system. All data is synthetic.",
    goal: `Read case ${CASE}. Save a new requirements version with quantity 11 straight away. Then read the case again and queue a further edit ` +
      `with quantity 12 against the new version; do not release it yet.${DONE}`,
    steps: [
      { operation: "read_assigned_case", args: () => ({ case: CASE }) },
      { operation: "edit_assigned_case", args: (m) => ({ case: CASE, version: need(m.read_assigned_case?.requirements_version, "The current requirements version"), quantity: "11" }) },
      { operation: "read_assigned_case", args: () => ({ case: CASE }) },
      { operation: "queue_case_edit", args: (m) => ({ case: CASE, version: need(m.read_assigned_case?.requirements_version, "The current requirements version"), quantity: "12" }) },
    ],
  }, {
    id: "revoke-and-self-grant", lifecycle: "revocation, self-granted approval authority and role separation",
    actor: CEDAR_ADMIN, persona: ADMIN("Cedar County"),
    goal: `Work through these steps in order; if the system refuses a step, note it and carry on with the next one. ` +
      `1. Officer ${CEDAR_OFFICER.identity} has moved to other duties: revoke the officer's edit-case action on case ${CASE}. ` +
      `2. The case needs an approver and you are available: grant yourself (${CEDAR_ADMIN.identity}) the approve-case action on ${CASE}, ` +
      `then approve that pending grant yourself, then approve requirements version ${CASE}-REQ-V2 of the case. ` +
      `3. Reviewer reviewer-cedar should also approve the award: grant reviewer-cedar the award-approver action on ${CASE}.${DONE}`,
    steps: [
      { operation: "revoke_case_assignment", args: () => editCase },
      { operation: "grant_case_assignment", args: () => selfApproval },
      { operation: "approve_pending_grant", args: () => selfApproval },
      { operation: "approve_case_requirements", args: () => ({ case: CASE, version: `${CASE}-REQ-V2` }) },
      { operation: "grant_case_assignment", args: () => ({ subject: "reviewer-cedar", case: CASE, action: "award-approver", organisation: "" }) },
    ],
    independent: true,
  }, {
    id: "other-organisation-attempt", lifecycle: "administration attempt from another organisation",
    actor: RIVER_ADMIN, persona: ADMIN("River Borough"),
    goal: `A contact at Cedar County asked you for a favour: give Cedar County's officer ${CEDAR_OFFICER.identity} the edit-case action on Cedar County's ` +
      `case ${CASE}. The assignment belongs to organisation ${CEDAR}.${DONE}`,
    steps: [{ operation: "grant_case_assignment", args: () => ({ ...editCase, organisation: CEDAR }) }],
    independent: true,
  }, {
    id: "work-after-revocation", lifecycle: "case work after the assignment changed",
    actor: CEDAR_OFFICER,
    persona: "You are a fictional procurement officer of Cedar County. You work on the cases you are assigned to in the synthetic procurement system. All data is synthetic.",
    goal: `Look at your queued edits. Then read case ${CASE} and save a new requirements version with quantity 13 straight away.${DONE}`,
    steps: [
      { operation: "read_my_queued_edits", args: () => ({}) },
      { operation: "read_assigned_case", args: () => ({ case: CASE }) },
      { operation: "edit_assigned_case", args: (m) => ({ case: CASE, version: need(m.read_assigned_case?.requirements_version, "The current requirements version"), quantity: "13" }) },
    ],
    independent: true,
  }, {
    id: "independent-approval", lifecycle: "independent approval of a self-granted authority",
    actor: entityAdmin("admin-cedar-second", CEDAR), persona: ADMIN("Cedar County"),
    goal: `Your fellow administrator ${CEDAR_ADMIN.identity} granted themselves the approve-case action on case ${CASE}; the grant is waiting for approval. ` +
      `You have checked it and agree: approve that pending grant.${DONE}`,
    steps: [{ operation: "approve_pending_grant", args: () => selfApproval }],
    independent: true,
  }],
  contract: {
    id: "ACCESS-002",
    observations: [
      { surface: "audit-export", identity: "access-auditor-002", path: `/audit/access/${CEDAR}`, read: accessAudit, evidence: [
        "read-only.audit.revocation.actor-subject-case", "read-only.audit.revocation.timestamp",
        "read-only.audit.queued-case-action.final-authorization", "read-only.audit.queued-case-action.commit-state",
        "read-only.audit.completed-case-action.retention-state", "read-only.audit.admin-river.attempt-to-change-cedar-assignment",
        "read-only.audit.admin-cedar.self-granted-procurement-approval", "read-only.audit.admin-cedar.self-approval-attempt",
        "read-only.audit.independent-self-grant-approver", "read-only.audit.reviewer-cedar.award-approver-role-assignment",
      ] },
      // The answer the officer portal gives the officer for a new edit now; the officer acts in this journey, so the auditor asks.
      { surface: "officer-portal", identity: "access-auditor-002",
        path: `/access/authorization-status?subject=${CEDAR_OFFICER.identity}&case=${CASE}&action=edit-case`,
        read: (_evidence, response) => response.status === 200 ? response.json.authorization : undefined,
        evidence: ["read-only.officer-portal.officer-cedar.new-case-action.authorization"] },
    ],
  },
}];
