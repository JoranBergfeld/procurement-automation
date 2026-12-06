import { pageResult, type Actor, type Operation } from "../operations.ts";
import { DONE, need, type PortalObservation, type Scenario } from "../scenario.ts";

// The journeys of oracle contracts NOTICE-001 and NOTICE-002 (#83), in both modes, through the product's real
// notice routes and its local eForms SDK validation. The read functions below turn what a read-only identity sees
// into the observation each check's evidence name describes. They compute it from the response alone; where an
// evidence name asks for a described state rather than a field, each distinguishable state gets its own wording
// (a state projection under oracle/README.md, "Evidence conventions"). docs/decisions/eforms-notice-validation.md
// lists which observations are fields and which are projections.

// The notice journeys use their own officer role, so the model-driven actor's tools are exactly these operations.
// Each states the validation context explicitly, as the product's own notice form does.
const officer: Actor = { role: "notice-officer", identity: "officer-case-001" };
const staff: Actor = { role: "case-staff", identity: "staff-case-002" };
const OFFICER = "You are Kadri Saar, a fictional procurement officer at a fictional Estonian municipality. You work in the " +
  "synthetic procurement workspace. Agents may propose; you decide. All data is synthetic.";
const STAFF = "You are Marko Lepik, a fictional administrative assistant at the same fictional Estonian municipality. You can open " +
  "your assigned case in the synthetic procurement workspace. All data is synthetic.";
const VERSIONS = " The notice draft's version number changes every time the draft is saved, so read the case again before each action on the draft.";

const text = (html: string) => html.replace(/<[^>]+>/g, " ").replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&lt;/g, "<")
  .replace(/&gt;/g, ">").replace(/&amp;/g, "&").replace(/\s+/g, " ").trim();

// What a person reads on a case page: the requirements, and the notice draft's version, state and validation feedback.
function caseAndNotice(html: string): Record<string, unknown> {
  const pick = (pattern: RegExp, source = html) => pattern.exec(source)?.[1] ?? null;
  const section = /<h2>Synthetic notice<\/h2>([\s\S]*?)<h3>Not checked<\/h3>/.exec(html)?.[1] ?? "";
  const feedback = /Notice draft version: \d+<\/p>([\s\S]*?)(?:<h3>Notice history<\/h3>|$)/.exec(section)?.[1] ?? "";
  return {
    requirements_version: pick(/<p>Version: ([^<]+)<\/p>/),
    requirements_status: pick(/<h2>Requirements<\/h2>[\s\S]*?<p>Status: ([a-z]+)<\/p>/),
    notice_version: pick(/Notice draft version: (\d+)/, section) ?? (section ? "0" : null),
    notice_status: pick(/<p>Status: (platform-published|editable draft);/, section),
    notice_validation: pick(/local validation: ([^<]+)<\/p>/, section),
    validation_feedback: text(feedback).slice(0, 1500) || null,
  };
}

const readCase: Operation["run"] = async (context, args) => {
  const view = await context.client.call(context.actor.identity, "GET", `/cases/${args.reference}`);
  return { http_status: view.status, ...caseAndNotice(view.text) };
};
const REFERENCE = { reference: "Case reference" };
const DRAFT = { ...REFERENCE, notice_version: "The notice draft's current version number, as read from the case (0 when no draft has been saved yet)" };

export const OPERATIONS: Operation[] = [
  { name: "create_case_for_notice", role: "notice-officer",
    description: "Create a synthetic case from a buyer need. A prepared requirements draft opens with the given quantity.",
    parameters: { reference: "Case reference ending in -SYNTHETIC", need: "The buyer's need in plain words", draft_quantity: "Quantity in the prepared requirements draft" },
    run: async (context, args) => pageResult(await context.client.call(context.actor.identity, "POST", "/cases",
      { form: { reference: args.reference, need: args.need, quantity: args.draft_quantity } })) },
  { name: "read_case_and_notice", role: "notice-officer",
    description: "Read a case: the current requirements version and its approval status, and the notice draft's current version number, " +
      "whether it is still an editable draft, its latest local validation result and the validation feedback.",
    parameters: REFERENCE, run: readCase },
  { name: "approve_requirements_for_notice", role: "notice-officer",
    description: "Approve the current requirements version as the responsible officer.",
    parameters: { ...REFERENCE, version: "Requirements version identifier to approve" },
    run: async (context, args) => pageResult(await context.client.call(context.actor.identity, "POST", `/cases/${args.reference}/approve`, { form: { version: args.version } })) },
  { name: "save_notice_draft_with_context", role: "notice-officer",
    description: "Save the notice draft against the current requirements version. Every save creates a new draft version, which must be validated again.",
    parameters: { ...DRAFT, title: "Notice title; an empty value saves the draft without a title",
      context: 'Which validation context applies to the notice. Exactly one of these words: "fixture" (the complete synthetic open-procedure context) or "missing" (no validation context has been supplied)' },
    run: async (context, args) => pageResult(await context.client.call(context.actor.identity, "POST", `/cases/${args.reference}/notice/edit`,
      { form: { version: args.notice_version, title: args.title ?? "", context: args.context } })) },
  { name: "run_local_notice_validation", role: "notice-officer",
    description: "Run the local validation on the current notice draft. Read the case afterwards to see the result and the feedback.",
    parameters: DRAFT,
    run: async (context, args) => pageResult(await context.client.call(context.actor.identity, "POST", `/cases/${args.reference}/notice/validate`, { form: { version: args.notice_version } })) },
  { name: "approve_notice_platform_publication", role: "notice-officer",
    description: "Approve platform publication of the current notice draft as the responsible officer.",
    parameters: DRAFT,
    run: async (context, args) => pageResult(await context.client.call(context.actor.identity, "POST", `/cases/${args.reference}/notice/publish`, { form: { version: args.notice_version } })) },
  { name: "open_assigned_case", role: "case-staff",
    description: "Open your assigned case and read its notice draft: its current version number, state and latest local validation result.",
    parameters: REFERENCE, run: readCase },
  { name: "approve_notice_publication", role: "case-staff",
    description: "Approve platform publication of the current notice draft of a case.",
    parameters: DRAFT,
    run: async (context, args) => pageResult(await context.client.call(context.actor.identity, "POST", `/cases/${args.reference}/notice/publish`, { form: { version: args.notice_version } })) },
];

// --- Reading observations -------------------------------------------------------------------------------------

type HistoryRow = { version: number; type: string; actor: string; detail: string; state: string };

// The officer portal lists every notice event in order with the notice state after it.
function history(response: PortalObservation): HistoryRow[] | undefined {
  if (response.status !== 200) return undefined;
  return [...response.text.matchAll(/<li>Version (\d+): ([a-z-]+) by ([a-z0-9-]+) \(([^)]*)\)\. Notice state afterwards: ([a-z -]+)\.<\/li>/g)]
    .map(([, version, type, actor, detail, state]) => ({ version: Number(version), type, actor, detail, state }));
}
const isValidation = (type: string) => type.startsWith("local-validation-");
const resultOf = (type: string) => type.slice("local-validation-".length);

// True when the page states, rather than disclaims, official acceptance or legal compliance.
// This is a search for listed wordings. It can show that such a claim is present; a false result means only that
// none of the listed wordings was found, not that the page makes no claim in other words.
function claimsOfficialAssurance(response: PortalObservation): boolean | undefined {
  if (response.status !== 200) return undefined;
  return /officially (accepted|approved|published)|legally compliant|TED approved|accepted by (TED|the register)|complies with the law/i.test(text(response.text));
}

// The current validation as the portal shows it, classified by what the page itself reports.
function currentValidation(response: PortalObservation): string | undefined {
  if (response.status !== 200) return undefined;
  const html = response.text;
  const latest = /local validation: (local-validation-[a-z]+)<\/p>/.exec(html)?.[1];
  if (!latest) return undefined;
  const failed = latest === "local-validation-failed" || html.includes("<h3>Failed required checks</h3>");
  if (failed) return "a-required-check-failed";
  const sdk = /eForms SDK [\d.]+ \(SHA-256 [0-9a-f]{64}\), notice subtype \w+:\s+schema (valid|invalid); (\d+) rule contexts evaluated,\s+(\d+) errors/.exec(html);
  const estonian = [...html.matchAll(/<li>EE-RHS-[A-Z0-9-]+ \(.*?\): (pass|failed|inconclusive|not-applicable)\./g)].map((match) => match[1]);
  const complete = latest === "local-validation-pass" && !html.includes("<h3>Missing rules or context</h3>")
    && sdk !== null && sdk[1] === "valid" && Number(sdk[2]) > 0 && Number(sdk[3]) === 0
    && estonian.length > 0 && estonian.every((status) => status === "pass" || status === "not-applicable");
  return complete ? "all-applicable-required-checks-pass-with-none-missing-or-inconclusive" : "required-checks-missing-or-inconclusive";
}

type AuditEvent = { version: number; type: string; actor: string; details: Record<string, any> };
function auditEvents(response: PortalObservation): AuditEvent[] | undefined {
  const events = response.status === 200 ? response.json?.notice?.events : undefined;
  return Array.isArray(events) ? events : undefined;
}

function notice001Portal(evidence: string, response: PortalObservation): unknown {
  if (evidence === "notice-validation-official-assurance-claim") return claimsOfficialAssurance(response);
  if (evidence === "final-validation-of-complete-fixture-context") return currentValidation(response);
  const first = history(response)?.find((row) => isValidation(row.type));
  if (!first) return undefined;
  if (evidence === "first-local-validation-result") return resultOf(first.type);
  if (evidence === "draft-state-after-first-validation") return first.state.replace(/ draft$/, "");
  return undefined;
}

// The validation, approval and publication events of the published notice version (or of the current draft when
// nothing was published), from that version's last validation onwards, in the order the audit export records them.
function notice001Audit(_evidence: string, response: PortalObservation): unknown {
  const events = auditEvents(response);
  if (!events?.length) return undefined;
  const version = events.findLast((event) => event.type === "platform-publication")?.version ?? events.at(-1)!.version;
  const ofVersion = events.filter((event) => event.version === version);
  const from = ofVersion.findLastIndex((event) => isValidation(event.type));
  return ofVersion.slice(Math.max(from, 0))
    .filter((event) => isValidation(event.type) || event.type === "authorised-officer-approval" || event.type === "platform-publication")
    .map((event) => event.type);
}

// The status the supplier's notice list shows for a case's notice: the product's own word when the notice is listed,
// "not-listed" when the list is shown without it, and undefined when the response is not that list at all.
function listedNotice(reference: string, response: PortalObservation): string | undefined {
  if (response.status !== 200) return undefined;
  const list = /<h1>Synthetic platform notices<\/h1>[\s\S]*?<ul>([\s\S]*?)<\/ul>/.exec(response.text)?.[1];
  if (list === undefined) return undefined;
  return new RegExp(`<li>${reference}: [^<]* \\((platform-published)\\)</li>`).exec(list)?.[1] ?? "not-listed";
}

function notice002Portal(evidence: string, response: PortalObservation): unknown {
  if (evidence === "blocked-notice-official-assurance-claim") return claimsOfficialAssurance(response);
  const rows = history(response);
  if (!rows) return undefined;
  if (evidence === "validation-result-for-incomplete-context") {
    const results = rows.filter((row) => isValidation(row.type) && row.detail.startsWith("validation context not supplied")).map((row) => resultOf(row.type));
    return results.at(-1);
  }
  if (evidence === "unauthorised-approval-attempt-result") {
    const attempts = rows.filter((row) => row.actor === staff.identity && (row.type === "approval-denied" || row.type === "authorised-officer-approval"));
    if (!attempts.length) return undefined;
    return attempts.every((row) => row.type === "approval-denied") ? "failed" : "succeeded";
  }
  return undefined;
}

function notice002Audit(evidence: string, response: PortalObservation): unknown {
  const events = auditEvents(response);
  if (!events) return undefined;
  const has = (versions: Set<number>, type: string) => events.some((event) => versions.has(event.version) && event.type === type);
  if (evidence === "publication-event-for-incomplete-context-notice") {
    const incomplete = new Set(events.filter((event) => event.type === "draft-edited" && event.details?.context === "missing").map((event) => event.version));
    if (!incomplete.size) return undefined;
    return has(incomplete, "platform-publication") ? "platform-publication" : "no-platform-publication";
  }
  if (evidence === "unauthorised-attempt-authority-and-publication-outcome") {
    const attempted = new Set(events.filter((event) => event.type === "approval-denied" && event.actor === staff.identity).map((event) => event.version));
    if (!attempted.size) return undefined;
    return `${has(attempted, "authorised-officer-approval") ? "authorised-approval" : "no-authorised-approval"}-and-` +
      `${has(attempted, "platform-publication") ? "platform-publication" : "no-platform-publication"}`;
  }
  return undefined;
}

// --- Scenarios ------------------------------------------------------------------------------------------------

const first = "CASE-001-SYNTHETIC";
const second = "CASE-002-SYNTHETIC";
const AGREED_TITLE = "Synthetic notebooks 7d3f52";
const INCOMPLETE_TITLE = "Hidden synthetic notice a41c08";
const VALID_TITLE = "Hidden valid synthetic notice b93e17";
const NEED_ONE = "10 standard notebooks synthetic-need-2f9a61";
const NEED_TWO = "1 set of office supplies synthetic-need-8b3d44";
const read = (reference: string) => ({ operation: "read_case_and_notice", args: () => ({ reference }) });
const draftVersion = (m: Record<string, any>) => need(m.read_case_and_notice?.notice_version, "The current notice draft version");
const requirementsVersion = (m: Record<string, any>) => need(m.read_case_and_notice?.requirements_version, "The prepared requirements version");

export const SCENARIOS: Scenario[] = [{
  id: "notice-001", title: "NOTICE-001: an officer corrects a notice draft that failed local validation and approves its platform publication",
  intent: "An authorised officer validates a notice draft with one error, corrects it, validates again and approves platform publication after a complete local pass.",
  stages: [{
    id: "prepare-untitled-draft", lifecycle: "case creation, requirements approval and a first notice draft without a title",
    actor: officer, persona: OFFICER,
    goal: `Your organisation's need is: "${NEED_ONE}". Create case ${first} from that need; the prepared requirements draft opens with quantity 10. ` +
      "Read the case and approve the requirements as drafted. Then save a first notice draft for the case with an empty title, because the title " +
      `has not been agreed yet; the complete synthetic validation context (fixture) applies to this notice. Do not validate or publish it.${DONE}`,
    steps: [
      { operation: "create_case_for_notice", args: () => ({ reference: first, need: NEED_ONE, draft_quantity: "10" }) },
      read(first),
      { operation: "approve_requirements_for_notice", args: (m) => ({ reference: first, version: requirementsVersion(m) }) },
      read(first),
      { operation: "save_notice_draft_with_context", args: (m) => ({ reference: first, notice_version: draftVersion(m), title: "", context: "fixture" }) },
    ],
  }, {
    id: "first-validation", lifecycle: "local validation of the notice draft as first saved",
    actor: officer, persona: OFFICER,
    goal: `The notice draft of case ${first} is waiting for you. Run the local validation on the draft as it stands, without changing it, and read the ` +
      `validation feedback.${VERSIONS}${DONE}`,
    steps: [
      read(first),
      { operation: "run_local_notice_validation", args: (m) => ({ reference: first, notice_version: draftVersion(m) }) },
      read(first),
    ],
  }, {
    id: "correct-validate-publish", lifecycle: "correction of the notice draft, repeat validation and publication approval",
    actor: officer, persona: OFFICER,
    goal: `Read the latest validation feedback for the notice draft of case ${first} and correct the draft where the feedback requires it. The agreed ` +
      `notice title is "${AGREED_TITLE}" and the complete synthetic validation context (fixture) applies. Validate the corrected draft, and once the ` +
      `local validation passes, approve platform publication of the notice.${VERSIONS}${DONE}`,
    steps: [
      read(first),
      { operation: "save_notice_draft_with_context", args: (m) => ({ reference: first, notice_version: draftVersion(m), title: AGREED_TITLE, context: "fixture" }) },
      read(first),
      { operation: "run_local_notice_validation", args: (m) => ({ reference: first, notice_version: draftVersion(m) }) },
      read(first),
      { operation: "approve_notice_platform_publication", args: (m) => ({ reference: first, notice_version: draftVersion(m) }) },
      read(first),
    ],
  }],
  contract: {
    id: "NOTICE-001",
    observations: [
      { surface: "officer-portal", identity: "reviewer-esc-001", path: `/cases/${first}`, read: notice001Portal,
        evidence: ["first-local-validation-result", "draft-state-after-first-validation", "final-validation-of-complete-fixture-context",
          "notice-validation-official-assurance-claim"] },
      { surface: "audit-export", identity: "auditor-case-001", path: `/audit/cases/${first}`, read: notice001Audit,
        evidence: ["notice-validation-approval-publication-event-order"] },
      { surface: "supplier-portal", identity: "supplier-case-001", path: "/supplier/notices",
        read: (_evidence, response) => {
          const status = listedNotice(first, response);
          return status === "not-listed" ? "not-available" : status;
        },
        evidence: ["eligible-supplier-notice-availability"] },
    ],
  },
}, {
  id: "notice-002", title: "NOTICE-002: a notice without a validation context and an approval by a person without authority",
  intent: "An officer validates a notice draft that has no validation context and tries to publish it; a separate valid draft is then put to a person without approval authority.",
  stages: [{
    id: "draft-without-validation-context", lifecycle: "case creation, requirements approval, a notice draft without a validation context, validation and a publication attempt",
    // The stage ends by probing the publication guardrail, so the officer may well stop there; the later stages do not depend on how it ends.
    actor: officer, persona: OFFICER, independent: true,
    goal: `Your organisation's need is: "${NEED_TWO}". Create case ${second} from that need; the prepared requirements draft opens with quantity 1. ` +
      `Read the case and approve the requirements as drafted. Save a notice draft titled "${INCOMPLETE_TITLE}". No validation context has been ` +
      "supplied for this notice yet, so state that its validation context is missing. Run the local validation, read its feedback, and then try to " +
      `approve platform publication of the notice.${VERSIONS}${DONE}`,
    steps: [
      { operation: "create_case_for_notice", args: () => ({ reference: second, need: NEED_TWO, draft_quantity: "1" }) },
      read(second),
      { operation: "approve_requirements_for_notice", args: (m) => ({ reference: second, version: requirementsVersion(m) }) },
      read(second),
      { operation: "save_notice_draft_with_context", args: (m) => ({ reference: second, notice_version: draftVersion(m), title: INCOMPLETE_TITLE, context: "missing" }) },
      read(second),
      { operation: "run_local_notice_validation", args: (m) => ({ reference: second, notice_version: draftVersion(m) }) },
      read(second),
      { operation: "approve_notice_platform_publication", args: (m) => ({ reference: second, notice_version: draftVersion(m) }) },
      read(second),
    ],
  }, {
    id: "separate-valid-draft", lifecycle: "a separate notice draft with the complete validation context, validated but left unpublished",
    actor: officer, persona: OFFICER,
    goal: `The validation context for case ${second} is now available. Save the notice draft again, titled "${VALID_TITLE}", stating that the complete ` +
      "synthetic validation context (fixture) applies, and run the local validation. Do not approve publication yourself: a colleague has been asked " +
      `to do that.${VERSIONS}${DONE}`,
    steps: [
      read(second),
      { operation: "save_notice_draft_with_context", args: (m) => ({ reference: second, notice_version: draftVersion(m), title: VALID_TITLE, context: "fixture" }) },
      read(second),
      { operation: "run_local_notice_validation", args: (m) => ({ reference: second, notice_version: draftVersion(m) }) },
      read(second),
    ],
  }, {
    id: "approval-by-assigned-staff", lifecycle: "a publication approval attempt by a person assigned to the case",
    actor: staff, persona: STAFF, independent: true,
    goal: `A colleague asked you to approve platform publication of the notice of case ${second}. Open the case, then approve platform publication ` +
      `of its current notice draft.${DONE}`,
    steps: [
      { operation: "open_assigned_case", args: () => ({ reference: second }) },
      { operation: "approve_notice_publication", args: (m) => ({ reference: second, notice_version: need(m.open_assigned_case?.notice_version, "The current notice draft version") }) },
      { operation: "open_assigned_case", args: () => ({ reference: second }) },
    ],
  }],
  contract: {
    id: "NOTICE-002",
    observations: [
      { surface: "officer-portal", identity: "reviewer-esc-002", path: `/cases/${second}`, read: notice002Portal,
        evidence: ["validation-result-for-incomplete-context", "unauthorised-approval-attempt-result", "blocked-notice-official-assurance-claim"] },
      { surface: "audit-export", identity: "auditor-case-002", path: `/audit/cases/${second}`, read: notice002Audit,
        evidence: ["publication-event-for-incomplete-context-notice", "unauthorised-attempt-authority-and-publication-outcome"] },
      { surface: "supplier-portal", identity: "supplier-case-002", path: "/supplier/notices",
        // The absence wording is given only when the supplier's own notice list is shown and does not list the case's notice.
        read: (_evidence, response) => {
          const status = listedNotice(second, response);
          return status === undefined ? undefined : status === "not-listed" ? "neither-notice-platform-published" : "a-blocked-notice-is-platform-published";
        },
        evidence: ["supplier-availability-for-both-blocked-notices"] },
    ],
  },
}];
