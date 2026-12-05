// The two places a regional recovery exercise can run its journeys: the deployed Container Apps environments, and the
// isolated datastore validation group, which has private container-instance runners instead of an application tier.
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { CommandRunner } from "./promotion.ts";
import type { JourneyOutput, JourneyRun, RecoveryPlatform, RegionRole } from "./regional-recovery.ts";

type Common = { runner: CommandRunner; subscriptionId: string; resourceGroup: string; sleep?: (ms: number) => Promise<void> };
const TERMINAL = (status: string) => !["Running", "Processing", "Unknown", "Pending", "Waiting", "Creating"].includes(status);

function reader(input: Common) {
  const scope = ["--resource-group", input.resourceGroup, "--subscription", input.subscriptionId, "--output", "json"];
  return async <T>(args: string[], scoped = true): Promise<T> => {
    const result = await input.runner("az", scoped ? [...args, ...scope] : args);
    if (result.exitCode !== 0) throw new Error(`az ${args.slice(0, 4).join(" ")} failed: ${result.stderr.trim().slice(-500)}`);
    return JSON.parse(result.stdout || "null") as T;
  };
}

// The journey prints one JSON object; it is the last line that parses and carries a status.
export function parseJourneyOutput(lines: string[]): JourneyOutput | null {
  for (const line of [...lines].reverse()) {
    const start = line.indexOf("{");
    if (start < 0) continue;
    try {
      const parsed = JSON.parse(line.slice(start)) as JourneyOutput;
      if (typeof parsed.status === "string") return parsed;
    } catch { /* Not the journey's JSON line. */ }
  }
  return null;
}

type Tagged = { name: string; tags?: Record<string, string>; properties?: { template?: { containers?: { name: string }[] } } };

/** Qualification or prod-sim: regional apps and private journey jobs, with job output read from Log Analytics. */
export async function containerAppsPlatform(input: Common & { pollAttempts?: number; logAttempts?: number }): Promise<RecoveryPlatform & { servers: { primary: string; standby: string; failoverGroup: string } }> {
  const read = reader(input);
  const sleep = input.sleep ?? ((ms: number) => new Promise((r) => setTimeout(r, ms)));
  const role = (item: Tagged) => item.tags?.["procurement-region-role"];
  const apps = await read<(Tagged & { location: string })[]>(["containerapp", "list"]);
  const jobs = (await read<Tagged[]>(["containerapp", "job", "list"])).filter((job) => job.name.endsWith("-journey"));
  const one = <T extends Tagged>(items: T[], wanted: string, what: string) => {
    const found = items.filter((item) => role(item) === wanted);
    if (found.length !== 1) throw new Error(`Expected one ${wanted} ${what} in ${input.resourceGroup}, found ${found.length}`);
    return found[0];
  };
  const primaryApp = one(apps, "primary", "app"), standbyApp = one(apps, "warm-standby", "app");
  const journeyJobs = { primary: one(jobs, "primary", "journey job"), standby: one(jobs, "warm-standby", "journey job") };
  const servers = await read<{ name: string; tags?: Record<string, string> }[]>(["sql", "server", "list"]);
  const server = (wanted: string) => {
    const found = servers.filter((s) => s.tags?.["procurement-datastore-role"] === wanted);
    if (found.length !== 1) throw new Error(`Expected one ${wanted} SQL server in ${input.resourceGroup}, found ${found.length}`);
    return found[0].name;
  };
  const groups = await read<{ name: string }[]>(["sql", "failover-group", "list", "--server", server("primary")]);
  if (groups.length !== 1) throw new Error(`Expected one failover group in ${input.resourceGroup}, found ${groups.length}`);
  const workspaces = await read<{ customerId: string }[]>(["monitor", "log-analytics", "workspace", "list"]);
  if (workspaces.length !== 1) throw new Error("Expected one Log Analytics workspace for journey output");
  let deactivated: string[] = [];

  async function output(job: Tagged, execution: string): Promise<JourneyOutput | null> {
    const container = job.properties?.template?.containers?.[0]?.name ?? "private-journey";
    for (const value of [job.name, execution, container]) if (!/^[a-z0-9-]+$/.test(value)) throw new Error(`Unexpected journey resource name: ${value}`);
    const query = `ContainerAppConsoleLogs | where JobName == '${job.name}' and ContainerGroupName startswith '${execution}-' ` +
      `and ContainerName == '${container}' | order by TimeGenerated asc | project Log`;
    // Completed executions have no live replica; ingestion into the workspace can lag by minutes.
    for (let attempt = 0; attempt < (input.logAttempts ?? 40); attempt++) {
      const directory = mkdtempSync(join(tmpdir(), "procurement-journey-"));
      const body = join(directory, "query.json");
      writeFileSync(body, JSON.stringify({ query, timespan: "PT6H" }));
      try {
        const logs = await input.runner("az", ["rest", "--method", "post", "--url", `https://api.loganalytics.io/v1/workspaces/${workspaces[0].customerId}/query`,
          "--resource", "https://api.loganalytics.io", "--body", `@${body}`, "--subscription", input.subscriptionId, "--output", "json"]);
        if (logs.exitCode !== 0) throw new Error(`journey log read failed: ${logs.stderr.trim().slice(-500)}`);
        const rows: unknown[][] = (JSON.parse(logs.stdout || "{}") as { tables?: { rows?: unknown[][] }[] }).tables?.[0]?.rows ?? [];
        const parsed = parseJourneyOutput(rows.map(([text]) => String(text)));
        if (parsed) return parsed;
      } finally { rmSync(directory, { recursive: true, force: true }); }
      await sleep(15_000);
    }
    return null;
  }

  return {
    primaryRegion: primaryApp.location.toLowerCase().replace(/\s+/g, ""),
    standbyRegion: standbyApp.location.toLowerCase().replace(/\s+/g, ""),
    servers: { primary: server("primary"), standby: server("secondary"), failoverGroup: groups[0].name },
    async injectOutage() {
      const revisions = await read<{ name: string; properties?: { active?: boolean } }[]>(["containerapp", "revision", "list", "--name", primaryApp.name]);
      deactivated = revisions.filter((r) => r.properties?.active).map((r) => r.name);
      for (const revision of deactivated) await read(["containerapp", "revision", "deactivate", "--name", primaryApp.name, "--revision", revision]);
      return `deactivated ${primaryApp.name} revisions: ${deactivated.join(",") || "none active"}`;
    },
    async restorePrimaryTier() {
      for (const revision of deactivated) await read(["containerapp", "revision", "activate", "--name", primaryApp.name, "--revision", revision]);
    },
    async runJourney(which: RegionRole): Promise<JourneyRun> {
      const job = journeyJobs[which];
      const started = await read<{ name: string }>(["containerapp", "job", "start", "--name", job.name]);
      let status = "Unknown";
      for (let attempt = 0; attempt < (input.pollAttempts ?? 60); attempt++) {
        const execution = await read<{ properties?: { status?: string } }>(["containerapp", "job", "execution", "show", "--name", job.name, "--job-execution-name", started.name]);
        status = execution.properties?.status ?? "Unknown";
        if (TERMINAL(status)) break;
        await sleep(10_000);
      }
      return { execution: started.name, status, output: status === "Succeeded" ? await output(job, started.name) : null };
    },
  };
}

export type ContainerInstanceConfig = {
  template: string; image: string; registryServer: string; identityId: string; clientId: string; migrationClientId: string;
  subnetIds: { primary: string; standby: string }; locations: { primary: string; standby: string };
  sqlServer: string; geoPartners: string;
};

/** The isolated datastore validation group: each journey is this release on loopback inside a private runner. */
export function containerInstancePlatform(input: Common & { config: ContainerInstanceConfig; pollAttempts?: number }): RecoveryPlatform {
  const read = reader(input);
  const sleep = input.sleep ?? ((ms: number) => new Promise((r) => setTimeout(r, ms)));
  const { config } = input;
  let sequence = 0;
  return {
    primaryRegion: config.locations.primary,
    standbyRegion: config.locations.standby,
    async injectOutage() { return "no application tier in this validation group; the SQL failover is the only outage"; },
    async restorePrimaryTier() {},
    async runJourney(which: RegionRole): Promise<JourneyRun> {
      const name = `cg-recovery-${which}-${Date.now().toString(36)}-${++sequence}`;
      await read(["deployment", "group", "create", "--name", name, "--template-file", config.template, "--parameters",
        `name=${name}`, "command=offer-fence-check", `location=${config.locations[which]}`, `image=${config.image}`,
        `registryServer=${config.registryServer}`, `identityId=${config.identityId}`, `clientId=${config.clientId}`,
        `runtimeClientId=${config.clientId}`, `migrationClientId=${config.migrationClientId}`, `subnetId=${config.subnetIds[which]}`,
        `sqlServer=${config.sqlServer}`, `geoPartners=${config.geoPartners}`]);
      let state: { state?: string; exitCode?: number } = {};
      for (let attempt = 0; attempt < (input.pollAttempts ?? 60); attempt++) {
        state = (await read<{ containers: { instanceView?: { currentState?: { state?: string; exitCode?: number } } }[] }>(
          ["container", "show", "--name", name])).containers[0]?.instanceView?.currentState ?? {};
        if (state.state === "Terminated") break;
        await sleep(5_000);
      }
      const logs = await input.runner("az", ["container", "logs", "--name", name, "--resource-group", input.resourceGroup, "--subscription", input.subscriptionId]);
      const output = logs.exitCode === 0 ? parseJourneyOutput(logs.stdout.split(/\r?\n/)) : null;
      const status = state.state === "Terminated" && state.exitCode === 0 ? "Succeeded" : state.state === "Terminated" ? "Failed" : "Unknown";
      return { execution: name, status, output };
    },
  };
}
