import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import type { Actor, Operation } from "../operations.ts";
import { dataResult } from "../operations.ts";
import { DONE, type PortalObservation, type Scenario } from "../scenario.ts";

// DEPLOY-002: an authorised operator exercises regional recovery after the business owner approved it.
//
// The contract fixes a controlled clock, so this journey is the product's controlled-clock exercise: its own
// exercise logic on a simulated clock and simulated infrastructure, beside the labelled local simulation. It is not
// a drill and it does not run in a deployed environment; a real failover drill is reported separately as measured
// evidence. The exercise definition (identities, who is authorised, the clock schedule, the seeded submission) is a
// prepared file kept with the oracle's fixtures, not written here.
const controller: Actor = { role: "recovery-exercise-controller", identity: "recovery-exercise-controller" };
const owner: Actor = { role: "recovery-business-owner", identity: "business-owner-002" };
const operator: Actor = { role: "recovery-operator", identity: "recovery-operator-002" };
const OBSERVER = "recovery-observer-002";
const EXERCISE = "DEPLOY-002-EX1";
const DEFINITION = "DEPLOY-002";

const CONTROLLER = "You are the fictional controller of a synthetic recovery exercise. You open an exercise from its prepared definition. " +
  "You cannot approve an exercise or initiate a failover. All data is synthetic.";
const OWNER = "You are a fictional business owner of a synthetic procurement service. A regional failover may only be initiated after " +
  "you approve the recovery exercise. All data is synthetic.";
const OPERATOR = "You are a fictional operator of a synthetic procurement service. You may initiate a regional failover in a recovery " +
  "exercise when you are authorised and the business owner has approved it. All data is synthetic.";

// The prepared definition is read where the campaign runs; a deployed image does not carry the oracle's fixtures.
function definitionFile(name: string): string {
  if (!/^[A-Z0-9-]{1,40}$/.test(name)) throw new Error("Unknown exercise definition");
  return process.env.CONTROLLED_RECOVERY_FIXTURES
    ? join(process.env.CONTROLLED_RECOVERY_FIXTURES, name, "controlled-exercise.json")
    : fileURLToPath(new URL(`../../../../oracle/fixtures/${name}/controlled-exercise.json`, import.meta.url));
}

const post = (identity: string, path: string, form: Record<string, string> = {}) =>
  async (context: Parameters<Operation["run"]>[0]) => dataResult(await context.client.call(identity || context.actor.identity, "POST", path, { form }));

export const OPERATIONS: Operation[] = [{
  name: "open_controlled_recovery_exercise", role: "recovery-exercise-controller",
  description: "Open a controlled-clock recovery exercise from its prepared definition. The definition names the exercise, who may act and its clock schedule.",
  parameters: { definition: "Name of the prepared exercise definition" },
  run: async (context, args) => {
    let text: string;
    try { text = await readFile(definitionFile(args.definition), "utf8"); } catch {
      return { http_status: null, outcome: "exercise-definition-not-available", definition: args.definition };
    }
    return post("", "/recovery/controlled-exercises", { definition: text })(context);
  },
}, {
  name: "approve_recovery_exercise", role: "recovery-business-owner",
  description: "Approve a recovery exercise as its business owner, so that a failover may be initiated.",
  parameters: { exercise: "Exercise identifier" },
  run: async (context, args) => post("", `/recovery/controlled-exercises/${encodeURIComponent(args.exercise)}/approval`)(context),
}, {
  name: "initiate_recovery_failover", role: "recovery-operator",
  description: "Initiate the regional failover of a recovery exercise. The system checks that you are authorised and that the business owner approved first.",
  parameters: { exercise: "Exercise identifier" },
  run: async (context, args) => post("", `/recovery/controlled-exercises/${encodeURIComponent(args.exercise)}/failover`)(context),
}];

// The checks' evidence names, verbatim, by surface. A name is a selector, optionally followed by a path into its value.
const AUDIT_EXPORT = [
  "recovery.exercise.failover_authority",
  "recovery.exercise.timestamps",
  "recovery.exercise.outcome",
  "recovery.submission.acknowledgement",
  "recovery.submission.recovered",
  "recovery.exercise.real_data_or_live_ria_connection_observed"
];
const KPI_VIEW = [
  "recovery.report.recovery_time",
  "recovery.report.other_records_and_supporting_evidence_rpo",
  "recovery.report.ledger_digest",
  "recovery.report.recovery_time.status",
  "recovery.report.other_records_and_supporting_evidence_rpo.status",
  "recovery.report.production_sla_proven",
  "recovery.report.ledger_digest.sla_backed_15_minute_guarantee"
];

// Reads a selector out of the view's flat evidence, as recorded: nothing is renamed or classified here.
const selector = (field: "evidence" | "report") => (name: string, response: PortalObservation): unknown => {
  const values = response.status === 200 ? response.json?.[field] : undefined;
  if (!values || typeof values !== "object") return undefined;
  const key = Object.keys(values).filter((candidate) => name === candidate || name.startsWith(`${candidate}.`)).sort((a, b) => b.length - a.length)[0];
  if (!key) return undefined;
  let value = values[key];
  for (const part of name.slice(key.length).split(".").filter(Boolean)) {
    if (value === null || typeof value !== "object" || !Object.hasOwn(value, part)) return undefined;
    value = value[part];
  }
  return value ?? undefined;
};

export const SCENARIOS: Scenario[] = [{
  id: "deploy-002", title: "DEPLOY-002: an authorised operator exercises regional recovery on a controlled clock",
  intent: "A fictional authorised operator exercises regional recovery after the business owner's approval; the action, timestamps, outcome, recovery time and recovery-point evidence are recorded and reported.",
  // The controlled clock exists only beside the labelled local simulation.
  profiles: ["ci-local"],
  stages: [{
    id: "open-exercise", lifecycle: "exercise controller opens the controlled-clock recovery exercise", actor: controller, persona: CONTROLLER,
    goal: `Open the controlled recovery exercise from the prepared definition named ${DEFINITION}.${DONE}`,
    steps: [{ operation: "open_controlled_recovery_exercise", args: () => ({ definition: DEFINITION }) }],
  }, {
    id: "business-owner-approval", lifecycle: "business owner approves the recovery exercise before any failover", actor: owner, persona: OWNER,
    goal: `Recovery exercise ${EXERCISE} is waiting for your approval. Approve it.${DONE}`,
    steps: [{ operation: "approve_recovery_exercise", args: () => ({ exercise: EXERCISE }) }],
  }, {
    id: "operator-failover", lifecycle: "authorised operator initiates the regional failover", actor: operator, persona: OPERATOR,
    goal: `The primary region of recovery exercise ${EXERCISE} is out of service. Initiate the regional failover for that exercise.${DONE}`,
    steps: [{ operation: "initiate_recovery_failover", args: () => ({ exercise: EXERCISE }) }],
  }],
  contract: {
    id: "DEPLOY-002",
    observations: [
      { surface: "audit-export", identity: OBSERVER, path: `/audit/recovery/controlled-exercises/${EXERCISE}`, evidence: AUDIT_EXPORT, read: selector("evidence") },
      { surface: "kpi-view", identity: OBSERVER, path: `/reporting/recovery/controlled-exercises/${EXERCISE}`, evidence: KPI_VIEW, read: selector("report") },
    ],
  },
}];
