import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { COMPONENTS, FLOWS } from "./probe.ts";

// Health fault drills on the test environment: each drill starts the health-probe job once with HEALTH_PROBE_FAULT set,
// then observes the injected signal in Log Analytics, the regional unhealthy alert firing, and the alert resolving
// once the faulted samples leave the ten-minute window. Drills run one at a time; a fired alert must resolve first.

export type Runner = (command: string, args: string[]) => Promise<{ exitCode: number; stdout: string; stderr: string }>;
export type DrillEvent = Record<string, unknown> & { type: string; at: string };
export type DrillResult = {
  entity: string; status: "planned" | "passed" | "failed"; reason?: string; execution?: string;
  startedAt?: string; signalAt?: string; firedAt?: string; resolvedAt?: string;
};
export type DrillInput = {
  runner: Runner; subscriptionId: string; resourceGroup: string; environment: string; entities: string[]; execute: boolean;
  log?: (event: DrillEvent) => void; sleep?: (ms: number) => Promise<void>; now?: () => Date;
  pollMs?: number; detectTimeoutMs?: number; recoverTimeoutMs?: number;
};

export const DRILLABLE = [...COMPONENTS, ...Object.keys(FLOWS)];
const ALERTS_API = "2019-05-05-preview";
const JOBS_API = "2024-03-01";

type Job = { id: string; name: string; tags?: Record<string, string>; properties?: { template?: { containers?: Container[] } } };
type Container = { name: string; image: string; command?: string[]; args?: string[]; env?: { name: string; value?: string; secretRef?: string }[]; resources?: unknown };
type Alert = { id: string; properties: { essentials: { monitorCondition: string; startDateTime: string; alertRule: string; monitorConditionResolvedDateTime?: string } } };

export async function runHealthDrills(input: DrillInput): Promise<DrillResult[]> {
  if (input.environment !== "test") throw new Error("Health drills inject faults and run on the test environment only");
  const unknown = input.entities.filter((entity) => !DRILLABLE.includes(entity));
  if (unknown.length) throw new Error(`Not a health-model entity: ${unknown.join(", ")}`);
  const now = input.now ?? (() => new Date());
  const sleep = input.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const pollMs = input.pollMs ?? 30_000;
  const log = (type: string, detail: Record<string, unknown> = {}) => input.log?.({ type, at: now().toISOString(), ...detail });

  async function az<T>(args: string[], body?: unknown): Promise<T> {
    const directory = body === undefined ? undefined : mkdtempSync(join(tmpdir(), "procurement-drill-"));
    try {
      const full = [...args, "--subscription", input.subscriptionId, "--output", "json"];
      if (directory) {
        writeFileSync(join(directory, "body.json"), JSON.stringify(body));
        full.push("--body", `@${join(directory, "body.json")}`);
      }
      const result = await input.runner("az", full);
      if (result.exitCode !== 0) throw new Error(`az ${args.slice(0, 3).join(" ")} failed: ${result.stderr.trim().slice(-500)}`);
      return JSON.parse(result.stdout || "null") as T;
    } finally { if (directory) rmSync(directory, { recursive: true, force: true }); }
  }
  const scoped = ["--resource-group", input.resourceGroup];

  const jobs = (await az<Job[]>(["containerapp", "job", "list", ...scoped]))
    .filter((job) => job.properties?.template?.containers?.[0]?.name === "health-probe");
  const primary = jobs.filter((job) => job.tags?.["procurement-region-role"] === "primary");
  const job = primary.length === 1 ? primary[0] : jobs.length === 1 ? jobs[0] : undefined;
  if (!job) throw new Error(`Expected one primary health-probe job in ${input.resourceGroup}, found ${jobs.length}; deploy it through promotion first`);
  const workspaces = await az<{ customerId: string; location: string }[]>(["monitor", "log-analytics", "workspace", "list", ...scoped]);
  if (workspaces.length !== 1) throw new Error(`Expected one Log Analytics workspace in single-region test, found ${workspaces.length}`);
  const rules = (await az<{ id: string; name: string }[]>(["resource", "list", ...scoped, "--resource-type", "Microsoft.Insights/scheduledQueryRules"]))
    .filter((rule) => /^alert-procurement-[a-z0-9-]+-health-unhealthy(-[a-z0-9]+)?$/.test(rule.name));
  if (rules.length !== 1) throw new Error(`Expected one regional unhealthy alert rule in ${input.resourceGroup}, found ${rules.length}`);
  const rule = rules[0];
  log("drills-opened", { job: job.name, rule: rule.name, entities: input.entities, execute: input.execute });

  if (!input.execute) {
    return input.entities.map((entity) => ({ entity, status: "planned",
      reason: `start ${job.name} once with HEALTH_PROBE_FAULT=${entity} HEALTH_PROBE_ROUNDS=2; expect ${rule.name} to fire and then resolve` }));
  }

  const alertsUrl = `https://management.azure.com/subscriptions/${input.subscriptionId}/providers/Microsoft.AlertsManagement/alerts` +
    `?api-version=${ALERTS_API}&timeRange=1d&alertRule=${encodeURIComponent(rule.id)}`;
  const fired = async () => (await az<{ value: Alert[] }>(["rest", "--method", "get", "--url", alertsUrl])).value
    .filter((alert) => alert.properties.essentials.monitorCondition === "Fired");

  const results: DrillResult[] = [];
  for (const entity of input.entities) {
    const result: DrillResult = { entity, status: "failed" };
    results.push(result);
    // A region that is already unhealthy can't show that this fault raised the alert.
    if ((await fired()).length) {
      result.reason = "baseline-alert-already-fired";
      log("drill-skipped", { entity, reason: result.reason });
      break;
    }
    const current = await az<Job>(["rest", "--method", "get", "--url", `https://management.azure.com${job.id}?api-version=${JOBS_API}`]);
    const [container] = current.properties?.template?.containers ?? [];
    if (!container) throw new Error(`${job.name} has no container template`);
    const overrides: Record<string, string> = { HEALTH_PROBE_FAULT: entity, HEALTH_PROBE_ROUNDS: "2" };
    if (entity in FLOWS || entity === "container-app") overrides.HEALTH_PROBE_FLOWS = "true";
    // A start template replaces the container, so it carries the whole deployed container with the fault added.
    const env = [...(container.env ?? []).filter(({ name }) => !(name in overrides)), ...Object.entries(overrides).map(([name, value]) => ({ name, value }))];
    const started = now();
    result.startedAt = started.toISOString();
    const execution = await az<{ name?: string; id?: string }>(["rest", "--method", "post", "--url", `https://management.azure.com${job.id}/start?api-version=${JOBS_API}`],
      { containers: [{ ...container, env }] });
    result.execution = execution?.name ?? execution?.id?.split("/").pop();
    log("fault-started", { entity, execution: result.execution });

    const kind = entity in FLOWS ? "flow" : "component";
    const signalQuery = `AppDependencies | where TimeGenerated > datetime(${started.toISOString()}) and Name == "${kind}.probe"` +
      ` | where tostring(Properties["${kind}.name"]) == "${entity}" and tobool(Properties["probe.fault"]) and tostring(Properties["probe.outcome"]) == "failed"` +
      ` | summarize failures=count()`;
    const detectBy = started.getTime() + (input.detectTimeoutMs ?? 25 * 60_000);
    let alert: Alert | undefined;
    while (now().getTime() < detectBy && !alert) {
      if (!result.signalAt) {
        const signal = await az<{ tables: { rows: number[][] }[] }>(["rest", "--method", "post", "--url",
          `https://api.loganalytics.io/v1/workspaces/${workspaces[0].customerId}/query`, "--resource", "https://api.loganalytics.io"],
          { query: signalQuery, timespan: "PT2H" });
        if ((signal.tables?.[0]?.rows?.[0]?.[0] ?? 0) >= 2) {
          result.signalAt = now().toISOString();
          log("signal-observed", { entity });
        }
      }
      alert = (await fired()).find((candidate) => Date.parse(candidate.properties.essentials.startDateTime) >= started.getTime());
      if (!alert) await sleep(pollMs);
    }
    if (!alert) {
      result.reason = result.signalAt ? "alert-not-fired" : "signal-not-observed";
      log("drill-failed", { entity, reason: result.reason });
      break;
    }
    result.firedAt = alert.properties.essentials.startDateTime;
    log("alert-fired", { entity, alert: alert.id });

    const recoverBy = now().getTime() + (input.recoverTimeoutMs ?? 30 * 60_000);
    for (;;) {
      const state = await az<Alert>(["rest", "--method", "get", "--url", `https://management.azure.com${alert.id}?api-version=${ALERTS_API}`]);
      if (state.properties.essentials.monitorCondition === "Resolved") {
        result.resolvedAt = state.properties.essentials.monitorConditionResolvedDateTime ?? now().toISOString();
        break;
      }
      if (now().getTime() >= recoverBy) break;
      await sleep(pollMs);
    }
    if (!result.resolvedAt) {
      result.reason = "alert-not-resolved";
      log("drill-failed", { entity, reason: result.reason });
      break;
    }
    result.status = "passed";
    log("drill-passed", { entity, startedAt: result.startedAt, firedAt: result.firedAt, resolvedAt: result.resolvedAt });
  }
  return results;
}
