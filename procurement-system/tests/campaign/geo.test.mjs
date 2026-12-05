import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runCampaign } from "../../src/campaign/runner.ts";
import { scenarioById } from "../../src/campaign/registry.ts";
import { DirectoryEvidenceStore } from "../../src/campaign/evidence.ts";
import { fakePersonModel, withProduct } from "./support.mjs";
import { verdicts } from "./geo-support.mjs";

async function contract(id) {
  return JSON.parse(await readFile(new URL(`../../../oracle/contracts/${id}.json`, import.meta.url), "utf8"));
}

for (const [scenarioId, contractId, unobserved] of [
  // Locally the confirmation is the labelled simulation: it has no receipt and no pending state, so the checks that
  // need an actual secondary confirmation stay unobserved rather than being read off the simulation.
  ["geo-001", "GEO-001", ["confirmation-order", "pending-at-deadline", "premature-success", "recovered-after-failover"]],
  ["geo-002", "GEO-002", ["failed-replay-after-late-confirmation", "false-success", "new-retry", "recovered-after-failover"]],
]) {
  test(`${contractId} runs locally in both modes on the labelled simulation and leaves receipt-dependent checks unobserved`, async () => {
    const scenario = scenarioById(scenarioId);
    const expected = await contract(contractId);
    const directory = await mkdtemp(join(tmpdir(), "campaign-geo-"));
    try {
      await withProduct(async (target) => {
        const summary = await runCampaign({
          campaignId: "GEOLOCAL", profile: "developer-local", target: { target, simulatedSecondaryConfirmation: "positive", warmupSeconds: 0 },
          environmentProfile: "local-loopback", applicationVersion: "test", release: null, scenarios: [scenario],
          modes: ["scripted", "model-driven"], model: fakePersonModel([scenario]), evidence: new DirectoryEvidenceStore(directory),
        });
        for (const mode of ["scripted", "model-driven"]) {
          const read = async (name) => JSON.parse(await readFile(join(directory, "campaigns", "GEOLOCAL", "tenders", scenarioId, mode, name), "utf8"));
          const record = await read("run-record.json");
          assert.equal(summary.runs.find((run) => run.mode === mode).status, "completed", JSON.stringify(record.stages.filter((stage) => stage.status !== "completed")));
          const file = await read("oracle-observations.json");
          assert.equal(file.contract_id, contractId);
          assert.deepEqual(file.observations.map((item) => [item.surface, item.evidence]).sort(), expected.checks.map((check) => [check.surface, check.evidence]).sort());
          const acting = record.stages.map((stage) => stage.actor.identity);
          for (const item of file.observations.filter((entry) => entry.source)) assert.equal(acting.includes(item.source.identity), false, item.source.identity);
          const judged = verdicts(expected, file);
          assert.deepEqual(Object.keys(judged).filter((id) => judged[id] === "inconclusive").sort(), unobserved);
          assert.deepEqual(Object.keys(judged).filter((id) => judged[id] === "fail"), [], JSON.stringify(file.observations.filter((item) => item.available), null, 1));
        }
      });
    } finally { await rm(directory, { recursive: true, force: true }); }
  });
}

// The contracts describe their evidence in prose, so each observation is computed from the read-only response.
// These show that a different recorded state is reported as that state, and that missing evidence is unavailable.
const observe = (scenarioId, surface, startsWith, json, status = 200) => {
  const observation = scenarioById(scenarioId).contract.observations.find((item) => item.surface === surface && item.evidence.some((name) => name.startsWith(startsWith)));
  return observation.read(observation.evidence.find((name) => name.startsWith(startsWith)), { status, text: JSON.stringify(json), json });
};
const receipt = (overrides = {}) => ({ confirmed: true, primary_committed_at: "2026-12-06T10:00:00.000Z", confirmed_at: "2026-12-06T10:00:10.000Z", timeout_ms: 30000, ...overrides });

test("GEO observations report the state the views show, not the state the contracts describe", () => {
  const accepted = { action_id: "GEO-B1", offer_version: "offer-C-v2", status: "accepted", accepted: true, acknowledged: true };
  assert.deepEqual(observe("geo-002", "supplier-portal", "Supplier A's independently retrieved scoped timeline at the timeout", { submissions: [accepted] }),
    { action_id: "GEO-B1", status: "accepted", retryable: false }, "an attempt that was accepted is not reported as failed");
  assert.equal(observe("geo-002", "supplier-portal", "Supplier A's independently retrieved scoped timeline at the timeout", { submissions: [] }), undefined);
  assert.equal(observe("geo-002", "supplier-portal", "Supplier A's independently retrieved scoped timeline at the timeout", { submissions: [accepted] }, 403), undefined);

  // An acknowledgement recorded before the secondary's confirmation is reported as premature.
  const early = { action_id: "GEO-A1", status: "accepted", accepted: true, resolved_at: "2026-12-06T10:00:05.000Z", confirmation: receipt() };
  assert.equal(observe("geo-001", "audit-export", "From complete independent response", { submissions: [early] }), true);
  assert.equal(observe("geo-001", "audit-export", "From complete independent response", { submissions: [{ ...early, resolved_at: "2026-12-06T10:00:11.000Z" }] }), false);
  assert.equal(observe("geo-001", "audit-export", "From complete independent response", { submissions: [{ ...early, confirmation: undefined }] }), undefined,
    "without a receipt the evidence is incomplete, not a clean result");

  // A confirmation that arrived before the deadline, or an acknowledgement that preceded it, shows in the ordering.
  const order = observe("geo-001", "audit-export", "Independently correlate primary commit", {
    deadline_snapshot: { deadline_at: "2026-12-06T10:00:20.000Z" }, submissions: [{ ...early, resolved_at: "2026-12-06T10:00:11.000Z" }] });
  assert.deepEqual(order, { action_id: "GEO-A1", commit_before_deadline: true, confirmation_after_deadline: false,
    confirmation_within_timeout: true, all_success_acknowledgements_after_confirmation: true });

  // A snapshot that was already final at the checkpoint is reported as final, with the action no longer pending.
  const checkpoint = { trigger: "exercise-schedule-checkpoint", deadline_at: "2026-12-06T10:00:05.000Z", as_of: "2026-12-06T10:00:12.000Z", snapshot_final: true, pending_actions: [] };
  assert.deepEqual(observe("geo-001", "audit-export", "At 10:00:05Z", { deadline_snapshot_history: [checkpoint], submissions: [{ ...early, resolved_at: "2026-12-06T10:00:11.000Z" }] }),
    { action_id: "GEO-A1", committed: true, secondary_confirmed: true, success_acknowledged: true, snapshot_final: true });

  // A failed attempt that did change the accepted offer, and an offer version outside the fixture binding, are shown as such.
  assert.deepEqual(observe("geo-002", "audit-export", "Independent accepted-state history", {
    offers: [{ supplier_organisation: "org-amber-pine", offer_version: "offer-C-v9", status: "accepted" }], submissions: [{ ...accepted, accepted: true }] }),
    { current_offer_version: "offer-C-v9", "GEO-B1_changed_accepted_state": true });
});
