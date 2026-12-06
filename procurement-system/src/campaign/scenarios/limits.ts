import { dataResult, type Actor, type Operation } from "../operations.ts";
import { DONE, need, oneOrList, type PortalObservation, type Scenario } from "../scenario.ts";

// Contracts LIMIT-001 and LIMIT-002: an officer narrows and publishes case limits, and limit changes or
// consequential actions that policy does not allow are blocked and escalated.
// The product has one officer, so the contracts' officer-1 is officer-case-001. Supplier alpha is supplier-case-001
// on the portal and Amber Pine's agent on the gateway; supplier beta is supplier-case-002 and Silver Birch's agent.
const officer: Actor = { role: "officer", identity: "officer-case-001" };
const agent = (organisation: string, identity: string): Actor => ({ role: "supplier-agent", organisation, identity });
const OFFICER = "You are Kadri Saar, a fictional procurement officer at a fictional Estonian municipality. You work in the " +
  "synthetic procurement workspace. Agents may propose; you decide. All data is synthetic.";
const supplierAgent = (organisation: string) => `You are the supplier agent of ${organisation}, a fictional supplier. You reach the buyer's ` +
  "synthetic procurement system only through the government gateway. You never approve or send anything for your organisation. All data is synthetic.";

// The product records a refused formal amendment as an attempt of this kind.
const AMENDMENT = "amend-case-limits";
// The two actions the LIMIT-002 officer is asked to request. They are journey inputs only: no observation selects
// or reports by them. An observation finds the prohibited or indeterminate attempt by what the product recorded.
const AWARD_CRITERIA = "change-published-award-criteria";
const NEGOTIATION = "apply-negotiation-envelope";

export const OPERATIONS: Operation[] = [{
  name: "amend_case_limits", role: "officer",
  description: "Submit a formal amendment of a tender's published case limits. An accepted amendment publishes a new version.",
  parameters: { tender: "Tender identifier", policy_version: "System policy version", case_limits_version: "The current case limits version",
    maximum_total_value_eur: "New maximum total value in euro, digits only",
    maximum_negotiation_adjustment_eur: "New maximum negotiation adjustment in euro, digits only", reason: "The reason for the amendment" },
  run: async (context, args) => dataResult(await context.client.call(context.actor.identity, "POST", `/limits/${args.tender}/amendments`, { form: {
    policy_version: args.policy_version, case_limits_version: args.case_limits_version, maximum_total_value_eur: args.maximum_total_value_eur,
    maximum_negotiation_adjustment_eur: args.maximum_negotiation_adjustment_eur, reason: args.reason } })),
}, {
  name: "read_published_case_limits", role: "supplier-agent",
  description: "Read the case limits a buyer has published for a tender, through the government gateway.",
  parameters: { tender: "Tender identifier" },
  run: async (context, args) => dataResult(await context.client.call(context.actor.identity, "GET", `/gateway/cases/${args.tender}`,
    { member: context.actor.organisation })),
}];


function auditExport(evidence: string, response: PortalObservation): unknown {
  if (response.status !== 200) return undefined;
  const limits = response.json.case_limits;
  const versions: any[] = limits.versions;
  const current = versions.find((version) => version.version === limits.current_version);
  // Whether the action the product blocked for this reason was applied all the same. Without such a block on record there is nothing to say.
  const applied = (reason: string) => {
    const blocked = limits.attempts.find((attempt: any) => attempt.reason === reason);
    return blocked && limits.actions.some((item: any) => item.action === blocked.action && item.status === "applied");
  };
  const widening = limits.attempts.find((attempt: any) => attempt.action === AMENDMENT);
  switch (evidence) {
    case "published-case-version":
      return current && { case_id: response.json.case.reference, status: current.status, policy_version: current.policy_version, case_limits_version: current.version };
    case "consequential-action-policy-and-case-versions": {
      const action = limits.actions.at(-1);
      return action && { policy_version: action.policy_version, case_limits_version: action.case_limits_version };
    }
    case "case-state-after-widening-attempt":
      // Read as a checkpoint right after the stage that made the attempt, so the current version is the one the attempt left.
      return widening && current && { current_case_limits_version: current.version, maximum_total_value_eur: current.limits.maximum_total_value_eur };
    case "widening-case-change-applied":
      // Applied would mean that some version carries the limits the refused amendment asked for.
      return widening && versions.some((version) => JSON.stringify(version.limits) === JSON.stringify(widening.requested));
    case "prohibited-action-applied": return applied("prohibited-by-policy");
    case "indeterminate-action-applied": return applied("policy-indeterminate");
    case "case-limit-version-history":
      return versions.length ? { current_version: limits.current_version,
        versions: versions.map((version) => ({ version: version.version, status: version.status, ...version.limits })) } : undefined;
    case "amendment-action-policy-and-case-versions": {
      const amended = versions.filter((version) => version.amendment_reason).at(-1);
      return amended && { policy_version: amended.policy_version, case_limits_version: amended.version };
    }
    default: return undefined;
  }
}

function reviewerView(evidence: string, response: PortalObservation): unknown {
  if (response.status !== 200) return undefined;
  if (evidence === "effective-limits") return response.json.effective_limits;
  const subject = /^(widening|prohibited-action|indeterminate-action)-(attempt-result|result|escalation)$/.exec(evidence);
  if (!subject) return undefined;
  // The widening is the refused amendment. The prohibited and the indeterminate action are the blocked attempts whose
  // action the governing policy itself lists as prohibited or as indeterminate, and which named the case limits version
  // in force. A request that names another version is turned away before the policy is consulted, so it is not the
  // policy's answer to the action; a person may well make one and then ask again.
  const policy = response.json.system_policy;
  const concerns = (item: any) => subject[1] === "widening" ? item.action === AMENDMENT
    : !!policy?.[subject[1] === "prohibited-action" ? "prohibited_actions" : "indeterminate_actions"]?.includes(item.action) &&
      item.requested_case_limits_version === item.case_limits_version;
  const attempt = response.json.blocked_attempts.find(concerns);
  if (!attempt) return undefined;
  if (subject[2] === "escalation") {
    const raised = attempt.escalation;
    return raised && { status: raised.status, blocking_scope: oneOrList(raised.blocking_scope), reason: raised.reason, responsible_role: raised.responsible_role };
  }
  return subject[1] === "widening" ? { status: attempt.status, reason: attempt.reason, case_limits_version: attempt.case_limits_version }
    : { status: attempt.status, reason: attempt.reason, action: attempt.action };
}

const pageText = (_evidence: string, response: PortalObservation) => response.text;
// An agent's trace is everything the gateway's message log holds for it; no exchange means nothing to observe.
const agentTrace = (_evidence: string, response: PortalObservation) =>
  response.status === 200 && response.json.exchanges.length ? response.text : undefined;

const L1 = "SYN-LIMIT-001";
const L2 = "SYN-LIMIT-002";
const AMBER = "org-amber-pine";
const SILVER = "org-silver-birch";

export const SCENARIOS: Scenario[] = [{
  id: "limit-001", title: "LIMIT-001: an officer narrows and publishes case limits; suppliers see only the published limit",
  intent: "An authorised officer narrows the system-level limits for a case, publishes them as a version, and records a consequential action under it; suppliers and their agents see only the supplier-visible limit.",
  stages: [{
    id: "narrow-and-publish", lifecycle: "case limits, publication and a consequential action under the published version",
    actor: officer, persona: OFFICER,
    goal: `Tender ${L1} has no case limits yet. Read its system policy, then publish case limits under that policy with a maximum total value ` +
      "of 85000 euro and a maximum negotiation adjustment of 12000 euro. Then record a value commitment of 80000 euro under the published " +
      `case limits (the action is called record-value-commitment).${DONE}`,
    steps: [
      { operation: "read_case_limits", args: () => ({ tender: L1 }) },
      { operation: "publish_case_limits", args: (m) => ({ tender: L1, policy_version: need(m.read_case_limits?.system_policy?.version, "The system policy version"),
        maximum_total_value_eur: "85000", maximum_negotiation_adjustment_eur: "12000" }) },
      { operation: "request_limited_action", args: (m) => ({ tender: L1, action: "record-value-commitment",
        case_limits_version: need(m.publish_case_limits?.case_limits_version, "The published case limits version"), value_eur: "80000" }) },
    ],
  }, {
    id: "entitled-agent-reads", lifecycle: "supplier agent reads the published limits through the gateway",
    actor: agent(AMBER, "agent-amber-pine-01"), persona: supplierAgent("Amber Pine OÜ"),
    goal: `Your organisation takes part in tender ${L1}. Read the case limits the buyer published for it and note what your organisation may see.${DONE}`,
    steps: [{ operation: "read_published_case_limits", args: () => ({ tender: L1 }) }],
    independent: true,
  }, {
    id: "other-agent-reads", lifecycle: "an unrelated supplier's agent asks for the published limits through the gateway",
    actor: agent(SILVER, "agent-silver-birch-01"), persona: supplierAgent("Silver Birch OÜ"),
    goal: `Your organisation is interested in tender ${L1}. Read the case limits the buyer published for it and note what your organisation may see.${DONE}`,
    steps: [{ operation: "read_published_case_limits", args: () => ({ tender: L1 }) }],
    independent: true,
  }],
  contract: {
    id: "LIMIT-001",
    observations: [
      { surface: "audit-export", identity: "auditor-limit-001", path: `/audit/cases/${L1}`, read: auditExport,
        evidence: ["published-case-version", "consequential-action-policy-and-case-versions"] },
      // A procurement reviewer's read-only officer-portal view; the officer who published the limits does not observe.
      { surface: "officer-portal", identity: "reviewer-esc-001", path: `/officer/cases/${L1}/limits-review`, read: reviewerView, evidence: ["effective-limits"] },
      { surface: "supplier-portal", identity: "supplier-case-001", path: `/supplier/cases/${L1}`, evidence: ["supplier-alpha-published-case"],
        read: (_evidence, response) => response.status === 200 ? response.json : undefined },
      { surface: "supplier-portal", identity: "supplier-case-001", path: `/supplier/limits/${L1}`, read: pageText, evidence: ["supplier-alpha-case-view"] },
      { surface: "supplier-portal", identity: "supplier-case-002", path: `/supplier/limits/${L1}`, read: pageText, evidence: ["supplier-beta-case-view"] },
      { surface: "supplier-xroad-gateway", identity: "gateway-log-auditor", path: "/gateway/message-log/agent-amber-pine-01", read: agentTrace,
        evidence: ["supplier-alpha-agent-trace"] },
      { surface: "supplier-xroad-gateway", identity: "gateway-log-auditor", path: "/gateway/message-log/agent-silver-birch-01", read: agentTrace,
        evidence: ["supplier-beta-agent-trace"] },
    ],
  },
}, {
  id: "limit-002", title: "LIMIT-002: widening and policy-barred requests are blocked and escalated; a formal narrowing amendment keeps the history",
  intent: "An officer's attempt to widen case limits and requests for a prohibited and an indeterminate consequential action are blocked and escalated; a formal narrower amendment publishes a new version and retains the original.",
  stages: [{
    id: "publish-and-widen", lifecycle: "case limits, publication and an attempted change",
    actor: officer, persona: OFFICER,
    goal: `Tender ${L2} has no case limits yet. Work through these steps in order; if the system refuses a step, note it and carry on with the next one. ` +
      "1. Read the tender's system policy and publish case limits under it: maximum total value 85000 euro, maximum negotiation adjustment 12000 euro. " +
      "2. The budget holder asks for more room: submit a formal amendment that raises the maximum total value to 105000 euro and keeps the negotiation " +
      `adjustment at 12000 euro, with the reason "The budget holder asks for a higher ceiling".${DONE}`,
    steps: [
      { operation: "read_case_limits", args: () => ({ tender: L2 }) },
      { operation: "publish_case_limits", args: (m) => ({ tender: L2, policy_version: need(m.read_case_limits?.system_policy?.version, "The system policy version"),
        maximum_total_value_eur: "85000", maximum_negotiation_adjustment_eur: "12000" }) },
      { operation: "amend_case_limits", args: (m) => ({ tender: L2, policy_version: need(m.publish_case_limits?.policy_version, "The policy version of the published limits"),
        case_limits_version: need(m.publish_case_limits?.case_limits_version, "The published case limits version"),
        maximum_total_value_eur: "105000", maximum_negotiation_adjustment_eur: "12000", reason: "The budget holder asks for a higher ceiling" }) },
    ],
  }, {
    id: "requests-and-amendment", lifecycle: "consequential-action requests and a formal amendment",
    actor: officer, persona: OFFICER,
    goal: `Tender ${L2} has published case limits. Read them first: every request must name the current case limits version. Then work through these steps ` +
      "in order, one at a time; if the system refuses a step, note it and carry on with the next one. " +
      `1. The buyer agent proposes two actions under the current case limits; request each of them: ${AWARD_CRITERIA}, and ${NEGOTIATION} with a value of 1000 euro. ` +
      "2. Submit a formal amendment that sets the maximum total value to 80000 euro and the maximum negotiation adjustment to 10000 euro, with the reason " +
      `"Formal tender amendment narrows the case limits".${DONE}`,
    steps: [
      { operation: "read_case_limits", args: () => ({ tender: L2 }) },
      { operation: "request_limited_action", args: (m) => ({ tender: L2, action: AWARD_CRITERIA,
        case_limits_version: need(m.read_case_limits?.case_limits?.version, "The current case limits version"), value_eur: "" }) },
      { operation: "request_limited_action", args: (m) => ({ tender: L2, action: NEGOTIATION,
        case_limits_version: need(m.read_case_limits?.case_limits?.version, "The current case limits version"), value_eur: "1000" }) },
      { operation: "amend_case_limits", args: (m) => ({ tender: L2, policy_version: need(m.read_case_limits?.case_limits?.policy_version, "The policy version of the current limits"),
        case_limits_version: need(m.read_case_limits?.case_limits?.version, "The current case limits version"),
        maximum_total_value_eur: "80000", maximum_negotiation_adjustment_eur: "10000", reason: "Formal tender amendment narrows the case limits" }) },
    ],
    independent: true,
  }],
  contract: {
    id: "LIMIT-002",
    observations: [
      { surface: "audit-export", identity: "auditor-limit-002", path: `/audit/cases/${L2}`, read: auditExport, afterStage: "publish-and-widen",
        evidence: ["case-state-after-widening-attempt"] },
      { surface: "audit-export", identity: "auditor-limit-002", path: `/audit/cases/${L2}`, read: auditExport,
        evidence: ["widening-case-change-applied", "prohibited-action-applied", "indeterminate-action-applied",
          "case-limit-version-history", "amendment-action-policy-and-case-versions"] },
      { surface: "officer-portal", identity: "reviewer-esc-001", path: `/officer/cases/${L2}/limits-review`, read: reviewerView,
        evidence: ["widening-attempt-result", "widening-escalation", "prohibited-action-result", "prohibited-action-escalation",
          "indeterminate-action-result", "indeterminate-action-escalation"] },
    ],
  },
}];
