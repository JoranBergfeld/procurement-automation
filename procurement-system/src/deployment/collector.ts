import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { CommandRunner, PromotionRecord } from "./promotion.ts";
import type { ObservedDatastore, ObservedEnvironment, ObservedRegion, SqlProbe } from "./observer.ts";

type ArmApp = {
  name: string;
  location: string;
  tags?: Record<string, string>;
  properties?: { template?: { containers?: { env?: { name: string; value?: string }[] }[] } };
};
type ArmRevision = { name: string; properties?: { template?: { containers?: { image?: string }[] }; createdTime?: string; active?: boolean } };

// Concatenates promotion ledgers in the given order, e.g. earlier runs' ledgers before the current one.
export function readLedgers(paths: string[]): PromotionRecord[] {
  return paths.flatMap((path) => {
    if (!existsSync(path)) throw new Error(`Promotion ledger not found: ${path}`);
    return readFileSync(path, "utf8").split(/\r?\n/).filter((line) => line.trim()).map((line) => JSON.parse(line) as PromotionRecord);
  });
}

export type CollectedEnvironment = ObservedEnvironment & { error?: string };

const normalize = (location: string) => location.toLowerCase().replace(/\s+/g, "");

// Read-only: every call is an az list/show, scoped to the environment's resource group and an explicit subscription.
export async function collectEnvironment(input: { runner: CommandRunner; subscriptionId: string; environment: string }): Promise<CollectedEnvironment> {
  const scope = ["--resource-group", `rg-procurement-${input.environment}-synthetic`, "--subscription", input.subscriptionId, "--output", "json"];
  const read = async <T>(args: string[]): Promise<T> => {
    const result = await input.runner("az", [...args, ...scope]);
    if (result.exitCode !== 0) throw new Error(`az ${args.join(" ")} failed: ${result.stderr.trim()}`);
    return JSON.parse(result.stdout || "null") as T;
  };
  try {
    const apps = await read<ArmApp[]>(["containerapp", "list"]);
    const vaults = await read<{ id: string; location: string }[]>(["keyvault", "list"]);
    const identities = await read<{ name: string; principalId: string; clientId: string }[]>(["identity", "list"]);
    const byRole = (role: string) => identities.filter((i) => i.name.endsWith(`-${role}`));
    // The workflow logs in with the release identity, and GitHub presents this repository's immutable
    // subject (repo:owner@id/name@id:environment:<env>); other credentials on it are never exercised.
    const immutableSubject = new RegExp(`^repo:[^/@:]+@\\d+/[^/@:]+@\\d+:environment:${input.environment}$`);
    const federated_subjects: string[] = [];
    for (const identity of identities.filter((i) => i.name === `id-procurement-${input.environment}-release`)) {
      const credentials = await read<{ subject: string }[]>(["identity", "federated-credential", "list", "--identity-name", identity.name]);
      federated_subjects.push(...credentials.map((c) => c.subject).filter((subject) => immutableSubject.test(subject)));
    }
    const regions: ObservedRegion[] = [];
    for (const app of apps.filter((a) => a.tags?.["procurement-region-role"])) {
      const location = normalize(app.location);
      const revisions = await read<ArmRevision[]>(["containerapp", "revision", "list", "--name", app.name, "--all"]);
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
    if (regions.some((region) => region.runtime_env.WORKSPACE_STORAGE === "azure-sql-checkpoint")) {
      datastore = {};
      try {
        const jobs = await read<{
          name: string; tags?: Record<string, string>;
          identity?: { userAssignedIdentities?: Record<string, { principalId?: string }> };
          properties?: { template?: { containers?: { name: string; image: string }[] } };
        }[]>(["containerapp", "job", "list"]);
        for (const role of ["runtime", "migration"] as const) {
          const candidates = jobs.filter((job) => job.tags?.["procurement-store-job"] === `probe-${role}`);
          if (candidates.length !== 1) throw new Error(`Expected one SQL ${role} probe job`);
          const job = candidates[0], container = job.properties?.template?.containers?.[0];
          const principalIds = byRole(role).map((identity) => identity.principalId);
          const assigned = Object.values(job.identity?.userAssignedIdentities ?? {}).map((identity) => identity.principalId);
          if (principalIds.length !== 1 || assigned.length !== 1 || assigned[0] !== principalIds[0] ||
              !container || !regions.every((region) => region.revisions.some((revision) => revision.active) &&
                region.revisions.filter((revision) => revision.active).every((revision) => revision.image === container.image))) {
            throw new Error(`SQL ${role} probe identity or release does not match the deployed environment`);
          }
          const executions = await read<{ name: string; properties?: { status?: string; startTime?: string } }[]>(
            ["containerapp", "job", "execution", "list", "--name", job.name],
          );
          const execution = executions.filter((e) => e.properties?.status === "Succeeded")
            .sort((a, b) => (b.properties?.startTime ?? "").localeCompare(a.properties?.startTime ?? ""))[0];
          if (!execution) throw new Error(`No successful SQL ${role} probe execution`);
          if (!Number.isFinite(Date.parse(execution.properties?.startTime ?? ""))) throw new Error(`Missing SQL ${role} probe execution time`);
          // Completed executions have no live replica, so their console output is read from the environment's workspace.
          const workspaces = await read<{ customerId: string }[]>(["monitor", "log-analytics", "workspace", "list"]);
          if (workspaces.length !== 1) throw new Error(`Expected one Log Analytics workspace for SQL ${role} probe logs`);
          for (const value of [job.name, execution.name, container.name]) {
            if (!/^[a-z0-9-]+$/.test(value)) throw new Error(`Unexpected SQL ${role} probe resource name: ${value}`);
          }
          const query = `ContainerAppConsoleLogs | where JobName == '${job.name}' and ContainerGroupName startswith '${execution.name}-' ` +
            `and ContainerName == '${container.name}' | order by TimeGenerated asc | project Log`;
          // A body file keeps KQL pipes away from cmd.exe, which runs az on Windows.
          const bodyDirectory = mkdtempSync(join(tmpdir(), "procurement-probe-"));
          const bodyFile = join(bodyDirectory, "query.json");
          writeFileSync(bodyFile, JSON.stringify({ query, timespan: "P7D" }));
          let logs;
          try {
            logs = await input.runner("az", ["rest", "--method", "post",
              "--url", `https://api.loganalytics.io/v1/workspaces/${workspaces[0].customerId}/query`,
              "--resource", "https://api.loganalytics.io", "--body", `@${bodyFile}`,
              "--subscription", input.subscriptionId, "--output", "json"]);
          } finally {
            rmSync(bodyDirectory, { recursive: true, force: true });
          }
          if (logs.exitCode !== 0) throw new Error(`SQL ${role} probe log read failed: ${logs.stderr.trim()}`);
          const rows: unknown[][] = (JSON.parse(logs.stdout || "{}") as { tables?: { rows?: unknown[][] }[] }).tables?.[0]?.rows ?? [];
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
