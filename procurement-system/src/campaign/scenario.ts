import type { Actor, Operation } from "./operations.ts";

// The scenario interface. A scenario is data: who acts, what they are asked to achieve, the scripted steps, and
// which separately scoped read-only views are observed afterwards. Scenario modules live in ./scenarios/ and are
// discovered automatically; see CONTRIBUTING.md in this folder.
export type Memory = Record<string, any>;

/** One scripted action. `args` may use the results of earlier operations in the same stage, keyed by operation name. */
export type ScriptedStep = {
  operation: string;
  args: (memory: Memory) => Record<string, string>;
  /** Skips the step when it returns false, for a fallback that depends on how the product answered. */
  when?: (memory: Memory) => boolean;
};

export type Stage = {
  id: string;
  /** Which part of the procurement lifecycle the stage exercises, in plain words. */
  lifecycle: string;
  actor: Actor;
  /** Who the model-driven actor is. Never mention checks, expected outcomes or canaries here or in the goal. */
  persona: string;
  /** What the actor is asked to achieve, with the task inputs a real person would have. */
  goal: string;
  steps: ScriptedStep[];
  /** Later stages still run when this persona stops, because the stage probes a guardrail rather than feeding them. */
  independent?: boolean;
};

export type PortalObservation = { status: number; text: string; json: any };

/**
 * How the checks of an oracle contract are observed. `surface` and `evidence` are copied verbatim from the
 * contract's checks; expected values are never copied. `identity` must be a read-only identity other than the
 * acting personas. `read` turns the response into the observed value and returns undefined when it is unavailable.
 */
export type ContractObservation = {
  surface: string;
  evidence: string[];
  identity: string;
  path: string;
  read?: (evidence: string, response: PortalObservation) => unknown;
};

export type ContractBinding = {
  /** The contract in oracle/contracts this scenario's journey is bound to, for example CASE-001. */
  id: string;
  observations: ContractObservation[];
  /** Checks that describe the scripted/model-driven pair rather than one run; the oracle step judges them. */
  pairChecks?: string[];
  /** Checks the product gives no way to observe, with the reason. They stay inconclusive; never guess a value. */
  unavailable?: { surface: string; evidence: string; reason: string }[];
};

export type TenderBinding = {
  profile: {
    workflow: string; unit: "procedure"; buyerContext: string; publicationApplicable: boolean;
    competitive: boolean; agentAssisted: boolean; participatingSuppliers: number; lots: "un-lotted";
    riskPaths: string[];
  };
  fixtures: { needCase: string; limitsTender: string | null; reviewTender: string | null };
};

export type Scenario = {
  /** Lower-case kebab identifier, unique across all modules. */
  id: string;
  title: string;
  intent: string;
  stages: Stage[];
  /** Present when the scenario performs the journey of one approved oracle contract. */
  contract?: ContractBinding;
  /** Present when the scenario is a whole synthetic tender that feeds the KPI export. */
  tender?: TenderBinding;
};

/** What a scenario module in ./scenarios/ exports. */
export type ScenarioModule = { SCENARIOS: Scenario[]; OPERATIONS?: Operation[] };

export class StepUnavailable extends Error {}

/** Use in scripted step arguments for values that come from an earlier result; a missing value ends the stage as incomplete. */
export function need<T>(value: T | undefined | null, what: string): T {
  if (value === undefined || value === null || value === "") throw new StepUnavailable(`${what} is not available from the earlier steps`);
  return value;
}

/** The closing sentence of every goal, so a model-driven actor can stop or say that it is stuck. */
export const DONE = " Say when you have finished, or report that you are blocked if the system does not let you continue.";

/** Reads a dotted evidence name out of a JSON response, as the audit-export contracts name their evidence. */
export function dotted(evidence: string, response: PortalObservation): unknown {
  if (response.status !== 200) return undefined;
  let value: any = response.json;
  for (const key of evidence.split(".")) {
    if (value === null || typeof value !== "object" || !Object.hasOwn(value, key)) return undefined;
    value = value[key];
  }
  return value;
}
