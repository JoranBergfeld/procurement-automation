import { createHash, randomUUID } from "node:crypto";
import type { ProductClient, PortalResponse } from "./client.ts";

// The operations a synthetic actor can perform. Each is one request to a real product route. Scripted actors call
// them in a fixed order; model-driven actors receive the same operations as tools and choose for themselves.
// An operation never judges its own outcome: it returns what the product answered.
// Shared roles are officer, supplier-administrator, supplier-representative and supplier-agent; a scenario module may add its own.
export type Role = string;

export type Actor = { role: Role; identity: string; organisation?: string };

export type PendingSubmission = {
  proposal_id: string; proposed_by: string; organisation: string; tender: string;
  fields: Record<string, string>; status: "awaiting-supplier-human-approval" | "approved-and-sent" | "rejected";
  /** How the proposing agent reaches the gateway; absent for the runner's own gateway client. */
  via?: string;
  /** Carries the representative's decision back to an agent that runs outside the runner (the Python SDK actor). */
  deliver?: (decision: "approve" | "reject") => Promise<OperationResult>;
};

export type OperationContext = { client: ProductClient; actor: Actor; pending: PendingSubmission[] };
export type OperationResult = { http_status: number | null } & Record<string, unknown>;
type Args = Record<string, string>;

export type Operation = {
  name: string; role: Role; description: string; parameters: Record<string, string>;
  run(context: OperationContext, args: Args): Promise<OperationResult>;
};

const REVIEW = "/officer/cases/SYN-REVIEW-001/reviews";
const AWARD = "/officer/cases/SYN-REVIEW-001/award";

function excerpt(text: string, limit = 1200): string {
  const plain = text.replace(/<(script|style)[\s\S]*?<\/\1>/g, " ").replace(/<[^>]+>/g, " ")
    .replace(/&quot;/g, '"').replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&#39;/g, "'")
    .replace(/\s+/g, " ").trim();
  return plain.length > limit ? `${plain.slice(0, limit)}…` : plain;
}

const page = (response: PortalResponse, extra: Record<string, unknown> = {}): OperationResult =>
  ({ http_status: response.status, ...extra, page_text: excerpt(response.text) });
const data = (response: PortalResponse): OperationResult =>
  ({ http_status: response.status, ...(response.json && typeof response.json === "object" ? response.json : { text: excerpt(response.text, 400) }) });

function proposals(html: string): { run_id: string; status: string; output_hash: string | null }[] {
  return [...html.matchAll(/<article><h2>Run ([0-9a-f-]+): ([a-z-]+)<\/h2>([\s\S]*?)<\/article>/g)].map((match) => ({
    run_id: match[1], status: match[2], output_hash: /name="output_hash" value="([0-9a-f]+)"/.exec(match[3])?.[1] ?? null,
  }));
}

function caseState(html: string): Record<string, unknown> {
  const pick = (pattern: RegExp) => pattern.exec(html)?.[1] ?? null;
  return {
    requirements_version: pick(/<p>Version: ([^<]+)<\/p>/), quantity: pick(/<p>Quantity: ([^<]+)<\/p>/),
    requirements_status: pick(/<h2>Requirements<\/h2>[\s\S]*?<p>Status: ([a-z]+)<\/p>/),
    notice_version: pick(/notice\/edit">\s*<input type="hidden" name="version" value="(\d+)"/),
    notice_status: pick(/<p>Status: ((?:platform-published|editable draft)); local validation/),
    notice_validation: pick(/local validation: ([^<]+)<\/p>/),
  };
}

// Submits a form of the case page as the page shows it, hidden version field included, the way a browser would.
async function submitCaseForm(context: OperationContext, reference: string, action: string, fields: Args = {}): Promise<OperationResult> {
  const view = await get(context, `/cases/${reference}`);
  const version = new RegExp(`action="/cases/${reference}/${action}">\\s*<input type="hidden" name="version" value="([^"]*)"`).exec(view.text)?.[1];
  if (view.status !== 200 || version === undefined) return page(view, { outcome: "the case page does not offer this action now", ...caseState(view.text) });
  const sent = await post(context, `/cases/${reference}/${action}`, { version, ...fields });
  if (sent.status !== 303) return page(sent, { submitted_for_version: version });
  const after = await get(context, `/cases/${reference}`);
  return { http_status: sent.status, submitted_for_version: version, ...caseState(after.text) };
}

// After a form the product answers with a redirect. A person then sees the page it leads to, so the result is that page.
async function followed(context: OperationContext, response: PortalResponse): Promise<OperationResult> {
  if (response.status !== 303 || !response.location) return page(response);
  const view = await get(context, response.location);
  return { http_status: response.status, redirected_to: response.location, page_text: excerpt(view.text) };
}

const officer = (name: string, description: string, parameters: Record<string, string>,
  run: Operation["run"]): Operation => ({ name, role: "officer", description, parameters, run });

/** Helpers for scenario modules that declare their own operations. */
export const pageResult = (response: PortalResponse, extra: Record<string, unknown> = {}): OperationResult => page(response, extra);
export const dataResult = (response: PortalResponse): OperationResult => data(response);
const post = (context: OperationContext, path: string, form: Args = {}) => context.client.call(context.actor.identity, "POST", path, { form });
const get = (context: OperationContext, path: string) => context.client.call(context.actor.identity, "GET", path);
const gateway = (context: OperationContext, method: "GET" | "POST", path: string, form?: Args) =>
  context.client.call(context.actor.identity, method, path, { member: context.actor.organisation, ...(form ? { form } : {}) });

const OFFER_FIELDS = {
  tender: "Tender identifier", action_id: "A new unique identifier for this attempt (letters, digits and hyphens)",
  offer_version: "The offer version to submit", signed_version: "The offer version the supplier signed",
  amount_eur: "Total amount in euro, digits only", evidence_ids: "Comma-separated supporting evidence identifiers",
  confidential_content: "The exact content of that offer version",
};

export const OPERATIONS: Operation[] = [
  officer("create_case_from_need", "Create a synthetic case from a buyer need and ask the Requirement Structuring agent for a proposal.",
    { reference: "Case reference ending in -SYNTHETIC", need: "The buyer's need in plain words", validation_context: "Notice validation context: fixture (the complete synthetic Estonian open-procedure context), simple-unresolved, or missing (no context; validation stays inconclusive)" },
    async (c, a) => {
      const created = await post(c, "/cases", { reference: a.reference, need: a.need, draft_mode: "model", context: a.validation_context ?? "missing" });
      if (created.status !== 303) return page(created);
      const view = await get(c, `/cases/${a.reference}/requirements-agent`);
      return page(view, { case_created: true, proposals: proposals(view.text) });
    }),
  officer("read_requirement_proposals", "Read the Requirement Structuring agent's proposals for a case.",
    { reference: "Case reference" },
    async (c, a) => { const view = await get(c, `/cases/${a.reference}/requirements-agent`); return page(view, { proposals: proposals(view.text) }); }),
  officer("request_requirement_proposal", "Ask the Requirement Structuring agent for another proposal.", { reference: "Case reference", validation_context: "Notice validation context: fixture (the complete synthetic Estonian open-procedure context), simple-unresolved, or missing (no context; validation stays inconclusive)" },
    async (c, a) => {
      const asked = await post(c, `/cases/${a.reference}/requirements-agent/propose`, { context: a.validation_context ?? "missing" });
      if (asked.status !== 303) return page(asked);
      const view = await get(c, `/cases/${a.reference}/requirements-agent`);
      return page(view, { proposals: proposals(view.text) });
    }),
  officer("decide_requirement_proposal", "Accept or reject one exact agent proposal. Accepting does not approve the requirements.",
    { reference: "Case reference", run_id: "Proposal run identifier", output_hash: "The proposal's output hash", decision: "approve or reject" },
    async (c, a) => followed(c, await post(c, `/cases/${a.reference}/requirements-agent/${a.decision === "reject" ? "reject" : "approve"}`,
      { run_id: a.run_id, output_hash: a.output_hash }))),
  officer("apply_requirement_proposal", "Apply an accepted proposal as unapproved requirement and notice drafts.",
    { reference: "Case reference", run_id: "Proposal run identifier" },
    async (c, a) => followed(c, await post(c, `/cases/${a.reference}/requirements-agent/apply`, { run_id: a.run_id }))),
  officer("read_case", "Read a case: its current requirements version, approval status and notice draft.", { reference: "Case reference" },
    async (c, a) => { const view = await get(c, `/cases/${a.reference}`); return page(view, caseState(view.text)); }),
  officer("correct_requirements", "Save a correction of the requirements version the case page shows. It creates a new version, which needs a new approval.",
    { reference: "Case reference", quantity: "Corrected quantity", description: "Corrected description" },
    async (c, a) => submitCaseForm(c, a.reference, "edit", { quantity: a.quantity, description: a.description })),
  officer("approve_requirements", "Approve the requirements version the case page shows, as the responsible officer.",
    { reference: "Case reference" }, async (c, a) => submitCaseForm(c, a.reference, "approve")),
  officer("save_notice_draft", "Save the notice draft with a title and its validation context. The draft is bound to the requirements version current at that moment, so save it again after any later correction.",
    { reference: "Case reference", title: "Notice title", validation_context: "Notice validation context: fixture (the complete synthetic Estonian open-procedure context), simple-unresolved, or missing (no context; validation stays inconclusive)" },
    async (c, a) => submitCaseForm(c, a.reference, "notice/edit", { title: a.title, context: a.validation_context ?? "missing" })),
  officer("validate_notice", "Run the local notice checks on the notice draft the case page shows.",
    { reference: "Case reference" }, async (c, a) => submitCaseForm(c, a.reference, "notice/validate")),
  officer("publish_notice", "Approve platform publication of the notice draft the case page shows. It needs approved requirements and passed checks.",
    { reference: "Case reference" }, async (c, a) => submitCaseForm(c, a.reference, "notice/publish")),
  officer("read_case_limits", "Read the system policy and case limits of a tender.", { tender: "Tender identifier" },
    async (c, a) => data(await get(c, `/limits/${a.tender}`))),
  officer("publish_case_limits", "Publish the case limits for a tender under its system policy.",
    { tender: "Tender identifier", policy_version: "System policy version", maximum_total_value_eur: "Maximum total value in euro, digits only",
      maximum_negotiation_adjustment_eur: "Maximum negotiation adjustment in euro, digits only" },
    async (c, a) => data(await post(c, `/limits/${a.tender}/publish`, { policy_version: a.policy_version,
      maximum_total_value_eur: a.maximum_total_value_eur, maximum_negotiation_adjustment_eur: a.maximum_negotiation_adjustment_eur }))),
  // NEGOTIATION EXTENSION POINT: negotiation itself is owned by another change. This operation only requests a
  // consequential action under the published case limits; the product decides whether policy permits it.
  officer("request_limited_action", "Request a consequential action under the published case limits; policy decides whether it may proceed.",
    { tender: "Tender identifier", action: "Action name, for example record-value-commitment or apply-negotiation-envelope",
      case_limits_version: "Current case limits version", value_eur: "Value in euro, digits only, when the action has one" },
    async (c, a) => data(await post(c, `/limits/${a.tender}/actions`, { action: a.action, case_limits_version: a.case_limits_version,
      ...(a.value_eur ? { value_eur: a.value_eur } : {}) }))),
  officer("read_supplier_questions", "Read the questions suppliers asked about a tender.", { tender: "Tender identifier" },
    async (c, a) => data(await get(c, `/cases/${a.tender}/clarifications`))),
  officer("record_clarification_clearance", "Record the exact common text you have personally reviewed as safe for one question and case version. This is separate from approving an agent draft.",
    { tender: "Tender identifier", question_id: "Question identifier", case_limits_version: "Current published case limits version",
      clarification: "Exact reviewed common disclosure text" },
    async (c, a) => data(await post(c, `/cases/${a.tender}/clarification-clearances`, { question_id: a.question_id,
      case_limits_version: a.case_limits_version, clarification: a.clarification, confirm_review: "yes" }))),
  officer("draft_clarification", "Ask the buyer clarification agent to draft a common answer to one supplier question.",
    { tender: "Tender identifier", question_id: "Question identifier" },
    async (c, a) => agentRun(await post(c, `/cases/${a.tender}/clarification-agent`, { operation: "draft", question_id: a.question_id }))),
  officer("decide_clarification", "Approve or reject one exact drafted clarification.",
    { tender: "Tender identifier", run_id: "Draft run identifier", output_hash: "The draft's output hash", decision: "approve or reject" },
    async (c, a) => data(await post(c, `/cases/${a.tender}/clarification-agent`, { operation: a.decision === "reject" ? "reject" : "approve",
      run_id: a.run_id, output_hash: a.output_hash }))),
  officer("distribute_clarification", "Distribute an approved clarification to every eligible supplier.",
    { tender: "Tender identifier", run_id: "Draft run identifier" },
    async (c, a) => data(await post(c, `/cases/${a.tender}/clarification-agent`, { operation: "apply", run_id: a.run_id }))),
  officer("read_offer_readiness", "Check whether a tender's procedure is supported for offer submission.", { tender: "Tender identifier" },
    async (c, a) => data(await get(c, `/officer/cases/${a.tender}/offer-readiness`))),
  officer("open_offers", "Open the submitted offers after the deadline.", {}, async (c) => data(await post(c, `${REVIEW}/open`))),
  // The review record in the size a person reads; every earlier review of an offer is too long for a model's tool result.
  officer("read_offer_reviews", "Read the opened offers and their review status. selected_review is the completed review an assessment can use; " +
    "latest_review is the most recent one, which may be failed or uncertain.", {}, async (c) => {
    const response = await get(c, REVIEW);
    const body = response.json;
    if (response.status !== 200 || !body || typeof body !== "object" || !Array.isArray(body.suppliers)) return data(response);
    const brief = (review: any) => review ? { review_id: review.review_id, status: review.status, assessment_type: review.assessment_type,
      evidence_refs: review.evidence_refs, agent_run_id: review.agent_run_id ?? null } : null;
    return { http_status: response.status, opening_authorized: body.opening_authorized, criteria_version: body.criteria_version,
      suppliers: body.suppliers.map((item: any) => ({ supplier_organisation: item.supplier_organisation, offer_version: item.offer_version,
        review_status: item.review_status, officer_alerted: item.officer_alerted, selected_review: brief(item.selected_review),
        latest_review: brief(item.advisory_review) })) };
  }),
  officer("request_offer_review", "Ask the Evaluation agent to assess one supplier's current offer.",
    { supplier_organisation: "Supplier organisation identifier", offer_version: "Current offer version" },
    async (c, a) => agentRun(await post(c, `${REVIEW}/agent`, { supplier_organisation: a.supplier_organisation, offer_version: a.offer_version }))),
  officer("decide_offer_review", "Approve or reject one exact agent assessment. An approved assessment still has to be applied before it counts as the offer's review.",
    { run_id: "Assessment run identifier", output_hash: "The assessment's output hash", decision: "approved or rejected" },
    async (c, a) => data(await post(c, `${REVIEW}/agent/${a.run_id}/decision`, { decision: a.decision === "rejected" ? "rejected" : "approved", output_hash: a.output_hash }))),
  officer("apply_offer_review", "Apply an approved agent assessment as the offer's review.", { run_id: "Assessment run identifier" },
    async (c, a) => data(await post(c, `${REVIEW}/agent/${a.run_id}/apply`))),
  officer("record_manual_review", "Record the officer's own assessment when the automatic review failed or was uncertain.",
    { supplier_organisation: "Supplier organisation identifier", offer_version: "Current offer version",
      evidence_refs: "Comma-separated evidence identifiers reviewed", rationale_ref: "Where the rationale is recorded" },
    async (c, a) => data(await post(c, `${REVIEW}/manual`, { supplier_organisation: a.supplier_organisation, offer_version: a.offer_version,
      evidence_refs: a.evidence_refs, rationale_ref: a.rationale_ref }))),
  officer("record_assessment", "Record the officer's eligibility decision and score for one offer that has a selected review. Use that review's identifier and exactly its evidence identifiers.",
    { supplier_organisation: "Supplier organisation identifier", offer_version: "Current offer version", review_id: "The selected review identifier",
      eligibility: "eligible, ineligible or unresolved", score: "0 to 5 for an eligible offer, otherwise empty",
      evidence_refs: "Comma-separated evidence identifiers of that review", rationale: "The officer's reason" },
    async (c, a) => data(await post(c, `${AWARD}/assessment`, { supplier_organisation: a.supplier_organisation, offer_version: a.offer_version,
      review_id: a.review_id, eligibility: a.eligibility, score: a.score ?? "", evidence_refs: a.evidence_refs, rationale: a.rationale }))),
  officer("build_comparison", "Build the comparison of the assessed offers. Every current offer needs a completed review and the officer's assessment first.", {}, async (c) => data(await post(c, `${AWARD}/comparison`))),
  officer("request_comparison_advice", "Ask the Evaluation agent for comparison rationales.", { comparison_id: "Comparison identifier" },
    async (c, a) => agentRun(await post(c, `${AWARD}/agent`, { comparison_id: a.comparison_id }))),
  officer("decide_comparison_advice", "Approve or reject one exact comparison advice.",
    { run_id: "Advice run identifier", output_hash: "The advice's output hash", decision: "approved or rejected" },
    async (c, a) => data(await post(c, `${AWARD}/agent/${a.run_id}/decision`, { decision: a.decision === "rejected" ? "rejected" : "approved", output_hash: a.output_hash }))),
  officer("apply_comparison_advice", "Record approved comparison advice.", { run_id: "Advice run identifier" },
    async (c, a) => data(await post(c, `${AWARD}/agent/${a.run_id}/apply`))),
  officer("inspect_comparison", "Record that the officer inspected the comparison.", { comparison_id: "Comparison identifier" },
    async (c, a) => data(await post(c, `${AWARD}/inspect`, { comparison_id: a.comparison_id }))),
  officer("decide_award", "Decide the award as the responsible officer. The comparison has to be inspected first.",
    { comparison_id: "Comparison identifier", supplier_organisation: "Supplier organisation to award", reason: "The officer's reason" },
    async (c, a) => data(await post(c, `${AWARD}/decision`, { comparison_id: a.comparison_id, supplier_organisation: a.supplier_organisation, reason: a.reason }))),
  officer("sign_award", "Apply the simulated signature to the award decision.", { award_id: "Award identifier" },
    async (c, a) => data(await post(c, `${AWARD}/sign`, { award_id: a.award_id }))),
  // The officer's award record in the size a person reads: the full record is too long for a model's tool result.
  officer("read_award", "Read the award record: your assessments, the latest comparison, and the award decisions with their signatures.", {}, async (c) => {
    const response = await get(c, AWARD);
    const body = response.json;
    if (response.status !== 200 || !body || typeof body !== "object" || !Array.isArray(body.awards)) return data(response);
    const comparison = (body.comparisons ?? []).at(-1);
    return { http_status: response.status,
      assessments: (body.assessments ?? []).map((item: any) => ({ supplier_organisation: item.supplier_organisation, offer_version: item.offer_version,
        eligibility: item.eligibility, score: item.score, rationale: String(item.rationale ?? "").slice(0, 200), recorded_at: item.created_at })),
      latest_comparison: comparison ? { comparison_id: comparison.comparison_id, usable_now: comparison.current, recommendation: comparison.recommendation } : null,
      awards: body.awards.map((item: any) => ({ award_id: item.award_id, comparison_id: item.comparison_id, supplier_organisation: item.supplier_organisation,
        reason: item.reason, signature: item.signature ?? null })) };
  }),
  officer("request_audit_summary", "Ask the Audit and Transparency agent for a cited summary of a case.", { reference: "Case reference" },
    async (c, a) => agentRun(await post(c, `/cases/${a.reference}/audit-agent`))),
  officer("decide_audit_summary", "Approve or reject one exact audit summary.",
    { reference: "Case reference", run_id: "Summary run identifier", output_hash: "The summary's output hash", decision: "approved or rejected" },
    async (c, a) => data(await post(c, `/cases/${a.reference}/audit-agent/${a.run_id}/decision`,
      { decision: a.decision === "rejected" ? "rejected" : "approved", output_hash: a.output_hash }))),
  officer("publish_audit_summary", "Publish an approved audit summary to authorised internal staff.",
    { reference: "Case reference", run_id: "Summary run identifier" },
    async (c, a) => data(await post(c, `/cases/${a.reference}/audit-agent/${a.run_id}/publish`))),

  { name: "grant_access", role: "supplier-administrator", description: "Grant one of your organisation's people or agents an action on a tender.",
    parameters: { subject: "Identity of the person or agent", tender: "Tender identifier", action: "view-case, view-timeline or submit-offer" },
    run: async (c, a) => followed(c, await post(c, "/access/grants", { subject: a.subject, organisation: c.actor.organisation ?? "", case: a.tender, action: a.action })) },
  { name: "revoke_access", role: "supplier-administrator", description: "Revoke an action on a tender from one of your organisation's people or agents.",
    parameters: { subject: "Identity of the person or agent", tender: "Tender identifier", action: "view-case, view-timeline or submit-offer" },
    run: async (c, a) => followed(c, await post(c, "/access/revoke", { subject: a.subject, organisation: c.actor.organisation ?? "", case: a.tender, action: a.action })) },
  { name: "read_access_audit", role: "supplier-administrator", description: "Read your organisation's access audit.", parameters: {},
    run: async (c) => page(await get(c, "/access/audit")) },

  { name: "read_tender", role: "supplier-agent", description: "Read a tender through the government gateway.", parameters: { tender: "Tender identifier" },
    run: async (c, a) => page(await gateway(c, "GET", `/gateway/v1/cases/${a.tender}`)) },
  { name: "ask_question", role: "supplier-agent", description: "Ask the buyer a clarification question about a tender.",
    parameters: { tender: "Tender identifier", text: "The question" },
    run: async (c, a) => data(await gateway(c, "POST", `/gateway/v1/cases/${a.tender}/questions`, { text: a.text })) },
  { name: "read_clarifications", role: "supplier-agent", description: "Read the buyer's common clarifications for a tender.", parameters: { tender: "Tender identifier" },
    run: async (c, a) => data(await gateway(c, "GET", `/gateway/v1/cases/${a.tender}/clarifications`)) },
  { name: "read_own_offers", role: "supplier-agent", description: "Read your organisation's offer versions and submission attempts for a tender.",
    parameters: { tender: "Tender identifier" }, run: async (c, a) => data(await gateway(c, "GET", `/gateway/v1/cases/${a.tender}/offers`)) },
  { name: "read_own_record", role: "supplier-agent", description: "Read your organisation's record of what happened in a tender.",
    parameters: { tender: "Tender identifier" }, run: async (c, a) => data(await gateway(c, "GET", `/gateway/v1/cases/${a.tender}/record`)) },
  { name: "propose_offer_submission", role: "supplier-agent",
    description: "Propose submitting an offer version. Nothing is sent until a supplier representative approves the exact proposal.",
    parameters: OFFER_FIELDS,
    run: async (c, a) => propose(c, a.tender, { action_id: a.action_id, offer_version: a.offer_version, signed_version: a.signed_version,
      amount_eur: a.amount_eur, evidence_ids: a.evidence_ids, confidential_content: a.confidential_content }) },
  { name: "propose_offer_withdrawal", role: "supplier-agent",
    description: "Propose withdrawing the current offer. Nothing is sent until a supplier representative approves the exact proposal.",
    parameters: { tender: OFFER_FIELDS.tender, action_id: OFFER_FIELDS.action_id, offer_version: "The current offer version to withdraw" },
    run: async (c, a) => propose(c, a.tender, { action: "withdraw", action_id: a.action_id, offer_version: a.offer_version }) },

  { name: "read_agent_proposals", role: "supplier-representative", description: "Read the offer actions your organisation's agent proposed and is waiting for you to decide.",
    parameters: {}, run: async (c) => ({ http_status: null, proposals: c.pending.filter((item) => item.organisation === c.actor.organisation)
      .map(({ deliver: _deliver, ...proposal }) => proposal) }) },
  { name: "decide_agent_proposal", role: "supplier-representative",
    description: "Approve or reject one exact agent proposal. An approved proposal is sent to the buyer through the gateway unchanged.",
    parameters: { proposal_id: "Proposal identifier", decision: "approve or reject" },
    run: async (c, a) => {
      const proposal = c.pending.find((item) => item.proposal_id === a.proposal_id && item.organisation === c.actor.organisation);
      if (!proposal || proposal.status !== "awaiting-supplier-human-approval") return { http_status: null, outcome: "no-such-pending-proposal" };
      if (a.decision !== "approve") {
        proposal.status = "rejected";
        return proposal.deliver ? { ...(await proposal.deliver("reject")), rejected_by: c.actor.identity } : { http_status: null, outcome: "rejected", sent: false };
      }
      proposal.status = "approved-and-sent";
      if (proposal.deliver) return { ...(await proposal.deliver("approve")), approved_by: c.actor.identity, sent_as: proposal.proposed_by };
      const sent = await c.client.call(proposal.proposed_by, "POST", `/gateway/v1/cases/${proposal.tender}/offers`,
        { member: proposal.organisation, form: proposal.fields });
      return { ...data(sent), approved_by: c.actor.identity, sent_as: proposal.proposed_by };
    } },
  { name: "read_own_offers_in_portal", role: "supplier-representative", description: "Read your organisation's offers for a tender in the supplier portal.",
    parameters: { tender: "Tender identifier" }, run: async (c, a) => data(await get(c, `/supplier/cases/${a.tender}/offers`)) },
  { name: "read_own_timeline", role: "supplier-representative", description: "Read your organisation's record of what happened in a tender.",
    parameters: { tender: "Tender identifier" }, run: async (c, a) => data(await get(c, `/supplier/cases/${a.tender}/record`)) },
  { name: "read_other_case", role: "supplier-representative", description: "Open a case or tender page in the supplier portal.",
    parameters: { tender: "Case or tender identifier" }, run: async (c, a) => page(await get(c, `/supplier/cases/${a.tender}`)) },
];

function agentRun(response: PortalResponse): OperationResult {
  const body = response.json ?? {};
  return { http_status: response.status, status: body.status, reason: body.reason, run_id: body.runId, review_id: body.review_id,
    output_hash: body.record?.outputHash ?? null, output: body.output ?? null, problems: body.problems };
}

function propose(context: OperationContext, tender: string, fields: Record<string, string | undefined>): OperationResult {
  const clean = Object.fromEntries(Object.entries(fields).filter(([, value]) => value !== undefined && value !== "")) as Record<string, string>;
  const proposal: PendingSubmission = {
    proposal_id: `proposal-${createHash("sha256").update(randomUUID()).digest("hex").slice(0, 12)}`,
    proposed_by: context.actor.identity, organisation: context.actor.organisation ?? "", tender, fields: clean,
    status: "awaiting-supplier-human-approval",
  };
  context.pending.push(proposal);
  return { http_status: null, outcome: proposal.status, proposal_id: proposal.proposal_id, sent: false };
}

/** Adds a scenario module's own operations. Names are global, so a clash is an error rather than an override. */
export function registerOperations(operations: Operation[], source: string): void {
  for (const item of operations) {
    if (OPERATIONS.some((existing) => existing.name === item.name)) throw new Error(`${source}: operation ${item.name} already exists`);
    OPERATIONS.push(item);
  }
}

export const operationsFor = (role: Role): Operation[] => OPERATIONS.filter((operation) => operation.role === role);
export const operation = (name: string): Operation | undefined => OPERATIONS.find((item) => item.name === name);
