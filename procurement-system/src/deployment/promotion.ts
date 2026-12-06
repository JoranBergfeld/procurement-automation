export const PROMOTION_ORDER = ["test", "qualification", "prod-sim"] as const;
export type EnvironmentName = (typeof PROMOTION_ORDER)[number];

export const SOURCE_REPOSITORY = "JoranBergfeld/procurement-automation";
// Only the promotion workflow's own build job may sign a promotable image; no other workflow's attestation is accepted.
export const PROMOTION_SIGNER_WORKFLOW = `${SOURCE_REPOSITORY}/.github/workflows/attested-promotion.yml`;
export const SPDX_PREDICATE = "https://spdx.dev/Document/v2.3";

export type CommandResult = { exitCode: number; stdout: string; stderr: string };
// `env` adds variables for that command only.
export type CommandRunner = (command: string, args: string[], env?: Record<string, string>) => Promise<CommandResult>;

// The release stage runs as id-procurement-<env>-release and touches only the release scope, which holds nothing that
// can reach Azure SQL. The data stage runs as the owner-gated data custodian and owns the <release>-data scope: SQL,
// the SQL-capable identities, the officer workspaces and the storage jobs.
export const PROMOTION_STAGES = ["release", "data"] as const;
export type PromotionStage = (typeof PROMOTION_STAGES)[number];
// The split sits behind PROCUREMENT_SQL_IDENTITY_SPLIT, off by default: disabled keeps the single-stage promotion in
// which the release identity provisions everything, SQL included; enabled runs the release and data stages above. An
// environment is switched only after its owner cut-over (#192). See docs/decisions/ci-sql-identity-separation.md.
export const SQL_IDENTITY_SPLIT_MODES = ["disabled", "enabled"] as const;
export type SqlIdentitySplit = (typeof SQL_IDENTITY_SPLIT_MODES)[number];
export const DATA_TEMPLATE_PARAMETERS = "infrastructure/data.bicepparam";
export const dataResourceGroup = (releaseResourceGroup: string) => `${releaseResourceGroup}-data`;

export type PromotionRecord = {
  recorded_by: "promotion-pipeline";
  environment: EnvironmentName;
  step: "attestation-verification" | "provision" | "storage-bootstrap" | "schema-migration" | "storage-grants" | "datastore-probe" | "private-journey";
  outcome: string;
  image: string;
  at: string;
  details?: Record<string, unknown>;
};

export type PromotionInput = {
  image: string;
  agentVersion: string;
  subscriptionId: string;
  environments: string[];
  runner: CommandRunner;
  clock: () => string;
  record: (record: PromotionRecord) => void | Promise<void>;
  signerWorkflow?: string;
  journeyPollAttempts?: number;
  sleep?: (ms: number) => Promise<void>;
  sqlIdentitySplit?: SqlIdentitySplit;
  // Split only: the stages to run, both by default.
  stages?: PromotionStage[];
  // Split only: release resource group, required when the data stage runs without the release stage (a separate workflow job).
  releaseResourceGroup?: string;
};
const DIGEST_REFERENCE = /^(?<registry>[a-z0-9.-]+(?::\d+)?)\/(?<repository>[a-z0-9._/-]+)@(?<digest>sha256:[0-9a-f]{64})$/;

export function parseImageReference(reference: string) {
  const match = DIGEST_REFERENCE.exec(reference);
  if (!match?.groups) throw new Error(`Image must be referenced by registry/repository@sha256 digest only, without a tag: ${reference}`);
  const { registry, repository, digest } = match.groups;
  return { registry, repository, digest, reference };
}

export function assertPromotionOrder(environments: string[]): EnvironmentName[] {
  let previous = -1;
  for (const environment of environments) {
    const index = PROMOTION_ORDER.indexOf(environment as EnvironmentName);
    if (index <= previous) throw new Error(`Environments must follow the promotion order ${PROMOTION_ORDER.join(" -> ")}: ${environments.join(", ")}`);
    previous = index;
  }
  if (environments.length === 0) throw new Error("At least one environment must follow the promotion order");
  return environments as EnvironmentName[];
}

async function run(runner: CommandRunner, command: string, args: string[], env?: Record<string, string>) {
  const result = await (env ? runner(command, args, env) : runner(command, args));
  return { ...result, ok: result.exitCode === 0 };
}

async function must(runner: CommandRunner, command: string, args: string[]) {
  const result = await run(runner, command, args);
  if (!result.ok) throw new Error(`${command} ${args.slice(0, 3).join(" ")} failed: ${result.stderr.trim()}`);
  return result;
}

export async function promote(input: PromotionInput) {
  const environments = assertPromotionOrder(input.environments);
  const image = parseImageReference(input.image).reference;
  const sleep = input.sleep ?? ((ms: number) => new Promise((r) => setTimeout(r, ms)));
  const attempts = input.journeyPollAttempts ?? 60;
  const completed: EnvironmentName[] = [];
  const split = input.sqlIdentitySplit ?? "disabled";
  if (!SQL_IDENTITY_SPLIT_MODES.includes(split)) throw new Error(`The SQL identity split must be one of ${SQL_IDENTITY_SPLIT_MODES.join(", ")}`);
  if (split === "disabled" && (input.stages || input.releaseResourceGroup)) throw new Error("Stages and a release resource group apply only when the SQL identity split is enabled");
  const stages = input.stages ?? [...PROMOTION_STAGES];
  if (stages.length === 0 || stages.some((stage) => !PROMOTION_STAGES.includes(stage))) throw new Error(`Stages must be drawn from ${PROMOTION_STAGES.join(", ")}`);
  if (input.releaseResourceGroup && environments.length !== 1) throw new Error("An explicit release resource group applies to exactly one environment");
  const note = (environment: EnvironmentName, step: PromotionRecord["step"], outcome: string, details?: Record<string, unknown>) =>
    input.record({ recorded_by: "promotion-pipeline", environment, step, outcome, image, at: input.clock(), ...(details ? { details } : {}) });

  for (const environment of environments) {
    const verifyArgs = ["attestation", "verify", `oci://${image}`, "--repo", SOURCE_REPOSITORY, "--deny-self-hosted-runners", "--format", "json"];
    if (input.signerWorkflow) verifyArgs.push("--signer-workflow", input.signerWorkflow);
    const provenance = await run(input.runner, "gh", verifyArgs);
    const sbom = await run(input.runner, "gh", [...verifyArgs, "--predicate-type", SPDX_PREDICATE]);
    const verification = { provenance: provenance.ok ? "verified" : "failed", spdx_sbom: sbom.ok ? "verified" : "failed" };
    if (!provenance.ok || !sbom.ok) {
      await note(environment, "attestation-verification", "verification-failed", verification);
      return { status: "stopped" as const, stopped_at: environment, completed };
    }
    await note(environment, "attestation-verification", "verified", verification);

    const stopped = { status: "stopped" as const, stopped_at: environment, completed };
    const values: Record<string, string> = {};
    const scopes = { release: input.releaseResourceGroup ?? "", data: "" };
    const runJobs = async (scope: keyof typeof scopes | undefined, jobs: { name: string; step: PromotionRecord["step"] }[]) => {
      const target = ["--resource-group", scope ? scopes[scope] : values.AZURE_RESOURCE_GROUP, "--subscription", input.subscriptionId];
      for (const job of jobs) {
        if (!job.name) throw new Error(`Provisioning did not export the ${job.step} job name`);
        const started = JSON.parse((await must(input.runner, "az", ["containerapp", "job", "start", "--name", job.name, ...target, "--output", "json"])).stdout);
        let status = "Unknown";
        for (let attempt = 0; attempt < attempts; attempt++) {
          const execution = JSON.parse((await must(input.runner, "az", [
            "containerapp", "job", "execution", "show", "--name", job.name, "--job-execution-name", started.name, ...target, "--output", "json",
          ])).stdout);
          status = execution.properties?.status ?? "Unknown";
          if (!["Running", "Processing", "Unknown"].includes(status)) break;
          await sleep(10_000);
        }
        await note(environment, job.step, status, { job: job.name, execution: started.name, ...(scope ? { scope } : {}) });
        if (status !== "Succeeded") return false;
      }
      return true;
    };
    const checkImage = async (scope: PromotionStage, phase: string | undefined, releaseImage: string | undefined) => {
      if (releaseImage !== image) {
        await note(environment, "provision", "release-image-mismatch", { scope, ...(phase ? { phase } : {}), release_image: releaseImage ?? null });
        return false;
      }
      await note(environment, "provision", "succeeded", { scope, ...(phase ? { phase } : {}), release_image: releaseImage });
      return true;
    };

    const setReleaseValues = async () => {
      for (const [name, value] of [
        ["AZURE_SUBSCRIPTION_ID", input.subscriptionId],
        ["PROCUREMENT_IMAGE_REFERENCE", image],
        ["PROCUREMENT_AGENT_VERSION", input.agentVersion],
        ["PROCUREMENT_SQL_IDENTITY_SPLIT", split],
      ]) await must(input.runner, "azd", ["env", "set", name, value, "-e", environment]);
    };

    if (split === "disabled") {
      // Single-stage: the release identity provisions SQL too. The datastore phase updates everything except the
      // application revision and journey job, so the schema is migrated before any revision of this release exists.
      await setReleaseValues();
      const provisionPhase = async (phase: "datastore" | "application") => {
        await must(input.runner, "azd", ["env", "set", "PROCUREMENT_DEPLOYMENT_PHASE", phase, "-e", environment]);
        const provision = await run(input.runner, "azd", ["provision", "-e", environment, "--no-prompt"]);
        if (!provision.ok) {
          await note(environment, "provision", "failed", { phase, stderr: provision.stderr.slice(-2000) });
          return false;
        }
        Object.assign(values, JSON.parse((await must(input.runner, "azd", ["env", "get-values", "-e", environment, "--output", "json"])).stdout));
        if (values.RELEASE_IMAGE !== image) {
          await note(environment, "provision", "release-image-mismatch", { phase, release_image: values.RELEASE_IMAGE ?? null });
          return false;
        }
        await note(environment, "provision", "succeeded", { phase, release_image: values.RELEASE_IMAGE });
        return true;
      };
      if (!(await provisionPhase("datastore"))) return stopped;
      if (!(await runJobs(undefined, [
        { name: values.SQL_BOOTSTRAP_JOB_NAME, step: "storage-bootstrap" },
        { name: values.SQL_MIGRATION_JOB_NAME, step: "schema-migration" },
        // Bootstrap grants only on tables that exist, so it reruns once the migration has created this release's tables.
        { name: values.SQL_BOOTSTRAP_JOB_NAME, step: "storage-grants" },
      ]))) return stopped;
      if (!(await provisionPhase("application"))) return stopped;
      if (!(await runJobs(undefined, [
        { name: values.SQL_RUNTIME_PROBE_JOB_NAME, step: "datastore-probe" },
        { name: values.SQL_MIGRATION_PROBE_JOB_NAME, step: "datastore-probe" },
        { name: values.JOURNEY_JOB_NAME, step: "private-journey" },
      ]))) return stopped;
      completed.push(environment);
      continue;
    }

    if (stages.includes("release")) {
      await setReleaseValues();
      const provision = await run(input.runner, "azd", ["provision", "-e", environment, "--no-prompt"]);
      if (!provision.ok) {
        await note(environment, "provision", "failed", { scope: "release", stderr: provision.stderr.slice(-2000) });
        return stopped;
      }
      Object.assign(values, JSON.parse((await must(input.runner, "azd", ["env", "get-values", "-e", environment, "--output", "json"])).stdout));
      if (!(await checkImage("release", undefined, values.RELEASE_IMAGE))) return stopped;
      scopes.release = values.AZURE_RESOURCE_GROUP;
    }

    if (stages.includes("data")) {
      if (!scopes.release) throw new Error("The data stage needs the release resource group");
      scopes.data = dataResourceGroup(scopes.release);
      // The datastore phase deploys SQL, its identities and the storage jobs, so the schema is migrated (with its
      // replication wait) before any officer-workspace revision of this release exists.
      const deployPhase = async (phase: "datastore" | "application") => {
        const deployment = await run(input.runner, "az", [
          "deployment", "group", "create", "--resource-group", scopes.data, "--subscription", input.subscriptionId,
          "--name", `procurement-${environment}-data-${phase}`, "--parameters", DATA_TEMPLATE_PARAMETERS, "--output", "json",
        ], {
          AZURE_ENV_NAME: environment,
          PROCUREMENT_RELEASE_RESOURCE_GROUP: scopes.release,
          PROCUREMENT_DEPLOYMENT_PHASE: phase,
          PROCUREMENT_IMAGE_REFERENCE: image,
          PROCUREMENT_AGENT_VERSION: input.agentVersion,
        });
        if (!deployment.ok) {
          await note(environment, "provision", "failed", { scope: "data", phase, stderr: deployment.stderr.slice(-2000) });
          return false;
        }
        const outputs = JSON.parse(deployment.stdout).properties?.outputs ?? {};
        for (const [name, output] of Object.entries(outputs)) values[name] = String((output as { value: unknown }).value ?? "");
        return checkImage("data", phase, values.RELEASE_IMAGE);
      };
      if (!(await deployPhase("datastore"))) return stopped;
      if (!(await runJobs("data", [
        { name: values.SQL_BOOTSTRAP_JOB_NAME, step: "storage-bootstrap" },
        { name: values.SQL_MIGRATION_JOB_NAME, step: "schema-migration" },
        // Bootstrap grants only on tables that exist, so it reruns once the migration has created this release's tables.
        { name: values.SQL_BOOTSTRAP_JOB_NAME, step: "storage-grants" },
      ]))) return stopped;
      if (!(await deployPhase("application"))) return stopped;
      if (!(await runJobs("data", [
        { name: values.SQL_RUNTIME_PROBE_JOB_NAME, step: "datastore-probe" },
        { name: values.SQL_MIGRATION_PROBE_JOB_NAME, step: "datastore-probe" },
      ]))) return stopped;
      // The journey job lives in the release scope and runs as the journey identity, which has no SQL access.
      if (!(await runJobs("release", [{ name: values.JOURNEY_JOB_NAME, step: "private-journey" }]))) return stopped;
    }
    completed.push(environment);
  }
  return { status: "promoted" as const, completed };
}
