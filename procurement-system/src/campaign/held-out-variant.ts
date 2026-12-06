// Runs one variant of a public contract scenario for the oracle's held-out lane. A variant names a base scenario and
// replaces the scripted steps of some of its stages with other inputs. Everything else comes from the base scenario
// as it is registered: its actors, its operations and its read-only observation definitions. The variant document
// carries journey inputs only; contracts, checks and expected values stay with the oracle and never reach this code.
//
//   node src/campaign/held-out-variant.ts <variant.json> <evidence-dir>      (CAMPAIGN_TARGET_URL names the product)
//
// It prints one content-free JSON line. Local simulation only; nothing here judges an outcome.
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { DirectoryEvidenceStore } from "./evidence.ts";
import { operation } from "./operations.ts";
import { scenarioById } from "./registry.ts";
import { runCampaign } from "./runner.ts";
import { need, type Memory, type Scenario, type ScriptedStep } from "./scenario.ts";

type VariantArgument = string | { $from: string };
export type VariantDocument = {
  format: "held-out-variant/v1";
  /** Identifier of a registered scenario that is bound to a contract. */
  base_scenario: string;
  /** Replacement steps per stage of the base scenario. Stages not named keep the base scenario's steps. */
  stages: Record<string, { steps: { operation: string; args: Record<string, VariantArgument> }[] }>;
};

const CAMPAIGN = "HELDOUT1";
const SCENARIO = "held-out-variant";

// "operation.field.sub" reads the latest result of an earlier operation in the same stage.
function fromEarlier(path: string, memory: Memory): string {
  let value: any = memory;
  for (const key of path.split(".")) value = value === null || typeof value !== "object" ? undefined : value[key];
  return String(need(value, `The value ${path}`));
}

/** The base scenario with the variant's steps. Throws when the variant asks for anything the base scenario does not define. */
export function deriveScenario(base: Scenario | undefined, variant: VariantDocument): Scenario {
  const invalid = (reason: string) => new Error(`Invalid variant: ${reason}`);
  if (!variant || variant.format !== "held-out-variant/v1") throw invalid("unknown format");
  if (!base || !base.contract) throw invalid("the base scenario is unknown or is not bound to a contract");
  if (!variant.stages || typeof variant.stages !== "object") throw invalid("stages are missing");
  for (const id of Object.keys(variant.stages)) {
    if (!base.stages.some((stage) => stage.id === id)) throw invalid(`unknown stage ${id}`);
  }
  const stages = base.stages.map((stage) => {
    const replacement = variant.stages[stage.id];
    if (!replacement) return stage;
    if (!Array.isArray(replacement.steps)) throw invalid(`stage ${stage.id} has no steps`);
    const steps: ScriptedStep[] = replacement.steps.map((step) => {
      const found = operation(step?.operation);
      if (!found) throw invalid(`unknown operation ${step?.operation}`);
      if (found.role !== stage.actor.role) throw invalid(`${step.operation} is not an operation of ${stage.actor.role}`);
      const args = Object.entries(step.args ?? {});
      for (const [name, value] of args) {
        const reference = typeof value === "object" && value !== null && typeof value.$from === "string" && Object.keys(value).length === 1;
        if (typeof value !== "string" && !reference) throw invalid(`argument ${name} of ${step.operation} must be text or a reference to an earlier result`);
      }
      return { operation: step.operation,
        args: (memory: Memory) => Object.fromEntries(args.map(([name, value]) => [name, typeof value === "string" ? value : fromEarlier(value.$from, memory)])) };
    });
    return { ...stage, steps };
  });
  return { ...base, id: SCENARIO, title: `Variant of ${base.id}`, stages, tender: undefined };
}

/** Runs the variant once, scripted, in its own fresh tender workspace, and returns what the base scenario's observers saw. */
export async function runVariant(variant: VariantDocument, options: { target: string; evidenceDir: string; accessKey?: string }) {
  const scenario = deriveScenario(scenarioById(variant?.base_scenario), variant);
  const summary = await runCampaign({
    campaignId: CAMPAIGN, profile: "ci-local", environmentProfile: "held-out-loopback", release: null,
    applicationVersion: process.env.CAMPAIGN_APPLICATION_VERSION ?? "unversioned-local",
    target: { target: options.target, accessKey: options.accessKey, simulatedSecondaryConfirmation: "positive" },
    scenarios: [scenario], modes: ["scripted"], evidence: new DirectoryEvidenceStore(options.evidenceDir), model: null,
  });
  const run = summary.runs[0];
  const directory = join(options.evidenceDir, "campaigns", CAMPAIGN, "tenders", SCENARIO, "scripted");
  let observations: unknown[] = [];
  try { observations = JSON.parse(await readFile(join(directory, "oracle-observations.json"), "utf8")).observations; } catch { /* no observations were preserved */ }
  return { status: run.status as string, reason: (run.reason ?? null) as string | null, contract_id: scenario.contract!.id, observations };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [file, evidenceDir] = process.argv.slice(2);
  const target = process.env.CAMPAIGN_TARGET_URL;
  if (!file || !evidenceDir || !target) throw new Error("Usage: CAMPAIGN_TARGET_URL=<url> node src/campaign/held-out-variant.ts <variant.json> <evidence-dir>");
  const result = await runVariant(JSON.parse(await readFile(file, "utf8")), { target, evidenceDir, accessKey: process.env.SYNTHETIC_ACCESS_KEY });
  console.log(JSON.stringify({ status: result.status, observations: result.observations.length, synthetic_only: true }));
}
