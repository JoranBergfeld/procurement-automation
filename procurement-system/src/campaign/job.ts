// Campaign entry point. In Azure it runs as a private Container Apps job inside the environment's network under the
// journey identity; locally it runs against a loopback server. It prints one content-free JSON line: statuses,
// counts, hashes and evidence references, never page, offer or model content.
import { DirectoryEvidenceStore, type EvidenceStore } from "./evidence.ts";
import { OciEvidenceStore } from "./oci.ts";
import { createModelFromEnv, registryTokenProvider } from "./model.ts";
import { CONTRACT_SCENARIOS, SCENARIOS, TENDER_SCENARIOS, scenarioById } from "./registry.ts";
import { runCampaign } from "./runner.ts";
import type { Mode } from "./actors.ts";
import type { Scenario } from "./scenario.ts";

const env = process.env;

function finish(status: string, details: Record<string, unknown>): void {
  console.log(JSON.stringify({ status, at: new Date().toISOString(), synthetic_only: true, ...details }));
  // A zero exit means the campaign ran and its evidence is preserved. It is not a pass; the oracle judges the evidence.
  process.exitCode = status === "infrastructure-failure" || status === "failed" ? 1 : 0;
}

function selectScenarios(value: string): Scenario[] {
  if (value === "all") return SCENARIOS;
  if (value === "tenders") return TENDER_SCENARIOS;
  if (value === "contracts") return CONTRACT_SCENARIOS;
  return value.split(",").map((id) => {
    const scenario = scenarioById(id.trim());
    if (!scenario) throw new Error(`Unknown scenario ${id.trim()}`);
    return scenario;
  });
}

async function main() {
  const target = env.CAMPAIGN_TARGET_URL;
  if (!target) throw new Error("CAMPAIGN_TARGET_URL is required");
  const modes = (env.CAMPAIGN_MODES ?? "scripted,model-driven").split(",").map((mode) => mode.trim()) as Mode[];
  if (!modes.length || modes.some((mode) => mode !== "scripted" && mode !== "model-driven")) throw new Error("CAMPAIGN_MODES must list scripted and/or model-driven");
  const scenarios = selectScenarios(env.CAMPAIGN_SCENARIOS ?? "all");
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
    campaignId, environmentProfile: environment, release,
    applicationVersion: String(release?.agent_version ?? env.CAMPAIGN_APPLICATION_VERSION ?? "unversioned-local"),
    target: {
      target, accessKey: env.SYNTHETIC_ACCESS_KEY,
      ...(env.CAMPAIGN_SIMULATED_SECONDARY_CONFIRMATION ? { simulatedSecondaryConfirmation: env.CAMPAIGN_SIMULATED_SECONDARY_CONFIRMATION } : {}),
    },
    scenarios, modes, evidence, model: modes.includes("model-driven") ? createModelFromEnv(env) : null,
    maxTurns: Number(env.CAMPAIGN_MAX_TURNS ?? 24), log: (message) => console.error(message),
  });
  finish(summary.status, {
    campaign_id: summary.campaign_id, environment_profile: summary.environment_profile, application_version: summary.application_version,
    job_execution: execution ?? null, evidence_store: summary.evidence_store, evidence_artifact: summary.evidence_artifact,
    not_a_pass: summary.not_a_pass,
    runs: summary.runs.map((run: any) => ({ scenario_id: run.scenario_id, mode: run.mode, status: run.status, stages: run.stages })),
  });
}

main().catch((error: Error) => finish("failed", { reason: error.message }));
