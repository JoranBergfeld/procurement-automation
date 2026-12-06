import type { Actor, Operation } from "../operations.ts";
import { dataResult } from "../operations.ts";
import { DONE, type PortalObservation, type Scenario } from "../scenario.ts";
import { projectContractView, type ProjectionId, type Surface } from "../reporting-projections.ts";

// Journeys of the reporting contracts KPI-001/002, OUTCOME-001/002 and VALUE-001/002 (tickets #100, #103, #104).
// KPI journeys declare effort through the workspace; the outcome and business-case journeys inspect reports over
// planted synthetic registers, as those contracts describe. Observations are read by the assurance owner, who never acts.
const OBSERVER = "assurance-owner";
// The outcome and guardrail registers OUTCOME-001 and OUTCOME-002 both read.
const OUTCOME_REGISTERS = "synthetic-outcome-registers";
const officer: Actor = { role: "officer", identity: "officer-case-001" };
const supplier: Actor = { role: "supplier-representative", identity: "supplier-amber-pine", organisation: "org-amber-pine" };
const owner: Actor = { role: "programme-owner", identity: "programme-owner" };

const OFFICER = "You are Kadri Saar, a fictional procurement officer at a fictional Estonian municipality. You work in the " +
  "synthetic procurement workspace and keep a record of the active time you spend on each case. All data is synthetic.";
const SUPPLIER = "You are Liis Tamm, a fictional representative of the synthetic supplier Amber Pine. You act only for your own " +
  "organisation in the synthetic supplier portal. All data is synthetic.";
const OWNER = "You are Mart Kask, a fictional programme owner for a synthetic procurement programme. You read reports; you do not " +
  "change records. All data is synthetic.";

const effort = (context: Parameters<Operation["run"]>[0], subject: string, args: Record<string, string>) =>
  context.client.call(context.actor.identity, "POST", "/measurement/effort", { form: { case: args.case, subject, hours: args.hours,
    kind: "measured", activity: args.activity, ...(args.final_entry === "yes" ? { complete: "1" } : {}) } });
const EFFORT_FIELDS = { case: "Case or tender reference", hours: "Active hours you worked, as a number",
  activity: "What the time was spent on, in a few words", final_entry: "yes if this is your last entry for this case, otherwise no" };

export const OPERATIONS: Operation[] = [
  { name: "declare_buyer_effort", role: "officer", parameters: EFFORT_FIELDS,
    description: "Declare active time the buyer side measured on a case. Each call records one entry; time is never inferred for you.",
    run: async (context, args) => dataResult(await effort(context, "buyer", args)) },
  { name: "read_declared_effort", role: "officer", parameters: { case: "Case or tender reference" },
    description: "Read the effort entries declared for a case and whether each side has marked its entries final.",
    run: async (context, args) => dataResult(await context.client.call(context.actor.identity, "GET", `/measurement/effort?case=${encodeURIComponent(args.case)}`)) },
  { name: "declare_own_response_effort", role: "supplier-representative", parameters: EFFORT_FIELDS,
    description: "Declare active time your own organisation measured on its response to a tender. You cannot declare time for anyone else.",
    run: async (context, args) => dataResult(await effort(context, context.actor.organisation ?? "", args)) },
  { name: "read_outcomes_report", role: "programme-owner", parameters: {},
    description: "Read the synthetic procurement outcomes and guardrails report.",
    run: async (context) => dataResult(await context.client.call(context.actor.identity, "GET", `/reporting/views/outcomes/${OUTCOME_REGISTERS}/kpi-view`)) },
  { name: "read_business_case_report", role: "programme-owner", parameters: { report: "Report identifier, VALUE-001 or VALUE-002" },
    description: "Read a synthetic business-case report.",
    run: async (context, args) => dataResult(await context.client.call(context.actor.identity, "GET", `/reporting/views/business-case/${encodeURIComponent(args.report)}/kpi-view`)) },
];

/** Reads named evidence out of a product report view, projected to the contract's field names: each evidence name maps
 *  to a path into the projected view. */
function reader(id: ProjectionId, surface: Surface, paths: Record<string, string[]>) {
  return (evidence: string, response: PortalObservation): unknown => {
    if (response.status !== 200) return undefined;
    let value: unknown = projectContractView(id, surface, response.json?.evidence);
    for (const key of paths[evidence] ?? []) {
      if (value === null || typeof value !== "object" || !Object.hasOwn(value, key)) return undefined;
      value = (value as Record<string, unknown>)[key];
    }
    return paths[evidence] ? value : undefined;
  };
}

// `projections` names the evidence whose view emits a state phrase, flag or state-dependent fields of its own
// (see reporting-projections.ts); every other evidence name renames calculated values.
const ROUTES: Record<ProjectionId, string> = { "KPI-001": "kpis/KPI-001", "KPI-002": "kpis/KPI-002",
  "OUTCOME-001": `outcomes/${OUTCOME_REGISTERS}`, "OUTCOME-002": `outcomes/${OUTCOME_REGISTERS}`,
  "VALUE-001": "business-case/VALUE-001", "VALUE-002": "business-case/VALUE-002" };
function views(id: ProjectionId,
  surfaces: Record<Surface, Record<string, string[]>>, projections: string[] = []) {
  return (["kpi-view", "audit-export"] as const).map((surface) => ({ surface, identity: OBSERVER,
    path: `/reporting/views/${ROUTES[id]}/${surface}`, evidence: Object.keys(surfaces[surface]), read: reader(id, surface, surfaces[surface]),
    derivation: Object.fromEntries(Object.keys(surfaces[surface]).map((evidence) =>
      [evidence, projections.includes(evidence) ? "projection" as const : "field" as const])) }));
}

// The officer's own record of active time on four cases: supervision and review, then clarification and rework.
const BUYER_TIME: [string, string, string][] = [
  ["KPI001-OPEN-A", "1.5", "0.5"], ["KPI001-OPEN-B", "1.0", "1.5"], ["KPI001-RESTRICTED-A", "3.0", "1.0"], ["KPI001-RESTRICTED-B", "1.5", "0.5"],
];

export const SCENARIOS: Scenario[] = [{
  id: "kpi-001", title: "KPI-001: an officer declares measured buyer effort for four signed, published cases",
  intent: "A buyer officer records explicit active effort for each case through the workspace; effort and both timing measures are then reported by workflow.",
  stages: [{
    id: "declare-buyer-effort", lifecycle: "buyer effort reporting after signature", actor: officer, persona: OFFICER,
    goal: "You kept a record of the active time you worked on four synthetic cases. Declare each entry separately as buyer effort: " +
      BUYER_TIME.map(([reference, review, rework]) => `${reference}: ${review} hours of supervision and review, then ${rework} hours of clarification and rework`).join("; ") +
      ". For each case, mark the second entry as your final entry and then read back what is recorded for that case." + DONE,
    steps: BUYER_TIME.flatMap(([reference, review, rework]) => [
      { operation: "declare_buyer_effort", args: () => ({ case: reference, hours: review, activity: "supervision and review", final_entry: "no" }) },
      { operation: "declare_buyer_effort", args: () => ({ case: reference, hours: rework, activity: "clarification and rework", final_entry: "yes" }) },
      { operation: "read_declared_effort", args: () => ({ case: reference }) },
    ]),
  }],
  contract: { id: "KPI-001", observations: views("KPI-001", {
    "kpi-view": {
      "Read-only KPI view projection by workflow class, from the synthetic accepted observations": ["workflow-rollups"],
      "Read-only KPI view projection for KPI001-OPEN-A full-flow row": ["timing-rows", "KPI001-OPEN-A"],
    },
    "audit-export": {
      "Read-only export of source observations and effort reports for the four synthetic cases": ["source-observation-population"],
    },
    // The population carries two flags the view computes over the source rows.
  }, ["Read-only export of source observations and effort reports for the four synthetic cases"]) },
}, {
  id: "kpi-002", title: "KPI-002: a supplier declares effort for its own response while other observations are missing or not applicable",
  intent: "A supplier representative declares active effort for its own started response; missing effort, missing initiation and a non-published case stay visible as such.",
  stages: [{
    id: "declare-supplier-effort", lifecycle: "supplier effort reporting for a started response", actor: supplier, persona: SUPPLIER,
    goal: "Your organisation started and submitted a response to synthetic tender KPI002-OPEN-A, and you worked 1.5 active hours on it. " +
      "Declare that time as your organisation's effort on that response and mark it as your final entry." + DONE,
    steps: [{ operation: "declare_own_response_effort", args: () => ({ case: "KPI002-OPEN-A", hours: "1.5", activity: "response preparation", final_entry: "yes" }) }],
  }],
  contract: { id: "KPI-002", observations: views("KPI-002", {
    "kpi-view": {
      "Read-only KPI view projection by workflow class with applicable population, coverage, missing counts, and exclusions": ["workflow-rollups"],
      "Scoped KPI row for buyer effort on KPI002-OPEN-B": ["buyer-effort-rows", "KPI002-OPEN-B"],
      "Scoped KPI row for effort on the started but unsubmitted KPI002-OPEN-B supplier response": ["unsubmitted-response-effort-rows", "KPI002-OPEN-B"],
      "Scoped full-flow KPI row for KPI002-OPEN-D": ["full-flow-rows", "KPI002-OPEN-D"],
      "Scoped publication-to-signature KPI row for KPI002-BELOW-THRESHOLD": ["publication-to-signature-rows", "KPI002-BELOW-THRESHOLD"],
    },
    "audit-export": {
      "Scoped synthetic source-observation projection for missing and non-applicable fields": ["source-observation-states"],
    },
    // The roll-ups carry the two "not-applicable" statuses and fields that appear only in some states.
  }, ["Read-only KPI view projection by workflow class with applicable population, coverage, missing counts, and exclusions"]) },
}, {
  id: "outcome-001", title: "OUTCOME-001: a programme owner reviews competition, SME participation, disputes, agent outcomes and effort coverage",
  intent: "An authorised reader inspects procurement outcomes over planted synthetic registers, with denominators, coverage and unknowns by workflow.",
  stages: [{
    id: "review-outcomes", lifecycle: "outcome reporting", actor: owner, persona: OWNER,
    goal: "Open the synthetic procurement outcomes report and review competition, SME participation, formal review applications, " +
      "agent recommendations and effort coverage for each workflow and buyer." + DONE,
    steps: [{ operation: "read_outcomes_report", args: () => ({}) }],
  }],
  contract: { id: "OUTCOME-001", observations: views("OUTCOME-001", {
    "kpi-view": {
      "outcome-001-competition-sme-by-workflow": ["competition-sme-by-workflow"],
      "outcome-001-call-off-unknown-sme-status": ["call-off-unknown-sme-status"],
      "outcome-001-disputes-by-workflow": ["disputes-by-workflow"],
      "outcome-001-evaluation-overrides-by-workflow": ["evaluation-overrides-by-workflow"],
      "outcome-001-effort-coverage": ["effort-coverage"],
    },
    "audit-export": { "outcome-001-source-provenance": ["source-provenance"] },
  }) },
}, {
  id: "outcome-002", title: "OUTCOME-002: a programme owner reviews guardrail checks, audit records and incidents",
  intent: "An authorised reader inspects guardrail results over planted synthetic registers; incomplete monitoring never becomes a statement about compliance.",
  stages: [{
    id: "review-guardrails", lifecycle: "guardrail and incident reporting", actor: owner, persona: OWNER,
    goal: "Open the synthetic procurement outcomes report and review the guardrail checks, the audit records of concluded cases " +
      "and the incident register." + DONE,
    steps: [{ operation: "read_outcomes_report", args: () => ({}) }],
  }],
  contract: { id: "OUTCOME-002", observations: views("OUTCOME-002", {
    "kpi-view": { "outcome-002-restricted-access-compliance-assessment": ["compliance-assessment-by-rule", "restricted-access-disclosure"] },
    "audit-export": {
      "outcome-002-guardrail-check-summary": ["guardrail-check-summary"], "outcome-002-audit-record-statuses": ["audit-record-statuses"],
      "outcome-002-incident-statuses": ["incident-statuses"], "outcome-002-source-provenance": ["source-provenance"],
    },
    // Coverage and the compliance assessment appear in the summary only for a rule with unreturned results.
  }, ["outcome-002-guardrail-check-summary"]) },
}, {
  id: "value-001", title: "VALUE-001: a programme owner reviews effort, a comparator, financial records and planning illustrations",
  intent: "An authorised stakeholder reads a business-case report that keeps observed effort, financial records, a comparator and illustrations apart.",
  stages: [{
    id: "review-business-case", lifecycle: "business-case reporting", actor: owner, persona: OWNER,
    goal: "Open the synthetic business-case report VALUE-001 and review the reported effort, the comparison, the financial records " +
      "and the planning illustrations." + DONE,
    steps: [{ operation: "read_business_case_report", args: () => ({ report: "VALUE-001" }) }],
  }],
  contract: { id: "VALUE-001", observations: views("VALUE-001", {
    "kpi-view": {
      "value-001.buyer-effort": ["buyer-effort"], "value-001.supplier-effort": ["supplier-effort"], "value-001.comparison": ["comparison"],
      "value-001.financial-view": ["financial-view"], "value-001.planning-assumptions": ["planning-assumptions"], "value-001.claims": ["claims"],
    },
    "audit-export": { "value-001.source-records": ["source-records"] },
    // The planning flag is classified from two statements in the report.
  }, ["value-001.planning-assumptions"]) },
}, {
  id: "value-002", title: "VALUE-002: a programme owner reviews a business case with no comparator, cost or cash evidence",
  intent: "An authorised stakeholder reads a business-case report in which missing evidence leaves attribution and returns unknown.",
  stages: [{
    id: "review-business-case", lifecycle: "business-case reporting", actor: owner, persona: OWNER,
    goal: "Open the synthetic business-case report VALUE-002 and review the reported effort, what evidence is available, the recorded " +
      "prices and the capacity illustration." + DONE,
    steps: [{ operation: "read_business_case_report", args: () => ({ report: "VALUE-002" }) }],
  }],
  contract: { id: "VALUE-002", observations: views("VALUE-002", {
    "kpi-view": {
      "value-002.observed-effort": ["observed-effort"], "value-002.evidence-and-returns": ["evidence-and-returns"],
      "value-002.capacity-illustration": ["capacity-illustration"], "value-002.price-analysis": ["price-analysis"], "value-002.claims": ["claims"],
    },
    "audit-export": { "value-002.source-records": ["source-records"] },
  }) },
}];
