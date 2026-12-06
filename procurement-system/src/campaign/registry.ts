import { readdirSync } from "node:fs";
import { OPERATIONS, registerOperations } from "./operations.ts";
import type { Scenario, ScenarioModule } from "./scenario.ts";
import { SDK_STAGE_OPERATIONS } from "./sdk-actor.ts";

// Every module in ./scenarios/ is loaded automatically, so scenario authors never edit a shared list.
const directory = new URL("./scenarios/", import.meta.url);
const loaded: Scenario[] = [];
const agentsOff: Scenario[] = [];
for (const file of readdirSync(directory).filter((name) => name.endsWith(".ts")).sort()) {
  const module = await import(new URL(file, directory).href) as ScenarioModule;
  if (!Array.isArray(module.SCENARIOS)) throw new Error(`Scenario module ${file} must export SCENARIOS`);
  registerOperations(module.OPERATIONS ?? [], file);
  loaded.push(...module.SCENARIOS);
  agentsOff.push(...module.AGENTS_OFF_SCENARIOS ?? []);
}

const problems: string[] = [];
const seen = new Set<string>();
for (const scenario of agentsOff) {
  if (scenario.tender?.profile.agentAssisted !== false) problems.push(`${scenario.id}: an agents-off scenario must be a tender whose profile is not agent-assisted`);
  if (scenario.stages.some((stage) => stage.actor.role === "supplier-agent" || stage.sdkAgent)) problems.push(`${scenario.id}: no agent may act in an agents-off scenario`);
}
for (const scenario of [...loaded, ...agentsOff]) {
  if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(scenario.id)) problems.push(`${scenario.id}: identifier must be lower-case kebab`);
  if (seen.has(scenario.id)) problems.push(`${scenario.id}: duplicate scenario identifier`);
  seen.add(scenario.id);
  for (const stage of scenario.stages) {
    for (const step of stage.steps) {
      const found = OPERATIONS.find((item) => item.name === step.operation);
      if (!found) problems.push(`${scenario.id}/${stage.id}: unknown operation ${step.operation}`);
      else if (found.role !== stage.actor.role) problems.push(`${scenario.id}/${stage.id}: ${step.operation} is not an operation of ${stage.actor.role}`);
    }
  }
  for (const stage of scenario.stages.filter((item) => item.sdkAgent)) {
    if (stage.actor.role !== "supplier-agent" || !stage.actor.organisation) problems.push(`${scenario.id}/${stage.id}: only a supplier agent of an organisation can run through the SDK`);
    for (const step of stage.steps) {
      if (!SDK_STAGE_OPERATIONS.includes(step.operation)) problems.push(`${scenario.id}/${stage.id}: the supplier SDK has no method for ${step.operation}`);
    }
  }
  for (const item of scenario.contract?.observations ?? []) {
    if (item.afterStage && !scenario.stages.some((stage) => stage.id === item.afterStage)) problems.push(`${scenario.id}: observation checkpoint names unknown stage ${item.afterStage}`);
    const declared = typeof item.derivation === "object" ? Object.entries(item.derivation) : item.derivation ? item.evidence.map((evidence): [string, string] => [evidence, item.derivation as string]) : [];
    for (const [evidence, derivation] of declared) {
      if (!item.evidence.includes(evidence)) problems.push(`${scenario.id}: derivation declared for ${evidence}, which the observation does not read`);
      if (derivation !== "field" && derivation !== "projection") problems.push(`${scenario.id}: derivation of ${evidence} must be field or projection`);
      if (derivation === "projection" && !item.read) problems.push(`${scenario.id}: ${evidence} is declared a projection but the observation has no read that computes it`);
    }
  }
  const controlIds = new Set<string>();
  for (const control of scenario.controls ?? []) {
    if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(control.id) || controlIds.has(control.id)) problems.push(`${scenario.id}: control identifiers must be unique lower-case kebab (${control.id})`);
    controlIds.add(control.id);
    if (!scenario.contract) problems.push(`${scenario.id}: only a contract scenario can declare control ${control.id}`);
    if (control.fault === "model-endpoint-unavailable" && control.mode !== "model-driven") problems.push(`${scenario.id}: control ${control.id} needs the model-driven mode`);
    if (control.fault === "stop-after-first-stage" && scenario.stages.length < 2) problems.push(`${scenario.id}: control ${control.id} needs a journey of at least two stages`);
    if (control.fault === "model-endpoint-unavailable" && scenario.stages[0]?.sdkAgent) problems.push(`${scenario.id}: control ${control.id} cannot fault a stage that runs through the supplier SDK`);
  }
  const observers = new Set(scenario.contract?.observations.map((item) => item.identity));
  for (const stage of scenario.stages) {
    if (observers.has(stage.actor.identity)) problems.push(`${scenario.id}: ${stage.actor.identity} both acts and observes`);
  }
}
if (problems.length) throw new Error(`Invalid campaign scenarios:\n${problems.join("\n")}`);

export const SCENARIOS: Scenario[] = loaded;
export const TENDER_SCENARIOS: Scenario[] = loaded.filter((scenario) => scenario.tender);
export const CONTRACT_SCENARIOS: Scenario[] = loaded.filter((scenario) => scenario.contract);
/** The agents-off arm. Kept out of SCENARIOS so default selections never change; run it with CAMPAIGN_SCENARIOS=agents-off or comparison. */
export const AGENTS_OFF_TENDER_SCENARIOS: Scenario[] = agentsOff;
/** Each agents-off scenario's assisted counterpart is its identifier without the -agents-off suffix. */
export const COMPARISON_SCENARIOS: Scenario[] = agentsOff.flatMap((scenario) => {
  const assisted = loaded.find((item) => `${item.id}-agents-off` === scenario.id);
  if (!assisted) throw new Error(`${scenario.id}: no assisted counterpart`);
  return [assisted, scenario];
});
export const scenarioById = (id: string): Scenario | undefined => [...loaded, ...agentsOff].find((scenario) => scenario.id === id);
