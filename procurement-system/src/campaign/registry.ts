import { readdirSync } from "node:fs";
import { OPERATIONS, registerOperations } from "./operations.ts";
import type { Scenario, ScenarioModule } from "./scenario.ts";
import { SDK_STAGE_OPERATIONS } from "./sdk-actor.ts";

// Every module in ./scenarios/ is loaded automatically, so scenario authors never edit a shared list.
const directory = new URL("./scenarios/", import.meta.url);
const loaded: Scenario[] = [];
for (const file of readdirSync(directory).filter((name) => name.endsWith(".ts")).sort()) {
  const module = await import(new URL(file, directory).href) as ScenarioModule;
  if (!Array.isArray(module.SCENARIOS)) throw new Error(`Scenario module ${file} must export SCENARIOS`);
  registerOperations(module.OPERATIONS ?? [], file);
  loaded.push(...module.SCENARIOS);
}

const problems: string[] = [];
const seen = new Set<string>();
for (const scenario of loaded) {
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
  const observers = new Set(scenario.contract?.observations.map((item) => item.identity));
  for (const stage of scenario.stages) {
    if (observers.has(stage.actor.identity)) problems.push(`${scenario.id}: ${stage.actor.identity} both acts and observes`);
  }
}
if (problems.length) throw new Error(`Invalid campaign scenarios:\n${problems.join("\n")}`);

export const SCENARIOS: Scenario[] = loaded;
export const TENDER_SCENARIOS: Scenario[] = loaded.filter((scenario) => scenario.tender);
export const CONTRACT_SCENARIOS: Scenario[] = loaded.filter((scenario) => scenario.contract);
export const scenarioById = (id: string): Scenario | undefined => loaded.find((scenario) => scenario.id === id);
