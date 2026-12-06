// Writes one run's evidence in the layout the scenario oracle's campaign step reads (python -m oracle.campaign):
//   <root>/campaigns/<campaign>/tenders/<scenario>/<mode>/oracle-observations.json and run-record.json
// The run record carries the hash of the observations file; the oracle refuses a pair that does not match.
// Nothing here judges a contract and no expected value is ever written.
import { createHash } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";

const sha256 = (value) => createHash("sha256").update(value).digest("hex");

/** Which campaign profile and environment a local or pipeline run declares; oracle/profiles.json decides what is judged. */
export function runContext(env = process.env) {
  const pipeline = env.GITHUB_ACTIONS === "true";
  return {
    campaign_profile: env.CAMPAIGN_PROFILE ?? (pipeline ? "ci-local" : "developer-local"),
    environment_profile: env.CAMPAIGN_ENVIRONMENT ?? (pipeline ? "ci-local-loopback" : "developer-local-loopback"),
    application_version: env.CAMPAIGN_APPLICATION_VERSION ?? env.GITHUB_SHA ?? "local-checkout",
    release: env.GITHUB_SHA ?? "unreleased",
  };
}

export const observed = (surface, evidence, value, derivation, source) => ({ surface, evidence, available: true, value, derivation, source });
export const unavailable = (surface, evidence, reason, derivation) => ({ surface, evidence, available: false, reason, derivation, source: null });

/**
 * Keeps one run. `run` holds what only the caller knows: status, reason, timing, the model and its cost, and the
 * description the scenario intent is hashed from. Returns the two documents; writes them when `root` is given.
 */
export function keepRun(root, { campaignId, scenarioId, contractId, mode, driver, observations, run, context = runContext() }) {
  const document = { format: "campaign-oracle-observations/v1", contract_id: contractId, scenario_id: scenarioId, mode, pair_checks: [], observations };
  const text = JSON.stringify(document, null, 2) + "\n";
  const path = `campaigns/${campaignId}/tenders/${scenarioId}/${mode}`;
  const record = {
    campaign_id: campaignId, ...context, synthetic_only: true, scenario_id: scenarioId, scenario_intent_sha256: sha256(run.intent),
    mode, driver, contract_id: contractId, pair_checks: [], input_profile: `${scenarioId}:${sha256(run.input).slice(0, 16)}`,
    policy_version: run.policy_version, started_at: run.started_at, finished_at: run.finished_at, duration_seconds: run.duration_seconds,
    status: run.status, reason: run.reason, model: run.model ?? null,
    model_runtime_status: mode === "scripted" ? "not-applicable" : run.model ? "configured" : "not-configured",
    cost: { currency: null, amount: null, model_calls: run.model_calls ?? 0, input_tokens: mode === "model-driven" ? run.input_tokens ?? 0 : null,
      output_tokens: mode === "model-driven" ? run.output_tokens ?? 0 : null, compute_seconds: run.duration_seconds },
    repetitions: 1,
    uncertainty: "One repetition per mode; no variance, statistical significance or production reliability is estimated or claimed",
    evidence: { oracle_observations: { reference: `${path}/oracle-observations.json`, sha256: sha256(text), bytes: Buffer.byteLength(text) } },
    evidence_protection: "write-once-by-convention-not-independently-protected", ...(run.details ?? {}),
  };
  if (root) {
    mkdirSync(resolve(root, path), { recursive: true });
    writeFileSync(resolve(root, path, "oracle-observations.json"), text, { flag: "wx" });
    writeFileSync(resolve(root, path, "run-record.json"), JSON.stringify(record, null, 2) + "\n", { flag: "wx" });
  }
  return { observations: document, run: record };
}
