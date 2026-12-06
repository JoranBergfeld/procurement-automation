// Runs the campaign as the private Container Apps job of one promoted environment and retrieves its evidence.
// Used by the campaign workflow under that environment's OIDC identity. A finished job is not a pass: this only
// establishes that the job ran and that its evidence artifact was retrieved and matches its digest.
export type CommandResult = { exitCode: number; stdout: string; stderr: string };
export type CommandRunner = (command: string, args: string[]) => Promise<CommandResult>;

export const CAMPAIGN_ENVIRONMENTS = { test: "tst", qualification: "qual", "prod-sim": "psim" } as const;
export type CampaignEnvironment = keyof typeof CAMPAIGN_ENVIRONMENTS;

export type DeployedCampaignInput = {
  environment: string;
  subscriptionId: string;
  registry: string;
  output: string;
  resourceGroup?: string;
  jobName?: string;
  /** Optional scenario selection for this execution only (CAMPAIGN_SCENARIOS); the job's own definition is not changed. */
  scenarios?: string;
  /** Retrieve the evidence of this earlier execution of the environment's campaign job instead of starting a new one. */
  execution?: string;
  runner: CommandRunner;
  pull: (options: { registry: string; repository: string; reference: string; output: string }) => Promise<{ digest: string; files: string[] }>;
  sleep?: (ms: number) => Promise<void>;
  pollSeconds?: number;
  timeoutMinutes?: number;
  now?: () => number;
  log?: (message: string) => void;
};

export type DeployedCampaignResult = {
  status: "evidence-retrieved" | "job-not-started" | "job-timed-out" | "evidence-unavailable";
  environment: string; job: string; execution: string | null; job_status: string | null;
  /** False when the evidence of an earlier execution was retrieved and no job was started. */
  started_by_this_run: boolean;
  evidence: { registry: string; repository: string; tag: string; digest: string; files: number } | null;
  reason: string | null;
};

export function campaignJob(environment: string): { job: string; resourceGroup: string; repository: string } {
  if (!Object.hasOwn(CAMPAIGN_ENVIRONMENTS, environment)) throw new Error(`Not a synthetic promotion environment: ${environment}`);
  const abbreviation = CAMPAIGN_ENVIRONMENTS[environment as CampaignEnvironment];
  return { job: `job-procurement-${abbreviation}-pri-tenders`, resourceGroup: `rg-procurement-${environment}-synthetic`,
    repository: `campaign-evidence/${environment}` };
}

export async function runDeployedCampaign(input: DeployedCampaignInput): Promise<DeployedCampaignResult> {
  const legacy = campaignJob(input.environment);
  if ((input.jobName === undefined) !== (input.resourceGroup === undefined)) {
    throw new Error("Pass both campaign job name and resource group for a fresh deployment");
  }
  const job = input.jobName ?? legacy.job;
  const resourceGroup = input.resourceGroup ?? legacy.resourceGroup;
  const repository = legacy.repository;
  if (!/^[a-z](?!.*--)[a-z0-9-]{0,30}[a-z0-9]$/.test(job)) throw new Error("Invalid campaign job name");
  if (!/^[A-Za-z0-9_.()-]{1,89}[A-Za-z0-9_()-]$/.test(resourceGroup)) throw new Error("Invalid campaign resource group");
  const scope = ["--resource-group", resourceGroup, "--subscription", input.subscriptionId];
  const sleep = input.sleep ?? ((ms: number) => new Promise((resolve) => setTimeout(resolve, ms)));
  const now = input.now ?? Date.now;
  const result: DeployedCampaignResult = { status: "job-not-started", environment: input.environment, job, execution: null,
    job_status: null, started_by_this_run: !input.execution, evidence: null, reason: null };

  let started: CommandResult;
  if (input.execution) {
    // The tag of an evidence artifact is the execution name, and an execution name starts with its job's name.
    if (!input.execution.startsWith(`${job}-`) || !/^[a-z0-9-]{1,100}$/.test(input.execution)) return { ...result, reason: `${input.execution.slice(0, 80)} is not an execution of ${job}` };
    started = { exitCode: 0, stderr: "", stdout: JSON.stringify({ name: input.execution }) };
  } else if (input.scenarios) {
    if (!/^[a-z0-9*,-]{1,2000}$/.test(input.scenarios)) return { ...result, reason: "The scenario selection may contain only scenario ids, commas and a trailing *" };
    // One execution with one extra setting: start the job with its own container definition plus CAMPAIGN_SCENARIOS.
    const shown = await input.runner("az", ["containerapp", "job", "show", "--name", job, ...scope, "--output", "json"]);
    if (shown.exitCode !== 0) return { ...result, reason: `The campaign job could not be read: ${shown.stderr.trim().slice(-400)}` };
    const definition = JSON.parse(shown.stdout);
    const container = definition.properties?.template?.containers?.[0];
    if (!definition.id || !container) return { ...result, reason: "The campaign job has no container definition" };
    const env = [...(container.env ?? []).filter((item: { name: string }) => item.name !== "CAMPAIGN_SCENARIOS"), { name: "CAMPAIGN_SCENARIOS", value: input.scenarios }];
    started = await input.runner("az", ["rest", "--method", "post", "--url", `https://management.azure.com${definition.id}/start?api-version=2024-03-01`,
      "--body", JSON.stringify({ containers: [{ ...container, env }] }), "--output", "json"]);
  } else {
    started = await input.runner("az", ["containerapp", "job", "start", "--name", job, ...scope, "--output", "json"]);
  }
  if (started.exitCode !== 0) return { ...result, reason: `The campaign job could not be started: ${started.stderr.trim().slice(-400)}` };
  const execution = String(JSON.parse(started.stdout).name ?? "");
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(execution)) return { ...result, reason: "The job start did not return an execution name" };
  result.execution = execution;
  input.log?.(input.execution ? `retrieving the evidence of earlier execution ${execution}` : `started ${job} execution ${execution}`);

  const deadline = now() + (input.timeoutMinutes ?? 200) * 60_000;
  let status = "Unknown";
  for (;;) {
    const shown = await input.runner("az", ["containerapp", "job", "execution", "show", "--name", job, "--job-execution-name", execution, ...scope, "--output", "json"]);
    // A failed poll is retried until the deadline; it says nothing about the job.
    if (shown.exitCode === 0) status = JSON.parse(shown.stdout).properties?.status ?? "Unknown";
    if (!["Running", "Processing", "Unknown"].includes(status)) break;
    // An earlier execution is read once: this run does not wait for a job it did not start.
    if (input.execution) return { ...result, status: "evidence-unavailable", job_status: status, reason: `Execution ${execution} has not finished (${status}); its evidence is not retrieved` };
    if (now() >= deadline) return { ...result, status: "job-timed-out", job_status: status, reason: "The campaign job did not finish before the deadline" };
    await sleep((input.pollSeconds ?? 30) * 1000);
  }
  result.job_status = status;
  input.log?.(`execution ${execution} finished with ${status}`);

  // The job preserves evidence before it exits, including when journeys were incomplete, so retrieval is attempted
  // whatever the job's status. The evidence tag is the execution name.
  try {
    const pulled = await input.pull({ registry: input.registry, repository, reference: execution, output: input.output });
    return { ...result, status: "evidence-retrieved", reason: status === "Succeeded" ? null : `The job ended with ${status}; its preserved evidence was still retrieved`,
      evidence: { registry: input.registry, repository, tag: execution, digest: pulled.digest, files: pulled.files.length } };
  } catch (error) {
    return { ...result, status: "evidence-unavailable", reason: `The job ended with ${status} and no evidence artifact could be retrieved: ${(error as Error).message}` };
  }
}
