export const PROMOTION_ORDER = ["test", "qualification", "prod-sim"] as const;
export type EnvironmentName = (typeof PROMOTION_ORDER)[number];

export const SOURCE_REPOSITORY = "JoranBergfeld/procurement-automation";
// Only the promotion workflow's own build job may sign a promotable image; no other workflow's attestation is accepted.
export const PROMOTION_SIGNER_WORKFLOW = `${SOURCE_REPOSITORY}/.github/workflows/attested-promotion.yml`;
export const SPDX_PREDICATE = "https://spdx.dev/Document/v2.3";

export type CommandResult = { exitCode: number; stdout: string; stderr: string };
export type CommandRunner = (command: string, args: string[]) => Promise<CommandResult>;

export type PromotionRecord = {
  recorded_by: "promotion-pipeline";
  environment: EnvironmentName;
  step: "attestation-verification" | "provision" | "storage-bootstrap" | "schema-migration" | "datastore-probe" | "private-journey";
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

async function run(runner: CommandRunner, command: string, args: string[]) {
  const result = await runner(command, args);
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

    for (const [name, value] of [
      ["AZURE_SUBSCRIPTION_ID", input.subscriptionId],
      ["PROCUREMENT_IMAGE_REFERENCE", image],
      ["PROCUREMENT_AGENT_VERSION", input.agentVersion],
    ]) await must(input.runner, "azd", ["env", "set", name, value, "-e", environment]);

    // The datastore phase updates everything except the application revision and journey job to the attested digest,
    // so the schema is migrated (with its replication wait) before any revision of this release exists.
    const values: Record<string, string> = {};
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
    const runJobs = async (jobs: { name: string; step: PromotionRecord["step"] }[]) => {
      const scope = ["--resource-group", values.AZURE_RESOURCE_GROUP, "--subscription", input.subscriptionId];
      for (const job of jobs) {
        if (!job.name) throw new Error(`Provisioning did not export the ${job.step} job name`);
        const started = JSON.parse((await must(input.runner, "az", ["containerapp", "job", "start", "--name", job.name, ...scope, "--output", "json"])).stdout);
        let status = "Unknown";
        for (let attempt = 0; attempt < attempts; attempt++) {
          const execution = JSON.parse((await must(input.runner, "az", [
            "containerapp", "job", "execution", "show", "--name", job.name, "--job-execution-name", started.name, ...scope, "--output", "json",
          ])).stdout);
          status = execution.properties?.status ?? "Unknown";
          if (!["Running", "Processing", "Unknown"].includes(status)) break;
          await sleep(10_000);
        }
        await note(environment, job.step, status, { job: job.name, execution: started.name });
        if (status !== "Succeeded") return false;
      }
      return true;
    };
    const stopped = { status: "stopped" as const, stopped_at: environment, completed };

    if (!(await provisionPhase("datastore"))) return stopped;
    if (!(await runJobs([
      { name: values.SQL_BOOTSTRAP_JOB_NAME, step: "storage-bootstrap" },
      { name: values.SQL_MIGRATION_JOB_NAME, step: "schema-migration" },
    ]))) return stopped;
    if (!(await provisionPhase("application"))) return stopped;
    if (!(await runJobs([
      { name: values.SQL_RUNTIME_PROBE_JOB_NAME, step: "datastore-probe" },
      { name: values.SQL_MIGRATION_PROBE_JOB_NAME, step: "datastore-probe" },
      { name: values.JOURNEY_JOB_NAME, step: "private-journey" },
    ]))) return stopped;
    completed.push(environment);
  }
  return { status: "promoted" as const, completed };
}
