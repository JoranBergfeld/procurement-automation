import { createHash } from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";
import type { DatabaseSync } from "node:sqlite";
import {
  buildRegionalRecoveryEvidence, runRegionalRecoveryExercise,
  type JourneyOutput, type JourneyRun, type MarkerRecord, type RecoveryPlatform, type RegionalEvent, type RegionRole,
} from "../deployment/regional-recovery.ts";
import { evidenceConsistency } from "./evidence-consistency.ts";
import { offerAudit, offerConfirmationPolicy } from "./offers.ts";
import { hasRecoveryRole, recoveryProbe, recordRecoveryMarker } from "./recovery-probe.ts";

// A controlled-clock recovery exercise. The product's own exercise logic runs on a simulated clock against simulated
// infrastructure: a failover group whose roles move when asked, and regional journeys that use this workspace's real
// offer lifecycle under the labelled local simulation. Authorisation, approval order, the event record and every
// conclusion are the same code as a real exercise. It is a simulation of time and infrastructure, never a drill, and
// it exists only where the labelled local simulation does.
export const CONTROLLED_EXERCISE_FORMAT = "controlled-recovery-exercise/v1";
const EVIDENCE_KIND = "controlled-clock-simulation";
const ID = /^[A-Za-z0-9][A-Za-z0-9-]{2,80}$/;
type Row = Record<string, any>;

export type ControlledExercise = {
  format: typeof CONTROLLED_EXERCISE_FORMAT;
  exercise: string;
  environment: string;
  regions: { primary: string; standby: string };
  // Who may initiate the failover, and what kind of actor each is.
  authorised_operators: { id: string; type: string }[];
  business_owner: string;
  clock: { opened_at: string; approval_at: string; outage_at: string; failover_initiated_at: string; workflow_restored_at: string };
  // The submission acknowledged before the outage, whose survival the exercise checks.
  seeded_submission: { id: string };
  // Whether an ordinary record is sampled to indicate the recovery point of other records.
  recovery_point_evidence_for_other_records: "available" | "unavailable";
};

export function initRecoverySimulation(db: DatabaseSync): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS recovery_exercises (
      exercise_id TEXT PRIMARY KEY, definition_json TEXT NOT NULL, definition_sha256 TEXT NOT NULL, opened_by TEXT NOT NULL,
      approval_json TEXT, status TEXT NOT NULL, result_json TEXT
    );
    CREATE TABLE IF NOT EXISTS recovery_exercise_events (
      id INTEGER PRIMARY KEY, exercise_id TEXT NOT NULL REFERENCES recovery_exercises(exercise_id), event_json TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS recovery_exercise_refusals (
      id INTEGER PRIMARY KEY, exercise_id TEXT NOT NULL REFERENCES recovery_exercises(exercise_id), actor_id TEXT NOT NULL,
      status TEXT NOT NULL, reason TEXT NOT NULL
    );
  `);
}

function json(res: ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" });
  res.end(JSON.stringify(body));
}

async function form(req: IncomingMessage): Promise<URLSearchParams> {
  let body = "";
  for await (const chunk of req) {
    body += chunk;
    if (body.length > 20000) throw new Error("Request too large");
  }
  return new URLSearchParams(body);
}

function parseDefinition(text: string): ControlledExercise | undefined {
  let value: any;
  try { value = JSON.parse(text); } catch { return undefined; }
  const text_ = (item: unknown) => typeof item === "string" && item.length > 0 && item.length <= 100;
  const clock = value?.clock ?? {};
  const instants = ["opened_at", "approval_at", "outage_at", "failover_initiated_at", "workflow_restored_at"].map((name) => Date.parse(clock[name]));
  const ordered = instants.every(Number.isFinite) && instants[0] <= instants[1] && instants[1] < instants[2] &&
    instants[2] <= instants[3] && instants[3] <= instants[4];
  const valid = value?.format === CONTROLLED_EXERCISE_FORMAT && ID.test(String(value.exercise)) && text_(value.environment) &&
    text_(value.regions?.primary) && text_(value.regions?.standby) && text_(value.business_owner) && ID.test(String(value.seeded_submission?.id)) &&
    Array.isArray(value.authorised_operators) && value.authorised_operators.length > 0 &&
    value.authorised_operators.every((operator: any) => text_(operator?.id) && text_(operator?.type)) &&
    ["available", "unavailable"].includes(value.recovery_point_evidence_for_other_records) && ordered;
  return valid ? value as ControlledExercise : undefined;
}

// The simulated clock only moves forward, and labels instants the way the exercise definition writes them.
function controlledClock(start: string) {
  let now = Date.parse(start);
  return {
    label: () => new Date(now).toISOString().replace(".000Z", "Z"),
    advanceTo(instant: string) { now = Math.max(now, Date.parse(instant)); },
    advance(ms: number) { now += ms; },
  };
}

function markers(db: DatabaseSync): MarkerRecord[] {
  const probe = recoveryProbe(db);
  if (!probe) throw new Error("Recovery probe is not configured");
  const audit = offerAudit(db, probe.tender_id) as { submissions: Row[] };
  return audit.submissions.map((item) => ({
    action_id: item.action_id, status: item.status, acknowledged: item.acknowledged === true, secondary_confirmation: item.secondary_confirmation,
    evidence_integrity: item.protected_evidence?.integrity ?? null, primary_committed_at: null, secondary_server: null,
    confirmed_at: (item.simulated_confirmation ?? item.confirmation)?.confirmed_at ?? null, outcome_recorded_at: item.resolved_at ?? null,
  }));
}

// What one region's journey does and reads, on this workspace's own records.
function journey(db: DatabaseSync, definition: ControlledExercise, role: RegionRole, actor: string, clock: ReturnType<typeof controlledClock>): JourneyOutput {
  const sampling = definition.recovery_point_evidence_for_other_records === "available";
  const samples = () => (db.prepare("SELECT reference FROM cases WHERE reference LIKE 'CONTROLLED-SAMPLE-%' ORDER BY reference").all() as Row[]).map((row) => String(row.reference));
  const readableCases = samples();
  const readable = markers(db);
  const sample = `CONTROLLED-SAMPLE-${definition.exercise}-${role === "primary" ? "BEFORE" : "AFTER"}`;
  const at = clock.label();
  if (sampling) db.prepare("INSERT OR IGNORE INTO cases VALUES (?, 'Synthetic controlled-exercise sample record', ?, 1, ?)").run(sample, actor, at);
  const actionId = role === "primary" ? definition.seeded_submission.id : `${definition.seeded_submission.id}-AFTER-FAILOVER`;
  const submitted = recordRecoveryMarker(db, actionId, actor, "positive");
  const consistency = evidenceConsistency(db);
  return {
    status: "succeeded",
    ...(sampling ? { case_reference: sample, case_created_at: at, journey_cases_readable_before: { total: readableCases.length, latest: readableCases.slice(-10) } } : {}),
    evidence_consistency: { status: consistency.status, decisions_checked: consistency.decisions_checked, checked_at: at,
      inconsistency_count: consistency.inconsistencies.length, inconsistencies: consistency.inconsistencies.slice(0, 10) },
    offer_recovery: {
      status: String(submitted.body.status), confirmation_mode: "simulated",
      marker: { action_id: actionId, http_status: submitted.status, status: String(submitted.body.status), acknowledged: submitted.body.acknowledged === true,
        secondary_confirmation: String(submitted.body.secondary_confirmation), submitted_at: at, responded_at: at },
      readable_before_marker: { total: readable.length, accepted: readable.filter((item) => item.status === "accepted").length, latest: readable.slice(-10) },
    },
  };
}

async function run(db: DatabaseSync, definition: ControlledExercise, approval: { business_owner_id: string; at: string } | undefined, actor: string) {
  const clock = controlledClock(approval?.at ?? definition.clock.opened_at);
  const servers = { primary: "simulated-primary-server", standby: "simulated-standby-server" };
  let primary = servers.primary;
  let executions = 0;
  const platform: RecoveryPlatform = {
    primaryRegion: definition.regions.primary, standbyRegion: definition.regions.standby,
    async injectOutage() { clock.advanceTo(definition.clock.outage_at); return "simulated outage of the primary region"; },
    async restorePrimaryTier() {},
    async runJourney(role): Promise<JourneyRun> {
      // The schedule states when the workflow is restored; the standby journey completes at that instant.
      if (role === "standby") clock.advanceTo(definition.clock.workflow_restored_at);
      return { execution: `simulated-journey-${++executions}`, status: "Succeeded", output: journey(db, definition, role, actor, clock) };
    },
  };
  const events: RegionalEvent[] = [];
  const registered = definition.authorised_operators.find((operator) => operator.id === actor);
  const result = await runRegionalRecoveryExercise({
    exercise: definition.exercise, environment: definition.environment, subscriptionId: "simulated", resourceGroup: "simulated",
    operator: { id: actor, type: registered?.type ?? "unregistered" }, authorisedOperators: definition.authorised_operators.map((operator) => operator.id),
    approval, failoverGroup: "simulated-failover-group", primaryServer: servers.primary, standbyServer: servers.standby, platform,
    runner: async (_command, args) => {
      const server = args[args.indexOf("--server") + 1];
      if (args.includes("set-primary")) primary = server;
      return { exitCode: 0, stdout: JSON.stringify({ replicationRole: server === primary ? "Primary" : "Secondary", readWriteEndpoint: { failoverPolicy: "Manual" } }), stderr: "" };
    },
    clock: clock.label, sleep: async (ms) => clock.advance(ms), record: (event) => { events.push(event); },
    clockKind: "controlled", failback: false, journeyAttempts: 1,
    decisionDelayMs: Date.parse(definition.clock.failover_initiated_at) - Date.parse(definition.clock.outage_at),
    sampleRecoveryPoint: definition.recovery_point_evidence_for_other_records === "available",
  });
  return { result, events };
}

function view(db: DatabaseSync, exercise: Row) {
  const events = (db.prepare("SELECT event_json FROM recovery_exercise_events WHERE exercise_id = ? ORDER BY id").all(exercise.exercise_id) as Row[])
    .map((row) => JSON.parse(String(row.event_json)) as RegionalEvent);
  return {
    evidence_kind: EVIDENCE_KIND, synthetic_only: true, exercise: exercise.exercise_id, status: exercise.status,
    definition_sha256: exercise.definition_sha256, approval: exercise.approval_json ? JSON.parse(String(exercise.approval_json)) : null,
    result: exercise.result_json ? JSON.parse(String(exercise.result_json)) : null,
    refusals: db.prepare("SELECT actor_id, status, reason FROM recovery_exercise_refusals WHERE exercise_id = ? ORDER BY id").all(exercise.exercise_id),
    evidence: buildRegionalRecoveryEvidence(events) as Record<string, unknown>, events,
  };
}

export async function handleRecoverySimulation(
  db: DatabaseSync, req: IncomingMessage, res: ServerResponse, url: URL, user: string,
): Promise<boolean> {
  const route = /^(\/audit|\/reporting)?\/recovery\/controlled-exercises(?:\/([A-Za-z0-9-]+)(?:\/(approval|failover))?)?$/.exec(url.pathname);
  if (!route) return false;
  const [, surface, id, action] = route;
  const exercise = id ? db.prepare("SELECT * FROM recovery_exercises WHERE exercise_id = ?").get(id) as Row | undefined : undefined;
  if (surface) {
    if (req.method !== "GET" || !hasRecoveryRole(db, user, "observer")) { json(res, 403, { status: "denied" }); return true; }
    if (!exercise) { json(res, 404, { status: "unknown-exercise" }); return true; }
    const full = view(db, exercise);
    if (surface === "/audit") json(res, 200, full);
    else json(res, 200, { evidence_kind: full.evidence_kind, synthetic_only: true, exercise: full.exercise,
      report: Object.fromEntries(Object.entries(full.evidence).filter(([name]) => name.startsWith("recovery.report."))) });
    return true;
  }
  if (req.method !== "POST") { json(res, 405, { status: "method-not-allowed" }); return true; }
  // A controlled clock is only meaningful beside the labelled local simulation; a deployed environment runs real drills.
  if (offerConfirmationPolicy().kind !== "simulated") { json(res, 409, { status: "controlled-exercise-needs-the-local-simulation" }); return true; }
  if (!id) {
    if (!hasRecoveryRole(db, user, "controller")) { json(res, 403, { status: "denied" }); return true; }
    const text = (await form(req)).get("definition") ?? "";
    const definition = parseDefinition(text);
    if (!definition) { json(res, 400, { status: "invalid-exercise-definition" }); return true; }
    if (db.prepare("SELECT 1 FROM recovery_exercises WHERE exercise_id = ?").get(definition.exercise)) { json(res, 409, { status: "exercise-exists" }); return true; }
    db.prepare("INSERT INTO recovery_exercises (exercise_id, definition_json, definition_sha256, opened_by, status) VALUES (?, ?, ?, ?, 'opened')")
      .run(definition.exercise, JSON.stringify(definition), createHash("sha256").update(text).digest("hex"), user);
    json(res, 201, { status: "opened", exercise: definition.exercise, evidence_kind: EVIDENCE_KIND });
    return true;
  }
  if (!exercise) { json(res, 404, { status: "unknown-exercise" }); return true; }
  const definition = JSON.parse(String(exercise.definition_json)) as ControlledExercise;
  if (exercise.status === "completed") { json(res, 409, { status: "exercise-already-run" }); return true; }
  if (action === "approval") {
    if (user !== definition.business_owner) { json(res, 403, { status: "denied" }); return true; }
    const approval = { business_owner_id: user, at: definition.clock.approval_at };
    db.prepare("UPDATE recovery_exercises SET approval_json = ?, status = 'approved' WHERE exercise_id = ?").run(JSON.stringify(approval), id);
    json(res, 201, { status: "approved", exercise: id, approved_at: approval.at });
    return true;
  }
  if (action !== "failover") { json(res, 405, { status: "method-not-allowed" }); return true; }
  const approval = exercise.approval_json ? JSON.parse(String(exercise.approval_json)) as { business_owner_id: string; at: string } : undefined;
  let outcome: Awaited<ReturnType<typeof run>>;
  try {
    outcome = await run(db, definition, approval, user);
  } catch (error) {
    // The exercise itself refuses a failover without prior approval or by an operator outside the authorised list.
    const reason = (error as Error).message;
    const status = /approval/i.test(reason) ? "approval-missing" : /not authorised/.test(reason) ? "operator-not-authorised" : undefined;
    if (!status) throw error;
    db.prepare("INSERT INTO recovery_exercise_refusals (exercise_id, actor_id, status, reason) VALUES (?, ?, ?, ?)").run(id, user, status, reason);
    json(res, status === "approval-missing" ? 409 : 403, { status, reason, exercise: id });
    return true;
  }
  const insert = db.prepare("INSERT INTO recovery_exercise_events (exercise_id, event_json) VALUES (?, ?)");
  for (const event of outcome.events) insert.run(id, JSON.stringify(event));
  db.prepare("UPDATE recovery_exercises SET status = 'completed', result_json = ? WHERE exercise_id = ?").run(JSON.stringify(outcome.result), id);
  json(res, 201, { status: outcome.result.status, exercise: id, evidence_kind: EVIDENCE_KIND });
  return true;
}
