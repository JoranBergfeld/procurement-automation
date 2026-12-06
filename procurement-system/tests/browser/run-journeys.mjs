// Runs the bilingual keyboard journeys outside the test runner and keeps the evidence.
//   node tests/browser/run-journeys.mjs --mode scripted --evidence-dir <directory>
//   node tests/browser/run-journeys.mjs --mode model-driven --evidence-dir <directory>
// A model-driven run needs the campaign's model settings (CAMPAIGN_MODEL_ENDPOINT, CAMPAIGN_MODEL_DEPLOYMENT,
// CAMPAIGN_MODEL_NAME, CAMPAIGN_MODEL_VERSION) and an Entra sign-in; without them it is recorded as incomplete.
// Where those are not set it uses the product's Foundry deployment (FOUNDRY_OPENAI_ENDPOINT, FOUNDRY_MODEL_*), the
// same mapping the campaign's ci-local profile uses.
// The command exits 0 whenever it has kept its evidence, including when a participant did not finish: the scenario
// oracle decides the verdicts. It exits 2 when it could not run. Pass --strict to exit 1 unless every run completed.
import { parseArgs } from "node:util";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createModelFromEnv } from "../../src/campaign/model.ts";
import { findBrowser } from "./harness.mjs";
import { runJourneys } from "./journeys.mjs";

const { values } = parseArgs({ options: {
  mode: { type: "string", default: "scripted" }, "evidence-dir": { type: "string" }, "max-turns": { type: "string", default: "80" },
  strict: { type: "boolean", default: false },
} });
if (!["scripted", "model-driven"].includes(values.mode) || !values["evidence-dir"]) {
  process.stderr.write("Usage: node tests/browser/run-journeys.mjs --mode scripted|model-driven --evidence-dir <directory> [--max-turns <n>]\n");
  process.exit(2);
}
const executable = findBrowser();
const env = process.env;
const model = values.mode === "model-driven" ? createModelFromEnv({
  ...env,
  CAMPAIGN_MODEL_ENDPOINT: env.CAMPAIGN_MODEL_ENDPOINT ?? env.FOUNDRY_OPENAI_ENDPOINT,
  CAMPAIGN_MODEL_DEPLOYMENT: env.CAMPAIGN_MODEL_DEPLOYMENT ?? env.FOUNDRY_MODEL_DEPLOYMENT,
  CAMPAIGN_MODEL_NAME: env.CAMPAIGN_MODEL_NAME ?? env.FOUNDRY_MODEL_NAME,
  CAMPAIGN_MODEL_VERSION: env.CAMPAIGN_MODEL_VERSION ?? env.FOUNDRY_MODEL_VERSION,
}) : null;
if (!executable && (values.mode === "scripted" || model)) {
  process.stderr.write("No Chromium-based browser found; set CHROME_PATH\n");
  process.exit(2);
}
const evidence = await runJourneys({
  root: resolve(dirname(fileURLToPath(import.meta.url)), "../.."), executable, mode: values.mode, model,
  evidenceDir: resolve(values["evidence-dir"]), maxTurns: Number(values["max-turns"]),
});
for (const journey of evidence.journeys) {
  process.stdout.write(`${journey.role}/${journey.language}: ${journey.status}${journey.reason ? ` (${journey.reason})` : ""}; audit record matches: ${journey.record_matches}\n`);
}
for (const [id, { observations, run }] of Object.entries(evidence.observation_files)) {
  const unavailable = observations.observations.filter((item) => !item.available).map((item) => item.evidence);
  process.stdout.write(`${id} ${values.mode}: run ${run.status}; unavailable observations: ${unavailable.join(", ") || "none"}\n`);
}
process.stdout.write(`Findings: ${evidence.findings.length}. The scenario oracle judges the observation files; this command does not.\n`);
process.exitCode = values.strict && !Object.values(evidence.observation_files).every(({ run }) => run.status === "completed") ? 1 : 0;
