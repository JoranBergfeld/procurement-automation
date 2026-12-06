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
  /**
   * Run this supplier-agent stage through the optional Python supplier SDK instead of the runner's own gateway
   * client: scripted mode calls the SDK, model-driven mode runs the reference agent on Microsoft Agent Framework
   * with this persona and goal, bound to one tender and the granted actions. Offer actions still wait for the
   * supplier representative. The SDK accepts only a local origin; elsewhere the stage is incomplete and says why.
   */
  sdkAgent?: { tender: string; grantedActions: ("view-case" | "submit-offer")[] };
};

export type PortalObservation = { status: number; text: string; json: any };

/**
 * How the checks of an oracle contract are observed. `surface` and `evidence` are copied verbatim from the
 * contract's checks; expected values are never copied. `identity` must be a read-only identity other than the
 * acting personas. `read` turns the response into the observed value and returns undefined when it is unavailable.
 */
export type Derivation = "field" | "projection";

export type ContractObservation = {
  surface: string;
  evidence: string[];
  identity: string;
  path: string;
  /**
   * Read through the supplier-agent gateway as this member organisation, with an X-Road stub member token.
   * The identity must then be a read-only agent identity of that organisation.
   */
  member?: string;
  read?: (evidence: string, response: PortalObservation) => unknown;
  /**
   * How `read` arrives at the value, in the oracle's terms: `field` when it returns a value the product shows
   * (a lossless renaming included), `projection` when it classifies what the view shows into a phrase the product
   * has no field for. One value for all evidence names, or one per evidence name. An observation without `read`,
   * or with `dotted`, is recorded as `field`; any other undeclared `read` is recorded without a derivation.
   */
  derivation?: Derivation | Record<string, Derivation>;
  /**
   * Take this observation as a checkpoint right after the named stage, before the next stage starts, instead of
   * at the end of the journey. Use it for evidence about an intermediate state, such as a view before a disclosure.
   * If the journey never reaches that stage the observation is unavailable.
   */
  afterStage?: string;
};

/**
 * Where a campaign runs: an ephemeral product on the CI runner with the labelled local simulation, or a deployed
 * environment. Every profile records what was actually observed; which contracts are judged in which profile is
 * decided on the oracle side, never by leaving an observation out here.
 */
export type CampaignProfile = "ci-local" | "deployed";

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
    /**
     * Hours the synthetic personas declare for this tender, posted as labelled stubbed estimates when the
     * environment has an effort endpoint. They are scenario inputs, never measured and never derived from elapsed time.
     */
    declaredEffortHours: { buyer: number; suppliers: Record<string, number> };
    /** How the tender is meant to end. A tender that is meant to stop at a block says so here and in its title. */
    plannedEnding: "signed-award" | "stops-before-opening";
  };
  fixtures: { needCase: string; limitsTender: string | null; reviewTender: string | null };
};

/**
 * An extra run of the scenario that the runner performs with one fault it applies itself, so that the oracle has a
 * real record of a journey that failed, stopped or produced no evidence. The actor never chooses the fault.
 *   model-endpoint-unavailable  the model-driven actor's model client calls an endpoint that is really unreachable
 *   stop-after-first-stage      the runner stops after the first stage; the rest is not attempted
 *   withhold-observations       the journey runs normally, but the runner reads no contract observation
 * Controls are written apart from the real runs, never change the campaign's status and never run in the deployed profile.
 */
export type ControlRun = { id: string; mode: "scripted" | "model-driven"; fault: "model-endpoint-unavailable" | "stop-after-first-stage" | "withhold-observations" };

export type Scenario = {
  /** Lower-case kebab identifier, unique across all modules. */
  id: string;
  title: string;
  intent: string;
  stages: Stage[];
  /** Profiles the scenario is valid in. Default: both. Leave out "deployed" when the journey needs the local simulation. */
  profiles?: CampaignProfile[];
  /**
   * Local simulation only: offer actions, by action identifier, whose simulated secondary confirmation is late or
   * missing while the others are confirmed. The actor never chooses this, and a deployed environment ignores it.
   */
  simulatedConfirmationFaults?: Record<string, "late" | "missing">;
  /** Present when the scenario performs the journey of one approved oracle contract. */
  contract?: ContractBinding;
  /** Present when the scenario is a whole synthetic tender that feeds the KPI export. */
  tender?: TenderBinding;
  /** Declared control runs; only for a scenario bound to a contract. */
  controls?: ControlRun[];
};

/** What a scenario module in ./scenarios/ exports. */
/** AGENTS_OFF_SCENARIOS are the agents-off arm of the comparison; they run only when selected explicitly. */
export type ScenarioModule = { SCENARIOS: Scenario[]; AGENTS_OFF_SCENARIOS?: Scenario[]; OPERATIONS?: Operation[] };

export class StepUnavailable extends Error {}

/** Use in scripted step arguments for values that come from an earlier result; a missing value ends the stage as incomplete. */
export function need<T>(value: T | undefined | null, what: string): T {
  if (value === undefined || value === null || value === "") throw new StepUnavailable(`${what} is not available from the earlier steps`);
  return value;
}

/** The closing sentence of every goal, so a model-driven actor can stop or say that it is stuck. */
export const DONE = " Say when you have finished, or report that you are blocked if the system does not let you continue.";

/**
 * The uniform rule for a blocking scope (and any other "one or several" evidence): exactly one item is reported as
 * that item, several as a list, none as unavailable.
 */
export function oneOrList<T>(items: T[] | undefined | null): T | T[] | undefined {
  if (!items || items.length === 0) return undefined;
  return items.length === 1 ? items[0] : items;
}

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
