// Campaign entry point. In Azure it runs as a private Container Apps job inside the environment's network under the
// journey identity; locally it runs against a loopback server. It prints one content-free JSON line: statuses,
// counts, hashes and evidence references, never page, offer or model content.
import { DirectoryEvidenceStore, type EvidenceStore } from "./evidence.ts";
import { OciEvidenceStore } from "./oci.ts";
import { createModelFromEnv, registryTokenProvider } from "./model.ts";
import { AGENTS_OFF_TENDER_SCENARIOS, COMPARISON_SCENARIOS, CONTRACT_SCENARIOS, SCENARIOS, TENDER_SCENARIOS, scenarioById } from "./registry.ts";
import { runCampaign } from "./runner.ts";
import type { Mode } from "./actors.ts";
import type { Scenario } from "./scenario.ts";

const env = process.env;

function finish(status: string, details: Record<string, unknown>): void {
  console.log(JSON.stringify({ status, at: new Date().toISOString(), synthetic_only: true, ...details }));
  // A zero exit means the campaign ran and its evidence is preserved. It is not a pass; the oracle judges the evidence.
  process.exitCode = status === "infrastructure-failure" || status === "failed" ? 1 : 0;
}

type Profile = "ci-local" | "deployed" | "developer-local";

// ci-local judges every contract scenario under the labelled local simulation; deployed runs the varied tenders
// and every contract scenario that is valid against a deployed environment.
function selectScenarios(value: string | undefined, profile: Profile): Scenario[] {
  const valid = (scenario: Scenario) => profile === "developer-local" || (scenario.profiles ?? ["ci-local", "deployed"]).includes(profile);
  const chosen = value ?? (profile === "ci-local" ? "contracts" : "all");
  if (chosen === "all") return SCENARIOS.filter(valid);
  if (chosen === "tenders") return TENDER_SCENARIOS.filter(valid);
  if (chosen === "contracts") return CONTRACT_SCENARIOS.filter(valid);
  if (chosen === "agents-off") return AGENTS_OFF_TENDER_SCENARIOS.filter(valid);
  if (chosen === "comparison") return COMPARISON_SCENARIOS.filter(valid);
  // A comma-separated list of scenario ids; an entry ending in * selects every valid scenario with that prefix.
  const selected = new Map<string, Scenario>();
  for (const entry of chosen.split(",").map((item) => item.trim()).filter(Boolean)) {
    if (entry.endsWith("*")) {
      const matches = SCENARIOS.filter((scenario) => scenario.id.startsWith(entry.slice(0, -1)) && valid(scenario));
      if (!matches.length) throw new Error(`No scenario matches ${entry} in the ${profile} profile`);
      for (const scenario of matches) selected.set(scenario.id, scenario);
      continue;
    }
    const scenario = scenarioById(entry);
    if (!scenario) throw new Error(`Unknown scenario ${entry}`);
    if (!valid(scenario)) throw new Error(`Scenario ${scenario.id} is not valid in the ${profile} profile`);
    selected.set(scenario.id, scenario);
  }
  return [...selected.values()];
}

async function main() {
  const target = env.CAMPAIGN_TARGET_URL;
  if (!target) throw new Error("CAMPAIGN_TARGET_URL is required");
  const modes = (env.CAMPAIGN_MODES ?? "scripted,model-driven").split(",").map((mode) => mode.trim()) as Mode[];
  if (!modes.length || modes.some((mode) => mode !== "scripted" && mode !== "model-driven")) throw new Error("CAMPAIGN_MODES must list scripted and/or model-driven");
  const profile = (env.CAMPAIGN_PROFILE ?? "developer-local") as Profile;
  if (!["ci-local", "deployed", "developer-local"].includes(profile)) throw new Error("CAMPAIGN_PROFILE must be ci-local, deployed or developer-local");
  if (profile === "deployed" && env.CAMPAIGN_SIMULATED_SECONDARY_CONFIRMATION) throw new Error("The deployed profile never uses the local confirmation simulation");
  const scenarios = selectScenarios(env.CAMPAIGN_SCENARIOS, profile);
  const execution = env.CONTAINER_APP_JOB_EXECUTION_NAME;
  const stamp = new Date().toISOString().replace(/[-:TZ.]/g, "").slice(2, 14);
  const campaignId = env.CAMPAIGN_ID ?? `C${stamp}`;
  const environment = env.CAMPAIGN_ENVIRONMENT ?? "local-loopback";

  let release: Record<string, unknown> | null = null;
  if (env.EXPECTED_RELEASE_IMAGE) {
    const deadline = Date.now() + Number(env.CAMPAIGN_WARMUP_SECONDS ?? 180) * 1000;
    for (;;) {
      try {
        const response = await fetch(new URL("/deployment/release", target), {
          headers: { "x-synthetic-access-key": env.SYNTHETIC_ACCESS_KEY ?? "" }, signal: AbortSignal.timeout(15_000),
        });
        if (response.status === 200) { release = await response.json() as Record<string, unknown>; break; }
        if (![502, 503, 504].includes(response.status) || Date.now() >= deadline) throw new Error(`release endpoint returned ${response.status}`);
      } catch (error) {
        if (Date.now() >= deadline) throw error;
      }
      await new Promise((resolve) => setTimeout(resolve, 1_000));
    }
    if (release.image !== env.EXPECTED_RELEASE_IMAGE || release.synthetic_only !== true) {
      return finish("failed", { reason: "running release does not match the expected synthetic release" });
    }
  }

  let evidence: EvidenceStore;
  if (env.CAMPAIGN_EVIDENCE_REGISTRY) {
    evidence = new OciEvidenceStore({
      registry: env.CAMPAIGN_EVIDENCE_REGISTRY, repository: env.CAMPAIGN_EVIDENCE_REPOSITORY ?? `campaign-evidence/${environment}`,
      tag: env.CAMPAIGN_EVIDENCE_TAG ?? execution ?? campaignId.toLowerCase(),
      getAadToken: registryTokenProvider(env), tenantId: env.AZURE_TENANT_ID,
    });
  } else if (env.CAMPAIGN_EVIDENCE_DIR) {
    evidence = new DirectoryEvidenceStore(env.CAMPAIGN_EVIDENCE_DIR);
  } else {
    throw new Error("CAMPAIGN_EVIDENCE_REGISTRY or CAMPAIGN_EVIDENCE_DIR is required: a campaign without preserved evidence is not run");
  }

  const summary = await runCampaign({
    campaignId, profile, environmentProfile: environment, release,
    applicationVersion: String(release?.agent_version ?? env.CAMPAIGN_APPLICATION_VERSION ?? "unversioned-local"),
    target: {
      target, accessKey: env.SYNTHETIC_ACCESS_KEY,
      ...(env.CAMPAIGN_SIMULATED_SECONDARY_CONFIRMATION ? { simulatedSecondaryConfirmation: env.CAMPAIGN_SIMULATED_SECONDARY_CONFIRMATION } : {}),
    },
    scenarios, modes, evidence, model: modes.includes("model-driven") ? createModelFromEnv(env) : null,
    supplierAgentModel: env.CAMPAIGN_MODEL_ENDPOINT && env.CAMPAIGN_MODEL_DEPLOYMENT
      ? { endpoint: env.CAMPAIGN_MODEL_ENDPOINT, deployment: env.CAMPAIGN_MODEL_DEPLOYMENT, ...(env.CAMPAIGN_MODEL_API_VERSION ? { api_version: env.CAMPAIGN_MODEL_API_VERSION } : {}) } : null,
    maxTurns: Number(env.CAMPAIGN_MAX_TURNS ?? 24), log: (message) => console.error(message),
  });
  finish(summary.status, {
    campaign_id: summary.campaign_id, campaign_profile: profile, environment_profile: summary.environment_profile, application_version: summary.application_version,
    job_execution: execution ?? null, evidence_store: summary.evidence_store, evidence_artifact: summary.evidence_artifact,
    not_a_pass: summary.not_a_pass,
    runs: summary.runs.map((run: any) => ({ scenario_id: run.scenario_id, mode: run.mode, status: run.status, stages: run.stages })),
  });
}

main().catch((error: Error) => finish("failed", { reason: error.message }));
