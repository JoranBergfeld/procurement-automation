import type { CommandRunner } from "./promotion.ts";

export const RECOVERY_TIME_TARGET_MINUTES = 240;
export const RECOVERY_POINT_TARGET_MINUTES = 15;

export type ExerciseEvent =
  | { type: "exercise-opened"; exercise: string; environment: string; clock: "real" | "controlled"; at: string; synthetic_only: boolean; real_ria_connection: boolean }
  | { type: "business-owner-approval"; business_owner_id: string; at: string }
  | { type: "outage-injected"; region: string; at: string; revision?: string }
  | { type: "failover-initiated"; actor_id: string; actor_type: string; authorized: boolean; at: string }
  | { type: "workflow-restored"; region: string; journey_execution: string; at: string }
  | { type: "restoration-failed"; region: string; journey_execution: string; status: string; at: string };

function find<T extends ExerciseEvent["type"]>(log: ExerciseEvent[], type: T) {
  return log.find((e) => e.type === type) as Extract<ExerciseEvent, { type: T }> | undefined;
}

export function buildRecoveryEvidence(log: ExerciseEvent[]) {
  const opened = find(log, "exercise-opened");
  const approval = find(log, "business-owner-approval");
  const outage = find(log, "outage-injected");
  const failover = find(log, "failover-initiated");
  const restored = find(log, "workflow-restored");

  const authority = opened && failover
    ? {
        exercise: opened.exercise,
        actor_id: failover.actor_id,
        actor_type: failover.actor_type,
        authorized_at_action: failover.authorized,
        business_owner_approval_before_action: Boolean(approval && Date.parse(approval.at) < Date.parse(failover.at)),
        business_owner_id: approval?.business_owner_id ?? null,
      }
    : null;
  const timestamps = outage && failover && restored
    ? { outage_start: outage.at, failover_initiated: failover.at, workflow_restored: restored.at }
    : null;
  const minutes = timestamps ? Math.round((Date.parse(timestamps.workflow_restored) - Date.parse(timestamps.outage_start)) / 60_000) : null;

  return {
    "recovery.exercise.clock": opened?.clock ?? null,
    "recovery.exercise.failover_authority": authority,
    "recovery.exercise.timestamps": timestamps,
    // Restoration of the stateless workflow cannot establish a recovery point, so a restored exercise always carries an evidence gap.
    "recovery.exercise.outcome": !opened || !outage ? null : restored ? "restored-with-evidence-gap" : "not-restored",
    // No durable, geo-replicated datastore is deployed, so submission acknowledgement and recovery are unobservable.
    "recovery.submission.acknowledgement": null,
    "recovery.submission.recovered": null,
    "recovery.report.recovery_time": minutes === null ? null : {
      measured_minutes_from_outage: minutes,
      target_minutes: RECOVERY_TIME_TARGET_MINUTES,
      status: minutes <= RECOVERY_TIME_TARGET_MINUTES ? "met" : "unmet",
    },
    "recovery.report.other_records_and_supporting_evidence_rpo": { target_minutes: RECOVERY_POINT_TARGET_MINUTES, status: "unknown", reason: "recovery-point-evidence-unavailable" },
    "recovery.report.ledger_digest": { status: "unverified", sla_backed_15_minute_guarantee: false },
    "recovery.report.production_sla_proven": false,
    "recovery.exercise.real_data_or_live_ria_connection_observed": opened ? !opened.synthetic_only || opened.real_ria_connection : null,
  };
}

export type RecoveryExerciseInput = {
  exercise: string;
  subscriptionId: string;
  resourceGroup: string;
  operator: { id: string; type: string };
  authorisedOperators: string[];
  approval?: { business_owner_id: string; at: string };
  primaryApp: string;
  primaryRegion?: string;
  standbyRegion?: string;
  standbyJourneyJob: string;
  runner: CommandRunner;
  clock: () => string;
  record: (event: ExerciseEvent) => void | Promise<void>;
  sleep?: (ms: number) => Promise<void>;
  pollAttempts?: number;
};

// Injects a real primary outage by deactivating the primary revision, then proves the workflow through the
// standby region's private journey job. Only the stateless officer workflow is exercised.
export async function runRecoveryExercise(input: RecoveryExerciseInput) {
  if (!input.approval?.business_owner_id || !input.approval.at) throw new Error("Business-owner approval must be recorded before the exercise");
  if (Date.parse(input.approval.at) > Date.parse(input.clock())) throw new Error("Business-owner approval must precede the failover");
  const authorized = input.authorisedOperators.includes(input.operator.id);
  if (!authorized) throw new Error(`Operator ${input.operator.id} is not authorised for failover`);
  const scope = ["--resource-group", input.resourceGroup, "--subscription", input.subscriptionId];
  const sleep = input.sleep ?? ((ms: number) => new Promise((r) => setTimeout(r, ms)));
  const json = async (args: string[]) => {
    const result = await input.runner("az", [...args, ...scope]);
    if (result.exitCode !== 0) throw new Error(`az ${args.slice(0, 4).join(" ")} failed: ${result.stderr.trim()}`);
    return JSON.parse(result.stdout || "{}");
  };

  await input.record({ type: "exercise-opened", exercise: input.exercise, environment: "qualification", clock: "real", at: input.clock(), synthetic_only: true, real_ria_connection: false });
  await input.record({ type: "business-owner-approval", business_owner_id: input.approval.business_owner_id, at: input.approval.at });

  const revisions = await json(["containerapp", "revision", "list", "--name", input.primaryApp]);
  const active = (revisions as { name: string; properties?: { active?: boolean } }[]).filter((r) => r.properties?.active);
  for (const revision of active) {
    await json(["containerapp", "revision", "deactivate", "--name", input.primaryApp, "--revision", revision.name]);
  }
  await input.record({ type: "outage-injected", region: input.primaryRegion ?? "swedencentral", at: input.clock(), revision: active.map((r) => r.name).join(",") });

  await input.record({ type: "failover-initiated", actor_id: input.operator.id, actor_type: input.operator.type, authorized, at: input.clock() });

  const region = input.standbyRegion ?? "westeurope";
  const started = await json(["containerapp", "job", "start", "--name", input.standbyJourneyJob, "--output", "json"]);
  let status = "Unknown";
  for (let attempt = 0; attempt < (input.pollAttempts ?? 120); attempt++) {
    const execution = await json(["containerapp", "job", "execution", "show", "--name", input.standbyJourneyJob, "--job-execution-name", started.name, "--output", "json"]);
    status = execution.properties?.status ?? "Unknown";
    if (!["Running", "Processing", "Unknown"].includes(status)) break;
    await sleep(10_000);
  }
  if (status === "Succeeded") await input.record({ type: "workflow-restored", region, journey_execution: started.name, at: input.clock() });
  else await input.record({ type: "restoration-failed", region, journey_execution: started.name, status, at: input.clock() });
  return { status };
}
