import type { CommandRunner } from "./promotion.ts";
import type { ObservedEnvironment, ObservedRegion } from "./observer.ts";

type ArmApp = {
  name: string;
  location: string;
  tags?: Record<string, string>;
  properties?: { template?: { containers?: { env?: { name: string; value?: string }[] }[] } };
};
type ArmRevision = { name: string; properties?: { template?: { containers?: { image?: string }[] }; createdTime?: string; active?: boolean } };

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
    const identities = await read<{ name: string; principalId: string }[]>(["identity", "list"]);
    const byRole = (role: string) => identities.filter((i) => i.name.endsWith(`-${role}`));
    const federated_subjects: string[] = [];
    for (const identity of byRole("deployment")) {
      const credentials = await read<{ subject: string }[]>(["identity", "federated-credential", "list", "--identity-name", identity.name]);
      federated_subjects.push(...credentials.map((c) => c.subject));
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
    return {
      complete: regions.length > 0,
      regions,
      federated_subjects,
      runtime_principal_ids: byRole("runtime").map((i) => i.principalId),
      migration_principal_ids: byRole("migration").map((i) => i.principalId),
    };
  } catch (error) {
    return { complete: false, regions: [], federated_subjects: [], runtime_principal_ids: [], migration_principal_ids: [], error: (error as Error).message };
  }
}
