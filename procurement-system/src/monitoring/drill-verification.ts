import type { DrillScenario } from "./drill-scenarios.ts";

// Pure decisions for the live drill and noise-check scripts. Azure calls stay in the scripts.

export const DRILL_TWINS: Record<DrillScenario, string> = {
  "dependency-failures": "controlled-drill",
  "agent-latency": "controlled-drill-latency",
  "agent-stuck": "controlled-drill-stuck",
  "request-failures": "controlled-drill-availability",
};

export const isDrillSignal = (signal: string | undefined) => (signal ?? "").startsWith("controlled-drill");

type EnvVar = { name: string; value?: string; secretRef?: string };
type Container = { name: string; env?: EnvVar[] } & Record<string, unknown>;

// The Container Apps job start body overrides the template container; every other env entry is preserved.
export function drillStartBody(container: Container, scenario: DrillScenario): { containers: Container[] } {
  const env = (container.env ?? []).filter((entry) => entry.name !== "MONITORING_DRILL_SCENARIO");
  if (!env.some((entry) => entry.name === "MONITORING_DRILL" && entry.value === "true")) {
    throw new Error("Refusing to start: the job is not the test-only monitoring drill");
  }
  return { containers: [{ ...container, env: [...env, { name: "MONITORING_DRILL_SCENARIO", value: scenario }] }] };
}

export type AlertInstance = {
  ruleId: string;
  condition: "Fired" | "Resolved" | string;
  firedAt: string;
  resolvedAt?: string;
};

// Azure Monitor alert instances (AlertsManagement API) reduced to the fields the decisions need.
export function alertInstances(value: Array<{ properties?: { essentials?: Record<string, string> } }>): AlertInstance[] {
  return value.map(({ properties }) => {
    const e = properties?.essentials ?? {};
    return { ruleId: e.alertRule ?? "", condition: e.monitorCondition ?? "", firedAt: e.startDateTime ?? "", resolvedAt: e.monitorConditionResolvedDateTime };
  });
}

export type Lifecycle = { state: "waiting" | "fired" | "resolved"; firedAt?: string; resolvedAt?: string };

export function drillLifecycle(alerts: AlertInstance[], ruleId: string, since: string): Lifecycle {
  const own = alerts
    .filter((alert) => alert.ruleId.toLowerCase() === ruleId.toLowerCase() && Date.parse(alert.firedAt) >= Date.parse(since))
    .sort((a, b) => Date.parse(a.firedAt) - Date.parse(b.firedAt));
  const first = own[0];
  if (!first) return { state: "waiting" };
  if (first.condition === "Resolved") return { state: "resolved", firedAt: first.firedAt, resolvedAt: first.resolvedAt };
  return { state: "fired", firedAt: first.firedAt };
}

export type RuleEvaluation = { ruleId: string; signal: string; enabled: boolean; rows: number | null; error?: string };
export type NoiseFinding = { ruleId: string; reason: "violating-rows" | "fired" | "query-error" };

// Healthy or idle operation must leave every live rule's query empty and no live alert fired in the window.
// Drill twins are expected to fire and are excluded.
export function noiseFindings(evaluations: RuleEvaluation[], alerts: AlertInstance[], since: string): NoiseFinding[] {
  const live = evaluations.filter((rule) => rule.enabled && !isDrillSignal(rule.signal));
  const findings: NoiseFinding[] = [];
  for (const rule of live) {
    if (rule.error !== undefined || rule.rows === null) findings.push({ ruleId: rule.ruleId, reason: "query-error" });
    else if (rule.rows > 0) findings.push({ ruleId: rule.ruleId, reason: "violating-rows" });
    const fired = alerts.some((alert) => alert.ruleId.toLowerCase() === rule.ruleId.toLowerCase()
      && (alert.condition === "Fired" || Date.parse(alert.resolvedAt ?? alert.firedAt) >= Date.parse(since)));
    if (fired) findings.push({ ruleId: rule.ruleId, reason: "fired" });
  }
  return findings;
}
