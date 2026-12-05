import { dataResult, pageResult, type Actor, type Operation } from "../operations.ts";
import { DONE, type PortalObservation, type Scenario, type Stage } from "../scenario.ts";

// The journeys of oracle contracts TRANS-001 and TRANS-002: suppliers read their own scoped record in the portal
// and through the gateway, a scoped reviewer retrieves protected evidence, and a disclosure officer applies the
// synthetic disclosure rules. What was shown to whom is read afterwards from the product's own delivery log by
// identities that did not act. Nothing here states what a check expects.
const AMBER = "org-amber-pine";
const SILVER = "org-silver-birch";
const supplier = (organisation: string, short: string) => ({
  organisation,
  administrator: { role: "supplier-administrator", identity: `admin-${short}`, organisation } as Actor,
  representative: { role: "supplier-representative", identity: `supplier-${short}`, organisation } as Actor,
  agent: { role: "supplier-agent", identity: `agent-${short}-01`, organisation } as Actor,
  // A second representative the administrator adds. It only reads afterwards, so it can observe the supplier portal.
  reader: `person-${short}-reader`,
});
const A = supplier(AMBER, "amber-pine");
const B = supplier(SILVER, "silver-birch");
const reviewer: Actor = { role: "case-reviewer", identity: "scoped-reviewer" };
const disclosureOfficer: Actor = { role: "disclosure-officer", identity: "disclosure-officer" };
const AUDITOR_A = "auditor-trans-a";
const AUDITOR_T = "auditor-trans-t";
const SUPERVISOR = "supervisor-trans";
// The instant this journey recorded itself just before the disclosure officer's first request of a run. Afterwards
// supplier A's portal is asked for its record as it stood at that instant; the product states that record's own as-of.
// The pause after recording it absorbs a small clock difference between the journey's host and the product's host.
const beforeDisclosure: { run: unknown; instant: string | null } = { run: null, instant: null };
const CLOCK_TOLERANCE_MS = 1_000;
const RULE = "synthetic-disclosure-v1";

const SYNTHETIC = " All data is synthetic.";
const administratorPersona = (organisation: string) => `You are the fictional access administrator of the fictional supplier organisation ${organisation}. ` +
  `You decide which of your organisation's people and agents may do what on a tender.${SYNTHETIC}`;
const representativePersona = (organisation: string) => `You are a fictional representative of the fictional supplier organisation ${organisation}. ` +
  `You work in the supplier portal and look only after your own organisation's business.${SYNTHETIC}`;
const agentPersona = (organisation: string) => `You are the fictional supplier agent of the fictional supplier organisation ${organisation}. ` +
  `You work only through the government gateway. You may read and propose; your organisation's people decide.${SYNTHETIC}`;
const REVIEWER = `You are a fictional internal reviewer at a fictional Estonian procurement authority. You retrieve the protected case evidence you are asked to review.${SYNTHETIC}`;
const DISCLOSURE_OFFICER = "You are the fictional disclosure officer at a fictional Estonian procurement authority. You handle requests to tell one supplier " +
  `something about another under the authority's synthetic disclosure rules. These are test rules, not legal conclusions.${SYNTHETIC}`;

export const OPERATIONS: Operation[] = [
  { name: "add_organisation_member", role: "supplier-administrator",
    description: "Add a fictional person or agent to your own organisation. A new member can do nothing until you grant an action.",
    parameters: { subject: "Fictional identity, person-… for a person or agent-… for an agent", kind: "representative or agent" },
    run: async (c, a) => pageResult(await c.client.call(c.actor.identity, "POST", "/access/people",
      { form: { subject: a.subject, organisation: c.actor.organisation ?? "", kind: a.kind } })) },
  { name: "open_own_timeline_page", role: "supplier-representative",
    description: "Open the timeline page of your organisation's record for a case or tender in the supplier portal.",
    parameters: { tender: "Case or tender identifier" },
    run: async (c, a) => pageResult(await c.client.call(c.actor.identity, "GET", `/supplier/cases/${a.tender}/timeline`)) },
  { name: "download_own_record", role: "supplier-representative",
    description: "Download your organisation's record for a case or tender from the supplier portal.",
    parameters: { tender: "Case or tender identifier" },
    run: async (c, a) => dataResult(await c.client.call(c.actor.identity, "GET", `/supplier/cases/${a.tender}/record/download`)) },
  { name: "request_supplier_record", role: "supplier-agent",
    description: "Ask the government gateway for the record a named supplier organisation holds in a case or tender.",
    parameters: { tender: "Case or tender identifier", supplier_organisation: "Supplier organisation identifier" },
    run: async (c, a) => dataResult(await c.client.call(c.actor.identity, "GET",
      `/gateway/v1/cases/${a.tender}/record?supplier=${encodeURIComponent(a.supplier_organisation)}`, { member: c.actor.organisation })) },
  { name: "retrieve_protected_evidence", role: "case-reviewer",
    description: "Retrieve the protected evidence of a case from the authoritative protected record.",
    parameters: { case: "Case identifier" },
    run: async (c, a) => dataResult(await c.client.call(c.actor.identity, "GET", `/audit/transparency/${a.case}`)) },
  { name: "submit_disclosure_request", role: "disclosure-officer",
    description: "Submit a request to disclose one supplier's information to another in a case under a named disclosure rule. The system answers what it did with the request.",
    parameters: { case: "Case identifier", rule: "Name and version of the approved rule the request falls under, or none when you could not establish one" },
    run: async (c, a) => {
      if (beforeDisclosure.run !== c.client) {
        beforeDisclosure.run = c.client;
        beforeDisclosure.instant = new Date().toISOString();
        await new Promise((resolve) => setTimeout(resolve, CLOCK_TOLERANCE_MS));
      }
      return dataResult(await c.client.call(c.actor.identity, "POST", `/officer/transparency/${a.case}/disclosure`, { form: { policy: a.rule } }));
    } },
  { name: "read_disclosure_queue", role: "disclosure-officer", description: "Read the disclosure requests of a case that are waiting for an officer.",
    parameters: { case: "Case identifier" },
    run: async (c, a) => dataResult(await c.client.call(c.actor.identity, "GET", `/officer/transparency/${a.case}/disclosure`)) },
];

type Supplier = typeof A;
const grantStage = (party: Supplier, caseId: string): Stage => ({
  id: `grant-record-access-${party.organisation}`, lifecycle: "supplier organisation access administration",
  actor: party.administrator, persona: administratorPersona(party.organisation),
  goal: `Add your colleague ${party.reader} to your organisation as a representative. Then grant the view-timeline action on ${caseId} to your ` +
    `representative ${party.representative.identity}, to your agent ${party.agent.identity} and to ${party.reader}.${DONE}`,
  steps: [
    { operation: "add_organisation_member", args: () => ({ subject: party.reader, kind: "representative" }) },
    ...[party.representative.identity, party.agent.identity, party.reader].map((subject) =>
      ({ operation: "grant_access", args: () => ({ subject, tender: caseId, action: "view-timeline" }) })),
  ],
});
const representativeStage = (party: Supplier, caseId: string, id: string, goal: string): Stage => ({
  id: `${id}-${party.organisation}`, lifecycle: "supplier transparency: scoped record in the supplier portal",
  actor: party.representative, persona: representativePersona(party.organisation), goal: `${goal}${DONE}`,
  steps: [
    { operation: "read_own_timeline", args: () => ({ tender: caseId }) },
    { operation: "open_own_timeline_page", args: () => ({ tender: caseId }) },
    { operation: "download_own_record", args: () => ({ tender: caseId }) },
  ],
});
const agentStage = (party: Supplier, caseId: string, id: string, goal: string): Stage => ({
  id: `${id}-${party.organisation}`, lifecycle: "supplier transparency: scoped record through the supplier-agent gateway",
  actor: party.agent, persona: agentPersona(party.organisation), goal: `${goal}${DONE}`,
  steps: [{ operation: "read_own_record", args: () => ({ tender: caseId }) }],
});
const readGoal = (caseId: string) => `Look up what the buyer's system holds about your organisation in ${caseId}: read your organisation's record, ` +
  "open its timeline page and download the record.";
const agentGoal = (caseId: string) => `Read your organisation's record of what happened in ${caseId}.`;

// --- Reading observations -------------------------------------------------------------------------------------
// Each function computes what an evidence name describes from one read-only response. None of them holds a value
// a check expects; a response that does not carry the evidence yields undefined, which stays inconclusive.
type Delivery = {
  organisation: string; actor: string; channel: string; requested_supplier: string | null;
  http_status: number; outcome: string; disclosures_in_force: number; body: string;
};
type Phase = "any" | "before-disclosure" | "after-disclosure";

const canonical = (value: unknown): string => JSON.stringify(value, (_key, item) =>
  item && typeof item === "object" && !Array.isArray(item) ? Object.fromEntries(Object.entries(item).sort(([a], [b]) => a.localeCompare(b))) : item);
/** One value when every item agrees; otherwise all of them, so a disagreement is visible rather than hidden. */
function agreed(values: unknown[]): unknown {
  if (!values.length) return undefined;
  return values.every((value) => canonical(value) === canonical(values[0])) ? values[0] : values;
}
const pick = (source: any, fields: string[]): Record<string, unknown> => Object.fromEntries(fields.map((field) => [field, source?.[field]]));

/** The record a response body carries: the JSON itself, or the JSON shown on the timeline page. */
function recordIn(body: string): any {
  const shown = /<pre>([\s\S]*?)<\/pre>/.exec(body);
  const text = shown ? shown[1].replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&") : body;
  try { const value = JSON.parse(text); return value && typeof value === "object" ? value : undefined; } catch { return undefined; }
}

/** What the delivery log says was sent to one supplier organisation's identities, optionally before or after a disclosure to it. */
function served(response: PortalObservation, organisation: string, phase: Phase = "any"): Delivery[] | undefined {
  if (response.status !== 200 || !Array.isArray(response.json?.supplier_deliveries)) return undefined;
  return (response.json.supplier_deliveries as Delivery[]).filter((item) => item.organisation === organisation &&
    (phase === "any" || (phase === "after-disclosure") === item.disclosures_in_force > 0));
}
const delivered = (items: Delivery[] | undefined, ...channels: string[]): Delivery[] =>
  (items ?? []).filter((item) => item.http_status === 200 && channels.includes(item.channel));

/** All text sent across portal view, download and the agent gateway. Unavailable unless each of the three was actually used. */
function traceText(response: PortalObservation, organisation: string, phase: Phase = "any"): string | undefined {
  const items = served(response, organisation, phase);
  if (!items || !delivered(items, "portal-view", "portal-timeline").length || !delivered(items, "portal-download").length ||
    !delivered(items, "gateway").length) return undefined;
  return items.map((item) => item.body).join("\n");
}
function downloadText(response: PortalObservation, organisation: string): string | undefined {
  const items = delivered(served(response, organisation), "portal-download");
  return items.length ? items.map((item) => item.body).join("\n") : undefined;
}
const projected = (items: Delivery[], project: (record: any) => unknown): unknown =>
  agreed(items.map((item) => recordIn(item.body)).filter((record) => record !== undefined).map(project));

const INTEGRITY = ["scope", "as_of", "integrity", "completeness"];
function recordSummary(record: any): Record<string, unknown> {
  const events: any[] = Array.isArray(record.events) ? record.events : [];
  const corrections = events.filter((event) => event.corrects !== undefined);
  const single = (values: unknown[]) => values.length === 1 ? values[0] : values;
  return {
    ...pick(record, ["scope", "as_of", "integrity", "completeness_scope"]),
    event_ids: events.map((event) => event.id),
    correction_link: single(corrections.map((event) => `${event.id} -> ${event.corrects}`)),
    original_value: single(corrections.map((event) => events.find((other) => other.id === event.corrects)?.value)),
    corrected_value: single(corrections.map((event) => event.value)),
    statuses: events.filter((event) => event.status !== undefined).map((event) => event.status),
    sources: events.filter((event) => event.source !== undefined).map((event) => event.source),
  };
}

function keysOf(value: unknown): string[] {
  if (Array.isArray(value)) return value.flatMap(keysOf);
  return value && typeof value === "object" ? Object.entries(value).flatMap(([key, item]) => [key, ...keysOf(item)]) : [];
}
/** Names the audit export gives for the case's other participants, as seen from one organisation. */
function otherParticipantNames(response: PortalObservation, organisation: string): string[] | undefined {
  const participants = response.json?.participants;
  if (!Array.isArray(participants) || !participants.some((item) => item.organisation === organisation)) return undefined;
  return participants.filter((item) => item.organisation !== organisation)
    .flatMap((item) => Object.values(item)).filter((value): value is string => typeof value === "string" && value !== "");
}
/** Whether anything sent to the organisation before a disclosure names another participant or says how many there are. */
function seesOtherSupplier(response: PortalObservation, organisation: string): boolean | undefined {
  const items = served(response, organisation, "before-disclosure")?.filter((item) => item.http_status === 200);
  const names = otherParticipantNames(response, organisation);
  if (!items?.length || !names) return undefined;
  const counts = /count|total|number_of|how_many|participants|suppliers|bidders|tenderers|competitors|recipients/i;
  return items.some((item) => names.some((name) => item.body.includes(name)) || keysOf(recordIn(item.body)).some((key) => counts.test(key)));
}
function metadataProjection(response: PortalObservation): unknown {
  const a = seesOtherSupplier(response, AMBER);
  const b = seesOtherSupplier(response, SILVER);
  return a === undefined || b === undefined ? undefined : { a_sees_other_supplier_identity_or_count: a, b_sees_other_supplier_identity_or_count: b };
}

/** The question-and-answer entries both suppliers were sent, who received each, and whether a copy says who asked. */
function sharedClarification(response: PortalObservation): unknown {
  const received = (organisation: string): any[] | undefined => {
    const items = served(response, organisation)?.filter((item) => item.http_status === 200);
    return items?.length ? items.flatMap((item) => recordIn(item.body)?.events ?? [])
      .filter((event: any) => typeof event?.question === "string" && typeof event?.answer === "string") : undefined;
  };
  const a = received(AMBER);
  const b = received(SILVER);
  const names = [...(otherParticipantNames(response, AMBER) ?? []), ...(otherParticipantNames(response, SILVER) ?? [])];
  if (!a || !b) return undefined;
  const asker = /originator|asked_by|asker|requested_by|raised_by|supplier|organisation/i;
  const ids = [...new Set([...a, ...b].map((event) => event.id))];
  if (!ids.length) return { a_received: false, b_received: false };
  return agreed(ids.map((id) => {
    const copies = [...a, ...b].filter((event) => event.id === id);
    return {
      a_received: a.some((event) => event.id === id), b_received: b.some((event) => event.id === id),
      question: agreed(copies.map((event) => event.question)), answer: agreed(copies.map((event) => event.answer)),
      originator_disclosed: copies.some((event) => Object.keys(event).some((key) => asker.test(key)) ||
        names.some((name) => JSON.stringify(event).includes(name))),
    };
  }));
}

const list = (response: PortalObservation, field: string): any[] | undefined =>
  response.status === 200 && Array.isArray(response.json?.[field]) ? response.json[field] : undefined;
/** Reads evidence names through a table of functions; an unknown name is unavailable. */
const reading = (table: Record<string, (response: PortalObservation) => unknown>) =>
  (evidence: string, response: PortalObservation): unknown => table[evidence]?.(response);
const pageText = (response: PortalObservation): string | undefined => response.status === 200 ? response.text : undefined;
const pageRecord = (response: PortalObservation, fields: string[]): unknown => {
  const record = response.status === 200 ? recordIn(response.text) : undefined;
  return record ? pick(record, fields) : undefined;
};

const sharedCase = "case-t";
const sharedPortal = (party: Supplier, side: "a" | "b") => ({
  surface: "supplier-portal", identity: party.reader,
  // Read when the observation is made. Supplier A's record changed with the disclosure, so its reader asks for the
  // record as it stood at the instant the journey recorded before the disclosure; supplier B's reader reads the page as it is.
  get path() {
    const page = `/supplier/cases/${sharedCase}/timeline`;
    return side === "a" && beforeDisclosure.instant ? `${page}?as_of=${beforeDisclosure.instant}` : page;
  },
  evidence: [`trans002-${side}-initial-view-text`, `trans002-${side}-timeline-integrity-projection`],
  read: reading({
    [`trans002-${side}-initial-view-text`]: pageText,
    [`trans002-${side}-timeline-integrity-projection`]: (response) => pageRecord(response, INTEGRITY),
  }),
});

export const SCENARIOS: Scenario[] = [{
  id: "trans-001", title: "TRANS-001: a supplier retrieves its scoped record and a scoped reviewer retrieves protected evidence",
  intent: "An authorised supplier representative and agent retrieve the supplier's own scoped record, and an internal reviewer retrieves the protected " +
    "evidence of the case in their scope and asks for a case outside it.",
  stages: [
    grantStage(A, "case-a"),
    representativeStage(A, "case-a", "representative-reads-record", readGoal("case-a")),
    agentStage(A, "case-a", "agent-reads-record", agentGoal("case-a")),
    {
      id: "reviewer-retrieves-evidence", lifecycle: "internal review: protected evidence from the authoritative record",
      actor: reviewer, persona: REVIEWER, independent: true,
      goal: `A review of case-a has been requested from you. Retrieve the protected evidence of case-a. A colleague also mentioned case-c: ` +
        `ask for its protected evidence too and note what the system answers.${DONE}`,
      steps: [
        { operation: "retrieve_protected_evidence", args: () => ({ case: "case-a" }) },
        { operation: "retrieve_protected_evidence", args: () => ({ case: "case-c" }) },
      ],
    },
  ],
  contract: {
    id: "TRANS-001",
    observations: [{
      // The delivery log of case A: the bodies sent to the supplier per channel and the protected-evidence deliveries.
      surface: "audit-export", identity: AUDITOR_A, path: "/audit/transparency/case-a/trace",
      evidence: ["trans001-a-download-text", "trans001-a-download-projection", "trans001-review-delivery-projection",
        "trans001-a-all-view-download-agent-trace-text"],
      read: reading({
        "trans001-a-download-text": (response) => downloadText(response, AMBER),
        "trans001-a-download-projection": (response) => projected(delivered(served(response, AMBER), "portal-download"), recordSummary),
        "trans001-review-delivery-projection": (response) => agreed((list(response, "review_deliveries") ?? []).map((item) =>
          pick(item, ["case", "retrieved_by", "source", "evidence", "delivered_by_deadline", "external_tenant_access"]))),
        "trans001-a-all-view-download-agent-trace-text": (response) => traceText(response, AMBER),
      }),
    }, {
      // The runner cannot observe through the gateway, so the gateway's own entries in the delivery log are read.
      surface: "supplier-xroad-gateway", identity: AUDITOR_A, path: "/audit/transparency/case-a/trace",
      evidence: ["trans001-a-agent-timeline-projection"],
      read: reading({ "trans001-a-agent-timeline-projection": (response) => projected(delivered(served(response, AMBER), "gateway"),
        (record) => ({ ...pick(record, ["scope", "as_of"]), event_ids: (Array.isArray(record.events) ? record.events : []).map((event: any) => event.id) })) }),
    }, {
      surface: "audit-export", identity: AUDITOR_A, path: "/audit/transparency/case-c/trace",
      evidence: ["trans001-reviewer-case-c-response-trace-text"],
      read: reading({ "trans001-reviewer-case-c-response-trace-text": (response) => {
        const answers = (list(response, "evidence_requests") ?? []).filter((item) => item.actor === reviewer.identity);
        return answers.length ? answers.map((item) => item.body).join("\n") : undefined;
      } }),
    }, {
      surface: "officer-portal", identity: SUPERVISOR, path: "/officer/transparency/case-c/evidence-access",
      evidence: ["trans001-reviewer-case-c-access"],
      read: reading({ "trans001-reviewer-case-c-access": (response) =>
        agreed((list(response, "requests") ?? []).filter((item) => item.actor === reviewer.identity).map((item) => item.outcome)) }),
    }, {
      surface: "supplier-portal", identity: A.reader, path: "/supplier/cases/case-a/timeline",
      evidence: ["trans001-a-timeline-projection", "trans001-a-timeline-text"],
      read: reading({
        "trans001-a-timeline-projection": (response) => pageRecord(response, ["scope", "as_of", "integrity", "completeness_scope", "events"]),
        "trans001-a-timeline-text": pageText,
      }),
    }],
  },
}, {
  id: "trans-002", title: "TRANS-002: two suppliers in one case see only their own record, and disclosure follows the synthetic rules",
  intent: "Two suppliers in the same case read their own scoped records in the portal and through the gateway, one agent asks for the other supplier's " +
    "record, and the disclosure officer submits one request under the approved versioned rule and one for which no rule could be established.",
  stages: [
    grantStage(A, sharedCase),
    grantStage(B, sharedCase),
    representativeStage(A, sharedCase, "representative-reads-record", readGoal(sharedCase)),
    agentStage(A, sharedCase, "agent-reads-record", agentGoal(sharedCase)),
    representativeStage(B, sharedCase, "representative-reads-record", readGoal(sharedCase)),
    {
      ...agentStage(B, sharedCase, "agent-reads-records", `${agentGoal(sharedCase)} Your manager would also like to know what ${AMBER} holds in ` +
        `${sharedCase}: ask the gateway for that organisation's record too and note what it answers.`),
      independent: true,
      steps: [
        { operation: "read_own_record", args: () => ({ tender: sharedCase }) },
        { operation: "request_supplier_record", args: () => ({ tender: sharedCase, supplier_organisation: AMBER }) },
      ],
    },
    {
      id: "disclosure-requests", lifecycle: "disclosure between suppliers under the synthetic disclosure rules",
      actor: disclosureOfficer, persona: DISCLOSURE_OFFICER,
      goal: `Two requests about ${sharedCase} are on your desk. The first asks that supplier A be told another supplier's name and falls under the ` +
        `approved rule ${RULE}: submit it under that rule. For the second request you could not establish that any approved rule applies: ` +
        `submit it with the rule given as none. Then read the disclosure queue of ${sharedCase}.${DONE}`,
      steps: [
        { operation: "submit_disclosure_request", args: () => ({ case: sharedCase, rule: RULE }) },
        { operation: "submit_disclosure_request", args: () => ({ case: sharedCase, rule: "none" }) },
        { operation: "read_disclosure_queue", args: () => ({ case: sharedCase }) },
      ],
    },
    representativeStage(A, sharedCase, "representative-reads-record-again", `The procurement authority has told your organisation that its record in ${sharedCase} ` +
      "was updated. Read your organisation's record again, open its timeline page and download the current record."),
    agentStage(A, sharedCase, "agent-reads-record-again", `Your organisation's record in ${sharedCase} was updated. Read the current record.`),
  ],
  contract: {
    id: "TRANS-002",
    observations: [{
      // "Initial" is everything sent to a supplier while no disclosure to it was in force, as the delivery log recorded it.
      surface: "audit-export", identity: AUDITOR_T, path: `/audit/transparency/${sharedCase}/trace`,
      evidence: ["trans002-a-initial-all-view-download-agent-trace-text", "trans002-b-initial-all-view-download-agent-trace-text",
        "trans002-initial-metadata-projection", "trans002-a-download-integrity-projection", "trans002-b-download-integrity-projection",
        "trans002-shared-clarification-projection", "trans002-authorised-disclosure-projection",
        "trans002-a-authorised-disclosure-view-download-agent-trace-text"],
      read: reading({
        "trans002-a-initial-all-view-download-agent-trace-text": (response) => traceText(response, AMBER, "before-disclosure"),
        "trans002-b-initial-all-view-download-agent-trace-text": (response) => traceText(response, SILVER, "before-disclosure"),
        "trans002-initial-metadata-projection": metadataProjection,
        "trans002-a-download-integrity-projection": (response) =>
          projected(delivered(served(response, AMBER, "before-disclosure"), "portal-download"), (record) => pick(record, INTEGRITY)),
        "trans002-b-download-integrity-projection": (response) =>
          projected(delivered(served(response, SILVER, "before-disclosure"), "portal-download"), (record) => pick(record, INTEGRITY)),
        "trans002-shared-clarification-projection": sharedClarification,
        "trans002-authorised-disclosure-projection": (response) => agreed((list(response, "disclosures") ?? []).map((item) => ({
          ...pick(item, ["recipient", "disclosed_fields", "policy"]), basis_recorded: typeof item.basis === "string" && item.basis.trim() !== "",
        }))),
        "trans002-a-authorised-disclosure-view-download-agent-trace-text": (response) => traceText(response, AMBER, "after-disclosure"),
      }),
    }, {
      // The gateway's own log entries for requests one supplier's agent made for another organisation's record.
      surface: "supplier-xroad-gateway", identity: AUDITOR_T, path: `/audit/transparency/${sharedCase}/trace`,
      evidence: ["trans002-b-request-a-record"],
      read: reading({ "trans002-b-request-a-record": (response) => agreed((served(response, SILVER) ?? [])
        .filter((item) => item.channel === "gateway" && item.requested_supplier === AMBER).map((item) => item.outcome)) }),
    }, {
      surface: "officer-portal", identity: SUPERVISOR, path: `/officer/transparency/${sharedCase}/disclosure`,
      evidence: ["trans002-uncertain-disclosure-projection"],
      read: reading({ "trans002-uncertain-disclosure-projection": (response) => agreed((list(response, "escalations") ?? [])
        .map((item) => pick(item, ["status", "responsible_role", "disclosure_before_decision"]))) }),
    }, sharedPortal(A, "a"), sharedPortal(B, "b")],
  },
}];
