// Turns a recovery exercise log into the observation file the oracle step reads for contract DEPLOY-002. Only the
// checks' surface and evidence names are listed here; what the contract expects is never read or copied. The drill
// is one operator-run exercise on a real clock, so its observations differ from the contract's controlled-clock
// fixture wherever the contract fixes times, identifiers or an outcome; the oracle reports that, this file does not.
import { createHash } from "node:crypto";
import { buildRegionalRecoveryEvidence, type RegionalEvent } from "./regional-recovery.ts";

// [surface, evidence] of every DEPLOY-002 check, verbatim.
export const DEPLOY_002_CHECKS: [string, string][] = [
  [
    "audit-export",
    "recovery.exercise.failover_authority"
  ],
  [
    "audit-export",
    "recovery.exercise.timestamps"
  ],
  [
    "audit-export",
    "recovery.exercise.outcome"
  ],
  [
    "audit-export",
    "recovery.submission.acknowledgement"
  ],
  [
    "audit-export",
    "recovery.submission.recovered"
  ],
  [
    "kpi-view",
    "recovery.report.recovery_time"
  ],
  [
    "kpi-view",
    "recovery.report.other_records_and_supporting_evidence_rpo"
  ],
  [
    "kpi-view",
    "recovery.report.ledger_digest"
  ],
  [
    "kpi-view",
    "recovery.report.recovery_time.status"
  ],
  [
    "kpi-view",
    "recovery.report.other_records_and_supporting_evidence_rpo.status"
  ],
  [
    "kpi-view",
    "recovery.report.production_sla_proven"
  ],
  [
    "kpi-view",
    "recovery.report.ledger_digest.sla_backed_15_minute_guarantee"
  ],
  [
    "audit-export",
    "recovery.exercise.real_data_or_live_ria_connection_observed"
  ]
];

// An evidence name is a selector, optionally followed by a path into its value.
function select(evidence: Record<string, unknown>, name: string): unknown {
  const key = Object.keys(evidence).filter((candidate) => name === candidate || name.startsWith(`${candidate}.`))
    .sort((a, b) => b.length - a.length)[0];
  if (!key) return undefined;
  let value: any = evidence[key];
  for (const part of name.slice(key.length).split(".").filter(Boolean)) {
    if (value === null || typeof value !== "object" || !Object.hasOwn(value, part)) return undefined;
    value = value[part];
  }
  return value;
}

export function recoveryOracleObservations(log: RegionalEvent[], source: { identity: string; path: string; logText: string }) {
  const evidence = buildRegionalRecoveryEvidence(log) as Record<string, unknown>;
  const reference = { identity: source.identity, path: source.path, http_status: null,
    response_sha256: createHash("sha256").update(source.logText).digest("hex") };
  return {
    format: "campaign-oracle-observations/v1", contract_id: "DEPLOY-002", scenario_id: "deploy-002-regional-recovery-exercise",
    // One operator-run drill; there is no model-driven counterpart of a failover.
    mode: "scripted", pair_checks: [],
    observations: DEPLOY_002_CHECKS.map(([surface, name]) => {
      const value = select(evidence, name);
      return value === undefined || value === null
        ? { surface, evidence: name, available: false, reason: "the exercise log does not establish this selector", source: null }
        : { surface, evidence: name, available: true, value, source: reference };
    }),
  };
}

const SCENARIO = "deploy-002-regional-recovery-exercise";

/**
 * The same observations laid out as one campaign with one scripted run, so the campaign oracle step can judge the
 * drill unchanged: `python -m campaign_oracle --evidence-dir <dir> --output-dir <out>`. Returns file paths relative
 * to that directory. A drill that did not restore the workflow is an incomplete journey, whatever it observed.
 */
export function recoveryCampaignEvidence(log: RegionalEvent[], options: {
  campaignId: string; operator: string; operatorType: string; environment: string; applicationVersion: string; logText: string; restored: boolean; reason: string;
}): Record<string, string> {
  if (!/^[A-Za-z0-9][A-Za-z0-9-]{0,60}$/.test(options.campaignId)) throw new Error("The exercise id must be letters, digits and hyphens to name its evidence directory");
  const run = `tenders/${SCENARIO}/scripted`;
  const observations = JSON.stringify(recoveryOracleObservations(log, { identity: options.operator, path: `${run}/observations.json`, logText: options.logText }), null, 2);
  const sha = (text: string) => createHash("sha256").update(text).digest("hex");
  const opened = log.find((event) => event.type === "exercise-opened"), last = log.at(-1);
  const at = (event: RegionalEvent | undefined) => event && "at" in event ? Date.parse(String(event.at)) : NaN;
  const duration = Number.isFinite(at(opened)) && Number.isFinite(at(last)) ? Math.round((at(last) - at(opened)) / 1000) : null;
  const evidence = {
    oracle_observations: { reference: `campaigns/${options.campaignId}/${run}/oracle-observations.json`, sha256: sha(observations) },
    observations: { reference: `campaigns/${options.campaignId}/${run}/observations.json`, sha256: sha(options.logText) },
  };
  const record = {
    synthetic_only: true, campaign_id: options.campaignId, scenario_id: SCENARIO, contract_id: "DEPLOY-002", mode: "scripted",
    status: options.restored ? "completed" : "incomplete", reason: options.restored ? null : options.reason,
    workspace: "not-applicable", environment_profile: `${options.environment}-regional-sql-failover`,
    application_version: options.applicationVersion, policy_version: "not-applicable", input_profile: "regional-recovery-exercise-real-clock",
    // The contract's actor surface is the officer portal; a real failover is an operator action through the Azure CLI.
    surface: "azure-cli-and-private-regional-journeys", browser: "not-used", model: null, model_runtime_status: "not-applicable",
    duration_seconds: duration, repetitions: 1, uncertainty: null,
    cost: { currency: null, amount: null, input_tokens: null, output_tokens: null, compute_seconds: null },
    stages: [{ id: "regional-recovery-exercise", status: options.restored ? "completed" : "incomplete",
      actor: { role: "recovery-operator", identity: options.operator, type: options.operatorType },
      actions: log.map((event) => ({ operation: "phase" in event ? `${event.type}:${event.phase}` : event.type })) }],
    evidence,
  };
  const summary = {
    synthetic_only: true, campaign_id: options.campaignId, campaign_profile: "regional-recovery-exercise",
    status: record.status, runs: [{ scenario_id: SCENARIO, mode: "scripted", status: record.status, evidence }],
  };
  const root = `campaigns/${options.campaignId}`;
  return {
    [`${root}/summary.json`]: JSON.stringify(summary, null, 2),
    [`${root}/${run}/run-record.json`]: JSON.stringify(record, null, 2),
    [`${root}/${run}/oracle-observations.json`]: observations,
    [`${root}/${run}/observations.json`]: options.logText,
  };
}
