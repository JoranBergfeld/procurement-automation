// A regional recovery exercise that actually moves the SQL failover group. It acknowledges a marker offer in the
// primary region, injects an outage, fails SQL over without data loss, proves the standby region can read that
// offer and acknowledge a new one, then fails back. Journeys run inside each region; this orchestrator only uses az.
import { buildRecoveryEvidence, type ExerciseEvent } from "./recovery.ts";
import type { CommandRunner } from "./promotion.ts";

export type MarkerRecord = {
  action_id: string; status: string; acknowledged: boolean; secondary_confirmation: string;
  evidence_integrity?: string | null; primary_committed_at?: string | null; secondary_server?: string | null;
  // The two instants of the product's own confirmation receipt, both on the product's clock.
  confirmed_at?: string | null; outcome_recorded_at?: string | null;
};
export type JourneyOutput = {
  status: string;
  case_reference?: string;
  case_created_at?: string;
  journey_cases_readable_before?: { total: number; latest: string[] };
  evidence_consistency?: { status: string; decisions_checked?: number; checked_at?: string; inconsistency_count?: number; inconsistencies?: unknown[]; reason?: string };
  offer_recovery?: {
    status: string; confirmation_mode?: string;
    marker?: MarkerRecord & { http_status: number; submitted_at: string; responded_at: string };
    readable_before_marker?: { total: number; accepted: number; latest: MarkerRecord[] };
  };
};
export type JourneyRun = { execution: string; status: string; output: JourneyOutput | null };
export type RegionRole = "primary" | "standby";

// Where the two regions' journeys run and how the primary application tier is taken away and returned.
export interface RecoveryPlatform {
  primaryRegion: string;
  standbyRegion: string;
  injectOutage(): Promise<string>;
  restorePrimaryTier(): Promise<void>;
  runJourney(role: RegionRole): Promise<JourneyRun>;
}

type Phase = "before-outage" | "after-failover" | "after-failback";
export type RegionalEvent = ExerciseEvent
  | { type: "topology-observed"; failover_group: string; primary_server: string; standby_server: string; primary_role: string; failover_policy: string | null; at: string }
  | { type: "journey-observed"; phase: Phase; region: string; execution: string; status: string; attempt: number; started_at: string; at: string; output: JourneyOutput | null }
  | { type: "sql-failover-completed"; phase: "failover" | "failback"; from_server: string; to_server: string; initiated_at: string; completed_at: string; allow_data_loss: false; role_after: string }
  | { type: "failback-initiated"; actor_id: string; at: string }
  | { type: "primary-tier-restored"; at: string }
  | { type: "exercise-stopped"; reason: string; at: string };

export type RegionalExerciseInput = {
  exercise: string;
  environment: string;
  subscriptionId: string;
  resourceGroup: string;
  operator: { id: string; type: string };
  authorisedOperators: string[];
  approval?: { business_owner_id: string; at: string };
  failoverGroup: string;
  primaryServer: string;
  standbyServer: string;
  platform: RecoveryPlatform;
  runner: CommandRunner;
  clock: () => string;
  record: (event: RegionalEvent) => void | Promise<void>;
  sleep?: (ms: number) => Promise<void>;
  journeyAttempts?: number;
  failback?: boolean;
  // A controlled clock is a simulation of time; the evidence says which kind was used.
  clockKind?: "real" | "controlled";
  // How long the operator takes to decide on failover after the outage; nothing waits by default.
  decisionDelayMs?: number;
  // Whether the journeys are expected to sample an ordinary record for the recovery point.
  sampleRecoveryPoint?: boolean;
};

const accepted = (marker: MarkerRecord | undefined) =>
  !!marker && marker.status === "accepted" && marker.acknowledged === true;

export async function runRegionalRecoveryExercise(input: RegionalExerciseInput) {
  if (!input.approval?.business_owner_id || !input.approval.at) throw new Error("Business-owner approval must be recorded before the exercise");
  if (Date.parse(input.approval.at) > Date.parse(input.clock())) throw new Error("Business-owner approval must precede the failover");
  if (!input.authorisedOperators.includes(input.operator.id)) throw new Error(`Operator ${input.operator.id} is not authorised for failover`);
  const sleep = input.sleep ?? ((ms: number) => new Promise((r) => setTimeout(r, ms)));
  const attempts = input.journeyAttempts ?? 6;
  const group = async (verb: "show" | "set-primary", server: string) => {
    const args = ["sql", "failover-group", verb, "--name", input.failoverGroup, "--server", server,
      "--resource-group", input.resourceGroup, "--subscription", input.subscriptionId, "--output", "json"];
    const result = await input.runner("az", args);
    if (result.exitCode !== 0) throw new Error(`az sql failover-group ${verb} failed: ${result.stderr.trim()}`);
    return JSON.parse(result.stdout || "{}") as { replicationRole?: string; readWriteEndpoint?: { failoverPolicy?: string } };
  };
  // A planned failover synchronises the secondary first; --allow-data-loss is never passed.
  const moveTo = async (phase: "failover" | "failback", from: string, to: string) => {
    const initiated = input.clock();
    await group("set-primary", to);
    const after = await group("show", to);
    await input.record({ type: "sql-failover-completed", phase, from_server: from, to_server: to, initiated_at: initiated,
      completed_at: input.clock(), allow_data_loss: false, role_after: after.replicationRole ?? "Unknown" });
    if (after.replicationRole !== "Primary") throw new Error(`${to} does not hold the primary role after ${phase}`);
  };
  const journey = async (phase: Phase, role: RegionRole, tries: number) => {
    const region = role === "primary" ? input.platform.primaryRegion : input.platform.standbyRegion;
    let run: JourneyRun = { execution: "", status: "Unknown", output: null };
    for (let attempt = 1; attempt <= tries; attempt++) {
      const started = input.clock();
      try { run = await input.platform.runJourney(role); } catch (error) {
        run = { execution: "", status: `Error: ${(error as Error).message.slice(0, 300)}`, output: null };
      }
      await input.record({ type: "journey-observed", phase, region, execution: run.execution, status: run.status, attempt, started_at: started, at: input.clock(), output: run.output });
      if (run.status === "Succeeded") break;
      // Connections to the former primary are dropped at failover; the application reconnects on a later request.
      if (attempt < tries) await sleep(15_000);
    }
    return { ...run, region };
  };
  const stop = async (reason: string, status: "aborted-before-outage" | "not-restored" | "restored-with-evidence-gap") => {
    await input.record({ type: "exercise-stopped", reason, at: input.clock() });
    return { status, reason };
  };

  await input.record({ type: "exercise-opened", exercise: input.exercise, environment: input.environment, clock: input.clockKind ?? "real", at: input.clock(), synthetic_only: true, real_ria_connection: false });
  await input.record({ type: "business-owner-approval", business_owner_id: input.approval.business_owner_id, at: input.approval.at });
  const before = await group("show", input.primaryServer);
  await input.record({ type: "topology-observed", failover_group: input.failoverGroup, primary_server: input.primaryServer, standby_server: input.standbyServer,
    primary_role: before.replicationRole ?? "Unknown", failover_policy: before.readWriteEndpoint?.failoverPolicy ?? null, at: input.clock() });
  if (before.replicationRole !== "Primary") throw new Error(`${input.primaryServer} does not hold the primary role; fail back before starting an exercise`);

  const first = await journey("before-outage", "primary", 1);
  const marker = first.output?.offer_recovery?.marker;
  if (first.status !== "Succeeded" || !accepted(marker)) {
    return stop("no marker offer was acknowledged in the primary region, so nothing was failed over", "aborted-before-outage");
  }
  // An older release does not report these, and the exercise would then stop after the failover instead of before it.
  const sampled = input.sampleRecoveryPoint === false || (!!first.output?.case_reference && !!first.output.journey_cases_readable_before);
  if (first.output?.evidence_consistency?.status !== "consistent" || !sampled) {
    return stop("the primary journey did not report a consistent evidence check and its sampled record, so nothing was failed over", "aborted-before-outage");
  }

  const outage = await input.platform.injectOutage();
  await input.record({ type: "outage-injected", region: input.platform.primaryRegion, at: input.clock(), revision: outage });
  if (input.decisionDelayMs) await sleep(input.decisionDelayMs);
  await input.record({ type: "failover-initiated", actor_id: input.operator.id, actor_type: input.operator.type, authorized: true, at: input.clock() });
  await moveTo("failover", input.primaryServer, input.standbyServer);

  const standby = await journey("after-failover", "standby", attempts);
  if (standby.status !== "Succeeded") {
    await input.record({ type: "restoration-failed", region: standby.region, journey_execution: standby.execution, status: standby.status, at: input.clock() });
    return stop("the standby region did not serve the journey; SQL stays failed over and the primary tier stays stopped", "not-restored");
  }
  await input.record({ type: "workflow-restored", region: standby.region, journey_execution: standby.execution, at: input.clock() });
  const recovered = standby.output?.offer_recovery?.readable_before_marker?.latest.find((m) => m.action_id === marker!.action_id);
  if (!accepted(recovered) || recovered!.evidence_integrity !== "verified" || !accepted(standby.output?.offer_recovery?.marker) ||
      standby.output?.evidence_consistency?.status !== "consistent") {
    return stop("the acknowledged marker offer, a new acknowledgement or consistent supporting evidence was not observed after failover; the failed-over state is kept for investigation", "restored-with-evidence-gap");
  }
  if (input.failback === false) return { status: "restored" as const, reason: "failback not requested; SQL stays failed over" };

  await input.record({ type: "failback-initiated", actor_id: input.operator.id, at: input.clock() });
  await moveTo("failback", input.standbyServer, input.primaryServer);
  await input.platform.restorePrimaryTier();
  await input.record({ type: "primary-tier-restored", at: input.clock() });
  const home = await journey("after-failback", "primary", attempts);
  if (home.status !== "Succeeded") return stop("the primary region did not serve the journey after failback", "restored-with-evidence-gap");
  return { status: "restored" as const, reason: "failed over and back" };
}

export function buildRegionalRecoveryEvidence(log: RegionalEvent[]) {
  const base = buildRecoveryEvidence(log.filter((e): e is ExerciseEvent =>
    ["exercise-opened", "business-owner-approval", "outage-injected", "failover-initiated", "workflow-restored", "restoration-failed"].includes(e.type)));
  const journeys = log.filter((e): e is Extract<RegionalEvent, { type: "journey-observed" }> => e.type === "journey-observed");
  const last = (phase: Phase) => journeys.filter((j) => j.phase === phase && j.status === "Succeeded").at(-1);
  const moves = log.filter((e): e is Extract<RegionalEvent, { type: "sql-failover-completed" }> => e.type === "sql-failover-completed");
  const move = (phase: "failover" | "failback") => {
    const event = moves.find((m) => m.phase === phase);
    return event ? { from_server: event.from_server, to_server: event.to_server, initiated_at: event.initiated_at, completed_at: event.completed_at,
      seconds: Math.round((Date.parse(event.completed_at) - Date.parse(event.initiated_at)) / 1000), allow_data_loss: false, role_after: event.role_after } : null;
  };
  const outage = log.find((e): e is Extract<RegionalEvent, { type: "outage-injected" }> => e.type === "outage-injected");
  const restored = log.find((e): e is Extract<RegionalEvent, { type: "workflow-restored" }> => e.type === "workflow-restored");
  const before = last("before-outage"), after = last("after-failover"), home = last("after-failback");
  const marker = before?.output?.offer_recovery?.marker;
  const listed = (journey: typeof after, id: string | undefined) => journey?.output?.offer_recovery?.readable_before_marker?.latest.find((m) => m.action_id === id);
  const recovered = listed(after, marker?.action_id);
  // A confirmed acknowledgement: by the geo-secondary in a deployed exercise, by the labelled simulation in a local one.
  const acknowledged = accepted(marker) && ["positive-geo-secondary", "positive-simulated"].includes(marker!.secondary_confirmation);
  // The order is read from the two instants of the product's own receipt, as listed after the failover. Both are on
  // the product's clock; where either is missing the order is not shown.
  const confirmedFirst = recovered?.confirmed_at && recovered.outcome_recorded_at
    ? Date.parse(recovered.confirmed_at) <= Date.parse(recovered.outcome_recorded_at) : null;
  const sampled = before?.output?.case_reference;
  const sampledPresent = sampled && after ? after.output?.journey_cases_readable_before?.latest.includes(sampled) ?? null : null;
  const reverse = after?.output?.offer_recovery?.marker;
  const offerRecovered = !!after && accepted(recovered) && recovered!.evidence_integrity === "verified";

  return {
    ...base,
    "recovery.exercise.outcome": !outage ? null : !restored ? "not-restored"
      : offerRecovered && sampledPresent === true && accepted(reverse) && after?.output?.evidence_consistency?.status === "consistent"
        ? "restored" : "restored-with-evidence-gap",
    "recovery.submission.acknowledgement": marker && outage ? {
      submission: marker.action_id,
      secondary_confirmed_before_acknowledgement: acknowledged ? confirmedFirst : false,
      acknowledged_before_outage: acknowledged && Date.parse(marker.responded_at) < Date.parse(outage.at),
    } : null,
    "recovery.submission.recovered": marker && after ? { submission: marker.action_id, present_after_failover: accepted(recovered) } : null,
    "recovery.submission.recovered_detail": marker && after
      ? { status: recovered?.status ?? "absent", supporting_evidence_integrity: recovered?.evidence_integrity ?? null } : null,
    // The check run in each region on the state it could read; it covers evidence held in the same store only.
    "recovery.evidence_consistency": {
      before_outage: before?.output?.evidence_consistency ?? null,
      after_failover: after?.output?.evidence_consistency ?? null,
      after_failback: home?.output?.evidence_consistency ?? null,
    },
    "recovery.sql_failover": { failover: move("failover"), failback: move("failback") },
    "recovery.report.recovery_time_seconds": outage && restored ? Math.round((Date.parse(restored.at) - Date.parse(outage.at)) / 1000) : null,
    // One ordinary record written just before the outage is sampled. A planned failover synchronises first, so this
    // shows no loss in this exercise; it does not establish the recovery point of an unplanned outage.
    "recovery.report.other_records_and_supporting_evidence_rpo": sampled && outage && sampledPresent !== null ? {
      target_minutes: 15,
      status: sampledPresent ? "no-loss-observed-in-planned-failover" : "loss-observed",
      sampled_record: sampled, written_at: before!.output!.case_created_at ?? null,
      seconds_before_outage: before!.output!.case_created_at ? Math.round((Date.parse(outage.at) - Date.parse(before!.output!.case_created_at)) / 1000) : null,
      present_after_failover: sampledPresent, failover_type: "planned-without-data-loss",
      unplanned_outage_recovery_point: "not-established",
    } : base["recovery.report.other_records_and_supporting_evidence_rpo"],
    "recovery.geo.recovered_after_failover": marker && after ? {
      authorised_failover: base["recovery.exercise.failover_authority"]?.authorized_at_action === true &&
        base["recovery.exercise.failover_authority"]?.business_owner_approval_before_action === true,
      action_id: marker.action_id, offer_version: `marker-${marker.action_id}`, status: recovered?.status ?? "absent",
      supporting_evidence_accessible: recovered?.evidence_integrity === "verified",
      observed_in: { region: after.region, execution: after.execution },
    } : null,
    "recovery.geo.reverse_direction_confirmation": reverse ? {
      action_id: reverse.action_id, status: reverse.status, acknowledged: reverse.acknowledged, secondary_confirmation: reverse.secondary_confirmation,
      secondary_server: listed(home, reverse.action_id)?.secondary_server ?? null,
    } : null,
    "recovery.geo.after_failback": home ? {
      region: home.region, execution: home.execution,
      accepted_markers_readable: (home.output?.offer_recovery?.readable_before_marker?.latest ?? []).filter((m) => accepted(m)).map((m) => m.action_id),
      new_marker: home.output?.offer_recovery?.marker ? { action_id: home.output.offer_recovery.marker.action_id, status: home.output.offer_recovery.marker.status } : null,
    } : null,
    "recovery.exercise.journeys": journeys.map((j) => ({ phase: j.phase, region: j.region, execution: j.execution, status: j.status, attempt: j.attempt, at: j.at })),
  };
}
