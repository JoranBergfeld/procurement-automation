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
