import { readdirSync } from "node:fs";
import { OPERATIONS, registerOperations } from "./operations.ts";
import type { Scenario, ScenarioModule } from "./scenario.ts";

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
  for (const item of scenario.contract?.observations ?? []) {
    if (item.afterStage && !scenario.stages.some((stage) => stage.id === item.afterStage)) problems.push(`${scenario.id}: observation checkpoint names unknown stage ${item.afterStage}`);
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
