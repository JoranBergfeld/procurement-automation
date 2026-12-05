// Lays a real recovery drill out as measured evidence beside the campaign's evidence. A drill on a real clock is not
// bound to an oracle contract: contract DEPLOY-002 fixes a controlled clock and is judged only on the product's
// controlled-clock exercise in the local simulation. The oracle step therefore lists a drill as unjudged, with what
// it measured.
import { createHash } from "node:crypto";
import { buildRegionalRecoveryEvidence, type RegionalEvent } from "./regional-recovery.ts";

const SCENARIO = "regional-recovery-drill";

/**
 * Files for one campaign with one unjudged run, relative to an evidence directory that
 * `python -m campaign_oracle --evidence-dir <dir>` can read. A drill that stopped early is an incomplete journey.
 */
export function recoveryCampaignEvidence(log: RegionalEvent[], options: {
  campaignId: string; operator: string; operatorType: string; environment: string; applicationVersion: string; logText: string; restored: boolean; reason: string;
}): Record<string, string> {
  if (!/^[A-Za-z0-9][A-Za-z0-9-]{0,60}$/.test(options.campaignId)) throw new Error("The exercise id must be letters, digits and hyphens to name its evidence directory");
  const run = `tenders/${SCENARIO}/scripted`;
  const opened = log.find((event) => event.type === "exercise-opened"), last = log.at(-1);
  const at = (event: RegionalEvent | undefined) => event && "at" in event ? Date.parse(String(event.at)) : NaN;
  const duration = Number.isFinite(at(opened)) && Number.isFinite(at(last)) ? Math.round((at(last) - at(opened)) / 1000) : null;
  const evidence = {
    observations: { reference: `campaigns/${options.campaignId}/${run}/observations.json`, sha256: createHash("sha256").update(options.logText).digest("hex") },
  };
  const record = {
    synthetic_only: true, campaign_id: options.campaignId, scenario_id: SCENARIO, contract_id: null, mode: "scripted",
    status: options.restored ? "completed" : "incomplete", reason: options.restored ? null : options.reason,
    evidence_kind: "measured-real-clock-drill", not_judged: "a real drill is measured evidence outside contract DEPLOY-002, which is judged on a controlled clock",
    workspace: "not-applicable", environment_profile: `${options.environment}-regional-sql-failover`,
    application_version: options.applicationVersion, policy_version: "not-applicable", input_profile: "regional-recovery-drill-real-clock",
    surface: "azure-cli-and-private-regional-journeys", browser: "not-used", model: null, model_runtime_status: "not-applicable",
    duration_seconds: duration, repetitions: 1, uncertainty: null,
    cost: { currency: null, amount: null, input_tokens: null, output_tokens: null, compute_seconds: null },
    stages: [{ id: "regional-recovery-drill", status: options.restored ? "completed" : "incomplete",
      actor: { role: "recovery-operator", identity: options.operator, type: options.operatorType },
      actions: log.map((event) => ({ operation: "phase" in event ? `${event.type}:${event.phase}` : event.type })) }],
    // What the drill measured, as the oracle step's unjudged listing shows it.
    lifecycle_facts: buildRegionalRecoveryEvidence(log),
    evidence,
  };
  const summary = {
    synthetic_only: true, campaign_id: options.campaignId, campaign_profile: "regional-recovery-drill",
    status: record.status, runs: [{ scenario_id: SCENARIO, mode: "scripted", status: record.status, evidence }],
  };
  const root = `campaigns/${options.campaignId}`;
  return {
    [`${root}/summary.json`]: JSON.stringify(summary, null, 2),
    [`${root}/${run}/run-record.json`]: JSON.stringify(record, null, 2),
    [`${root}/${run}/observations.json`]: options.logText,
  };
}
