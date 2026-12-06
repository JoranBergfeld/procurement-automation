import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { CommandRunner, PromotionRecord } from "./promotion.ts";
import type { MigrationRun, ObservedDatastore, ObservedEnvironment, ObservedRegion, SqlProbe } from "./observer.ts";
import type { MigrationStatement } from "../storage/migrations.ts";
import { durableSqlStorage } from "../storage/workspace.ts";

type ArmApp = {
  name: string;
  location: string;
  tags?: Record<string, string>;
  properties?: { template?: { containers?: { env?: { name: string; value?: string }[] }[] } };
};
type ArmRevision = { name: string; properties?: { template?: { containers?: { image?: string }[] }; createdTime?: string; active?: boolean } };
type StoreJob = {
  name: string; tags?: Record<string, string>;
  identity?: { userAssignedIdentities?: Record<string, { principalId?: string }> };
  properties?: { template?: { containers?: { name: string; image: string }[] } };
};
type StoreJobExecution = {
  name: string;
  properties?: { status?: string; startTime?: string; endTime?: string; template?: { containers?: { image?: string }[] } };
};

// Concatenates promotion ledgers in the given order, e.g. earlier runs' ledgers before the current one.
export function readLedgers(paths: string[]): PromotionRecord[] {
  return paths.flatMap((path) => {
    if (!existsSync(path)) throw new Error(`Promotion ledger not found: ${path}`);
    return readFileSync(path, "utf8").split(/\r?\n/).filter((line) => line.trim()).map((line) => JSON.parse(line) as PromotionRecord);
  });
}

export type CollectedEnvironment = ObservedEnvironment & { error?: string };

const normalize = (location: string) => location.toLowerCase().replace(/\s+/g, "");

// Read-only: every call is an az list/show, scoped to the environment's release group or its -data group and an explicit subscription.
// The release scope holds the networks, vaults, workspaces and release identity; the owner-gated data scope holds the
// officer workspaces, the SQL-capable identities and the storage jobs.
export async function collectEnvironment(input: { runner: CommandRunner; subscriptionId: string; environment: string; resourceGroup: string }): Promise<CollectedEnvironment> {
  const releaseGroup = input.resourceGroup;
  const groups = { release: releaseGroup, data: `${releaseGroup}-data` };
  const read = async <T>(args: string[], group: keyof typeof groups = "release"): Promise<T> => {
    const result = await input.runner("az", [...args, "--resource-group", groups[group], "--subscription", input.subscriptionId, "--output", "json"]);
    if (result.exitCode !== 0) throw new Error(`az ${args.join(" ")} failed: ${result.stderr.trim()}`);
    return JSON.parse(result.stdout || "null") as T;
  };
  try {
    const apps = await read<ArmApp[]>(["containerapp", "list"], "data");
    const vaults = await read<{ id: string; location: string }[]>(["keyvault", "list"]);
    const releaseIdentities = await read<{ name: string; principalId: string; clientId: string }[]>(["identity", "list"]);
    const dataIdentities = await read<{ name: string; principalId: string; clientId: string }[]>(["identity", "list"], "data");
    const byRole = (role: string) => dataIdentities.filter((i) => i.name.endsWith(`-${role}`));
    // The workflow logs in with the release identity, and GitHub presents this repository's immutable
    // subject (repo:owner@id/name@id:environment:<env>); other credentials on it are never exercised.
    const immutableSubject = new RegExp(`^repo:[^/@:]+@\\d+/[^/@:]+@\\d+:environment:${input.environment}$`);
    const federated_subjects: string[] = [];
    for (const identity of releaseIdentities.filter((i) => i.name === `id-procurement-${input.environment}-release`)) {
      const credentials = await read<{ subject: string }[]>(["identity", "federated-credential", "list", "--identity-name", identity.name]);
      federated_subjects.push(...credentials.map((c) => c.subject).filter((subject) => immutableSubject.test(subject)));
    }
    const regions: ObservedRegion[] = [];
    for (const app of apps.filter((a) => a.tags?.["procurement-region-role"])) {
      const location = normalize(app.location);
      const revisions = await read<ArmRevision[]>(["containerapp", "revision", "list", "--name", app.name, "--all"], "data");
      const env = app.properties?.template?.containers?.[0]?.env ?? [];
      regions.push({
        location,
        role: app.tags!["procurement-region-role"] as ObservedRegion["role"],
        revisions: revisions.map((r) => ({
          name: r.name,
          image: r.properties?.template?.containers?.[0]?.image ?? "",
          created: r.properties?.createdTime ?? "",
          active: r.properties?.active === true,
        })),
        runtime_env: Object.fromEntries(env.map((e) => [e.name, e.value])),
        vaults: vaults.filter((v) => normalize(v.location) === location).map((v) => ({ id: v.id })),
      });
    }
    regions.sort((a, b) => (a.role === "primary" ? -1 : b.role === "primary" ? 1 : 0));
    let datastore: ObservedDatastore | undefined;
    if (regions.some((region) => durableSqlStorage(region.runtime_env))) {
      datastore = {};
      let jobList: Promise<StoreJob[]> | undefined;
      const jobs = () => (jobList ??= read<StoreJob[]>(["containerapp", "job", "list"], "data"));
      // Completed executions have no live replica, so their console output is read from the environment's workspace.
      const consoleLogs = async (what: string, names: string[], query: string, timespan: string) => {
        const workspaces = await read<{ customerId: string }[]>(["monitor", "log-analytics", "workspace", "list"]);
        if (workspaces.length !== 1) throw new Error(`Expected one Log Analytics workspace for ${what} logs`);
        for (const value of names) {
          if (!/^[a-z0-9-]+$/.test(value)) throw new Error(`Unexpected ${what} resource name: ${value}`);
        }
        // A body file keeps KQL pipes away from cmd.exe, which runs az on Windows.
        const bodyDirectory = mkdtempSync(join(tmpdir(), "procurement-probe-"));
        const bodyFile = join(bodyDirectory, "query.json");
        writeFileSync(bodyFile, JSON.stringify({ query, timespan }));
        let logs;
        try {
          logs = await input.runner("az", ["rest", "--method", "post",
            "--url", `https://api.loganalytics.io/v1/workspaces/${workspaces[0].customerId}/query`,
            "--resource", "https://api.loganalytics.io", "--body", `@${bodyFile}`,
            "--subscription", input.subscriptionId, "--output", "json"]);
        } finally {
          rmSync(bodyDirectory, { recursive: true, force: true });
        }
        if (logs.exitCode !== 0) throw new Error(`${what} log read failed: ${logs.stderr.trim()}`);
        return (JSON.parse(logs.stdout || "{}") as { tables?: { rows?: unknown[][] }[] }).tables?.[0]?.rows ?? [];
      };
      const assignedTo = (job: StoreJob, role: string) => {
        const principalIds = byRole(role).map((identity) => identity.principalId);
        const assigned = Object.values(job.identity?.userAssignedIdentities ?? {}).map((identity) => identity.principalId);
        return principalIds.length === 1 && assigned.length === 1 && assigned[0] === principalIds[0];
      };
      try {
        for (const role of ["runtime", "migration"] as const) {
          const candidates = (await jobs()).filter((job) => job.tags?.["procurement-store-job"] === `probe-${role}`);
          if (candidates.length !== 1) throw new Error(`Expected one SQL ${role} probe job`);
          const job = candidates[0], container = job.properties?.template?.containers?.[0];
          if (!assignedTo(job, role) ||
              !container || !regions.every((region) => region.revisions.some((revision) => revision.active) &&
                region.revisions.filter((revision) => revision.active).every((revision) => revision.image === container.image))) {
            throw new Error(`SQL ${role} probe identity or release does not match the deployed environment`);
          }
          const executions = await read<StoreJobExecution[]>(["containerapp", "job", "execution", "list", "--name", job.name], "data");
          const execution = executions.filter((e) => e.properties?.status === "Succeeded")
            .sort((a, b) => (b.properties?.startTime ?? "").localeCompare(a.properties?.startTime ?? ""))[0];
          if (!execution) throw new Error(`No successful SQL ${role} probe execution`);
          if (!Number.isFinite(Date.parse(execution.properties?.startTime ?? ""))) throw new Error(`Missing SQL ${role} probe execution time`);
          const rows = await consoleLogs(`SQL ${role} probe`, [job.name, execution.name, container.name],
            `ContainerAppConsoleLogs | where JobName == '${job.name}' and ContainerGroupName startswith '${execution.name}-' ` +
            `and ContainerName == '${container.name}' | order by TimeGenerated asc | project Log`, "P7D");
          const probes = rows.flatMap(([text]) => {
            if (typeof text !== "string" || !text.startsWith('{"source":"azure-sql"')) return [];
            return [JSON.parse(text) as SqlProbe];
          });
          const probe = probes.at(-1);
          const newest = regions.flatMap((region) => region.revisions.filter((revision) => revision.active).map((revision) => revision.created)).sort().at(-1);
          // Each cause is named: log ingestion lag is resolved by waiting, a probe older than the release by re-running it.
          const stale = !probe ? `execution ${execution.name} has no probe output in the workspace yet (ingestion can lag by minutes)`
            : typeof probe.permissions?.client_id !== "string" ||
              probe.permissions.client_id.toLowerCase() !== byRole(role)[0].clientId?.toLowerCase() ? "the probe ran as a different identity"
            : !Number.isFinite(Date.parse(probe.observed_at)) ||
              Date.parse(probe.observed_at) < Date.parse(execution.properties?.startTime ?? "") ? "the probe output predates its execution"
            : regions.some((region) => region.revisions.some((revision) => revision.active && !Number.isFinite(Date.parse(revision.created))))
              ? "an active revision has no creation time"
            : newest !== undefined && Date.parse(probe.observed_at) < Date.parse(newest)
              ? `observed ${probe.observed_at}, before the active revision created ${newest}; run the probe job again` : null;
          if (stale) throw new Error(`Missing or stale SQL ${role} probe result: ${stale}`);
          datastore[role] = probe;
        }
      } catch (error) {
        // ARM completeness and SQL data-plane observation gaps are distinct.
        datastore.error = (error as Error).message;
      }
      try {
        const candidates = (await jobs()).filter((job) => job.tags?.["procurement-store-job"] === "migrate");
        if (candidates.length !== 1) throw new Error("Expected one SQL migrate job");
        const job = candidates[0], container = job.properties?.template?.containers?.[0];
        if (!assignedTo(job, "migration") || !container) throw new Error("SQL migrate job identity does not match the migration identity");
        const executions = (await read<StoreJobExecution[]>(["containerapp", "job", "execution", "list", "--name", job.name], "data"))
          .filter((e) => e.properties?.status === "Succeeded")
          .sort((a, b) => (b.properties?.startTime ?? "").localeCompare(a.properties?.startTime ?? ""));
        const rows = await consoleLogs("SQL migrate", [job.name, container.name, ...executions.map((e) => e.name)],
          `ContainerAppConsoleLogs | where JobName == '${job.name}' and ContainerName == '${container.name}' ` +
          "| order by TimeGenerated asc | project ContainerGroupName, Log", "P30D");
        datastore.migration_runs = executions.map((execution): MigrationRun => {
          // An execution's replica is named after it, so a statement is never borrowed from another execution.
          const statements = rows.flatMap(([group, text]) =>
            typeof group === "string" && group.startsWith(`${execution.name}-`) &&
            typeof text === "string" && text.startsWith('{"source":"schema-migration"') ? [JSON.parse(text) as MigrationStatement] : []);
          return {
            execution: execution.name,
            image: execution.properties?.template?.containers?.[0]?.image ?? "",
            started_at: execution.properties?.startTime ?? "",
            ended_at: execution.properties?.endTime ?? "",
            statement: statements.at(-1) ?? null,
          };
        });
      } catch (error) {
        datastore.migration_runs_error = (error as Error).message;
      }
    }
    return {
      complete: regions.length > 0,
      regions,
      federated_subjects,
      runtime_principal_ids: byRole("runtime").map((i) => i.principalId),
      migration_principal_ids: byRole("migration").map((i) => i.principalId),
      runtime_client_ids: byRole("runtime").map((i) => i.clientId),
      migration_client_ids: byRole("migration").map((i) => i.clientId),
      ...(datastore ? { datastore } : {}),
    };
  } catch (error) {
    return { complete: false, regions: [], federated_subjects: [], runtime_principal_ids: [], migration_principal_ids: [], error: (error as Error).message };
  }
}
