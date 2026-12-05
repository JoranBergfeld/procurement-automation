import { test } from "node:test";
import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

// Each test file is its own process, so this selects the deployed storage mode for these journeys only.
process.env.WORKSPACE_STORAGE = "azure-sql-checkpoint";
process.env.OFFER_CONFIRMATION_RESOLUTION_GRACE_MS = "100";

const { regionalDatastore } = await import("../support/regional-datastore.mjs");
const { openCheckpointWorkspace } = await import("../../src/storage/checkpoint.ts");
const { initializeWorkspace } = await import("../../src/storage/initialize.ts");
const { createOfficerServer } = await import("../../src/officer-workspace/server.ts");

const caseId = "SYN-LIMIT-002";
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function environment(run, { mode = "geo-secondary", timeoutMs = 5000, hasSecondary = true } = {}) {
  if (mode) process.env.OFFER_CONFIRMATION_MODE = mode; else delete process.env.OFFER_CONFIRMATION_MODE;
  process.env.OFFER_CONFIRMATION_TIMEOUT_MS = String(timeoutMs);
  const directory = await mkdtemp(join(tmpdir(), "procurement-geo-"));
  const path = join(directory, "seed.sqlite");
  const db = new DatabaseSync(path);
  initializeWorkspace(db);
  db.close();
  const datastore = regionalDatastore(await readFile(path), { hasSecondary });
  const store = await openCheckpointWorkspace(datastore.repository, initializeWorkspace);
  const server = createOfficerServer(store);
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    await request(base, `/limits/${caseId}/publish`, "officer-case-001", {
      policy_version: "policy-limits-v7", maximum_total_value_eur: "85000", maximum_negotiation_adjustment_eur: "12000",
    });
    await request(base, "/access/grants", "admin-amber-pine", {
      subject: "agent-amber-pine-01", organisation: "org-amber-pine", case: caseId, action: "submit-offer",
    });
    await session(base, "agent-amber-pine-01");
    await session(base, "auditor-limit-002");
    await run({ base, datastore, store });
  } finally {
    datastore.resumeReplication();
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
    await store.close();
    await rm(directory, { recursive: true, force: true });
  }
}

// Signing in and issuing the gateway token are their own commits, so each session is prepared once and a
// supplier action is exactly one request.
const sessions = new Map();
async function session(base, identity) {
  const key = `${base} ${identity}`;
  if (!sessions.has(key)) {
    const login = await fetch(`${base}/login?identity=${encodeURIComponent(identity)}`, { redirect: "manual" });
    const cookie = login.headers.get("set-cookie")?.split(";")[0] ?? `mock_session=${identity}`;
    const issued = identity.startsWith("agent-")
      ? await fetch(`${base}/mock/xroad-token?member=org-amber-pine`, { headers: { cookie } }) : undefined;
    sessions.set(key, { cookie, ...(issued?.ok ? { "x-mock-xroad-token": (await issued.json()).token } : {}) });
  }
  return sessions.get(key);
}

async function request(base, path, identity, data, headers = {}) {
  return fetch(base + path, {
    method: data ? "POST" : "GET",
    headers: {
      ...(await session(base, identity)), ...headers,
      ...(data ? { "content-type": "application/x-www-form-urlencoded" } : {}),
    },
    body: data ? new URLSearchParams(data) : undefined,
    redirect: "manual",
  });
}

const revision = (actionId) => ({
  action_id: actionId, offer_version: "offer-C-v2", signed_version: "offer-C-v2", amount_eur: "53000",
  evidence_ids: "evidence-C-v2-spec,evidence-C-v2-price", confidential_content: "SYNTHETIC-CONFIDENTIAL-OFFER-C-REV2-1d6b73",
});
const submit = (base, actionId, headers) => request(base, `/gateway/v1/cases/${caseId}/offers`, "agent-amber-pine-01", revision(actionId), headers);
const audit = async (base) => (await request(base, `/audit/offers/${caseId}`, "auditor-limit-002")).json();
const attempt = async (base, actionId) => (await audit(base)).submissions.find((s) => s.action_id === actionId);
const currentOffer = async (base) => (await audit(base)).offers.find((o) => o.supplier_organisation === "org-amber-pine" && o.current)?.offer_version;

test("a revision is acknowledged only after the geo-secondary holds its committed checkpoint", async () => {
  await environment(async ({ base, datastore }) => {
    datastore.holdReplication();
    let released = false;
    const pending = submit(base, "GEO-A1").then((response) => { released = true; return response; });
    await sleep(150);
    assert.equal(released, false, "no response is released while the secondary lacks the commit");
    const waiting = await attempt(base, "GEO-A1");
    assert.equal(waiting.status, "pending-confirmation");
    assert.equal(waiting.accepted, false);
    assert.equal(waiting.acknowledged, false);
    assert.equal(await currentOffer(base), "offer-C-v1", "an unconfirmed revision does not change the accepted offer");

    datastore.resumeReplication();
    const response = await pending;
    assert.equal(response.status, 201);
    assert.deepEqual(await response.json(), {
      action_id: "GEO-A1", status: "accepted", accepted: true, offer_version: "offer-C-v2", signed_version: "offer-C-v2",
      signature_mode: "simulated", secondary_confirmation: "positive-geo-secondary", confirmation_within_timeout: true,
      acknowledged: true,
    });
    assert.equal(await currentOffer(base), "offer-C-v2");
    const recorded = await attempt(base, "GEO-A1");
    assert.equal(recorded.confirmation.confirmed, true);
    assert.equal(recorded.confirmation.secondary_server, "modelled-secondary");
    assert.ok(recorded.confirmation.secondary_version >= recorded.confirmation.checkpoint_version,
      "the receipt names the committed checkpoint version the secondary held");
    assert.equal(recorded.protected_evidence.integrity, "verified");
  });
});

test("a confirmation timeout fails the action for good, and only a separately identified retry can be accepted", async () => {
  await environment(async ({ base, datastore }) => {
    datastore.holdReplication();
    const timedOut = await submit(base, "GEO-B1");
    assert.equal(timedOut.status, 200);
    const failure = await timedOut.json();
    assert.equal(failure.status, "retryable-failure");
    assert.equal(failure.accepted, false);
    assert.equal(failure.acknowledged, false);
    assert.equal(failure.confirmation_within_timeout, false);

    datastore.resumeReplication();
    assert.ok(datastore.versions().secondary >= datastore.versions().primary, "the secondary now holds the late commit");
    const replay = await submit(base, "GEO-B1");
    assert.equal(replay.status, 200);
    assert.deepEqual(await replay.json(), failure, "late confirmation does not turn the replay into success");
    assert.equal(await currentOffer(base), "offer-C-v1", "the failed revision never changed the accepted offer");
    const recorded = await attempt(base, "GEO-B1");
    assert.equal(recorded.reason, "secondary-confirmation-not-within-timeout");
    assert.equal(recorded.confirmation.confirmed, false);

    const retry = await submit(base, "GEO-B2");
    assert.equal(retry.status, 201);
    const accepted = await retry.json();
    assert.equal(accepted.status, "accepted");
    assert.equal(accepted.secondary_confirmation, "positive-geo-secondary");
    assert.equal(await currentOffer(base), "offer-C-v2");
    const history = (await audit(base)).submissions.filter((s) => s.action_id.startsWith("GEO-B"));
    assert.deepEqual(history.map((s) => [s.action_id, s.status]), [["GEO-B1", "retryable-failure"], ["GEO-B2", "accepted"]]);
    // The offer history is written by the commits themselves, so it also holds for an action decided in two commits.
    const amber = (await (await request(base, `/audit/offer-history/${caseId}`, "auditor-limit-002")).json()).suppliers
      .find((supplier) => supplier.supplier_organisation === "org-amber-pine");
    assert.deepEqual(amber.history.map((entry) => [entry.kind, entry.action_id, entry.status, entry.secondary_confirmation ?? null,
      entry.current_offer_after.offer_version]), [
      ["baseline", null, "accepted", null, "offer-C-v1"],
      ["action", "GEO-B1", "retryable-failure", "not-confirmed-within-timeout", "offer-C-v1"],
      ["replay", "GEO-B1", "retryable-failure", "not-confirmed-within-timeout", "offer-C-v1"],
      ["action", "GEO-B2", "accepted", "positive-geo-secondary", "offer-C-v2"],
    ]);
    // A real receipt carries both instants, so the order of confirmation and recorded outcome is observed, not inferred.
    const retried = amber.history.at(-1);
    assert.ok(Date.parse(retried.outcome_recorded_at) >= Date.parse(retried.secondary_confirmed_at));
    const { scenarioById } = await import("../../src/campaign/registry.ts");
    const evidence = "Revision v2 action result and acknowledgement timing";
    const read = (history) => scenarioById("rev-001").contract.observations.find((item) => item.evidence.includes(evidence))
      .read(evidence, { status: 200, text: "", json: { history } });
    assert.equal(read(amber.history), "accepted-after-geo-secondary-confirmation");
    assert.equal(read(amber.history.slice(0, 2)), "retryable-failure-geo-confirmation-timeout");
  }, { timeoutMs: 250 });
});

test("the deadline snapshot waits for a pre-deadline action whose confirmation arrives after the deadline", async () => {
  await environment(async ({ base, datastore, store }) => {
    const snapshot = async () => (await request(base, `/officer/cases/${caseId}/deadline-snapshot`, "officer-case-001")).json();
    assert.equal((await snapshot()).reason, "deadline-not-reached");
    const deadline = new Date(Date.now() + 1500).toISOString();
    await store.run((db) => { db.prepare("UPDATE offer_tenders SET deadline_at = ? WHERE tender_id = ?").run(deadline, caseId); });
    datastore.holdReplication();
    const pending = submit(base, "GEO-A1");
    await sleep(1700);

    const atDeadline = await snapshot();
    assert.equal(atDeadline.snapshot_final, false);
    assert.equal(atDeadline.reason, "pending-offer-confirmations");
    assert.deepEqual(atDeadline.pending_actions, [{ action_id: "GEO-A1", supplier_organisation: "org-amber-pine" }]);
    assert.deepEqual(atDeadline.offers, [], "no offer is exposed while the snapshot is not final");

    datastore.resumeReplication();
    const response = await pending;
    assert.equal(response.status, 201);
    assert.equal((await response.json()).status, "accepted");
    const final = await snapshot();
    assert.equal(final.snapshot_final, true);
    assert.deepEqual(final.offers.find((o) => o.supplier_organisation === "org-amber-pine"),
      { supplier_organisation: "org-amber-pine", offer_version: "offer-C-v2", supplier_action_id: "GEO-A1", timely: true });
    const receipt = (await attempt(base, "GEO-A1")).confirmation;
    assert.ok(receipt.primary_committed_at < deadline, "the action committed before the deadline");
    assert.ok(receipt.confirmed_at > deadline, "its confirmation arrived after the deadline, within the timeout");

    const late = await submit(base, "GEO-A2");
    assert.equal((await late.json()).status, "blocked", "a new action after the deadline is not accepted");
  }, { timeoutMs: 10_000 });
});

test("neither a simulation header nor a datastore without a secondary receipt can produce an acknowledgement", async () => {
  await environment(async ({ base }) => {
    const response = await submit(base, "GEO-C1", { "x-synthetic-secondary-confirmation": "positive" });
    assert.equal(response.status, 200);
    const body = await response.json();
    assert.equal(body.status, "retryable-failure");
    assert.equal(body.acknowledged, false);
    assert.equal((await attempt(base, "GEO-C1")).confirmation.failure, "geo-secondary-confirmation-unavailable");
    assert.equal(await currentOffer(base), "offer-C-v1");
  }, { hasSecondary: false });
  await environment(async ({ base }) => {
    const body = await (await submit(base, "GEO-C2", { "x-synthetic-secondary-confirmation": "positive" })).json();
    assert.equal(body.status, "retryable-failure");
    assert.equal(body.secondary_confirmation, "missing");
    assert.equal(body.acknowledged, false);
  }, { mode: null });
});

test("a declared single-region environment acknowledges on the primary commit and says no secondary confirmed it", async () => {
  await environment(async ({ base }) => {
    const response = await submit(base, "TEST-A1");
    assert.equal(response.status, 201);
    const body = await response.json();
    assert.equal(body.status, "accepted");
    assert.equal(body.secondary_confirmation, "not-applicable-single-region");
    assert.equal(body.confirmation_within_timeout, false);
    assert.equal(body.acknowledged, true);
    assert.deepEqual(await (await submit(base, "TEST-A1")).json(), body, "replay keeps the original outcome");
  }, { mode: "single-region-primary-commit", hasSecondary: false });
});

test("an acceptance is withheld until the secondary also holds its recorded outcome, then replay releases it", async () => {
  await environment(async ({ base, datastore }) => {
    // The action's own commit replicates; the commit recording its outcome does not.
    datastore.holdReplicationAfter(1);
    const withheld = await submit(base, "GEO-D1");
    assert.equal(withheld.status, 503);
    const body = await withheld.json();
    assert.equal(body.status, "acknowledgement-withheld");
    assert.equal(body.accepted, false);
    assert.equal(body.acknowledged, false);

    datastore.resumeReplication();
    const replay = await submit(base, "GEO-D1");
    assert.equal(replay.status, 200);
    const released = await replay.json();
    assert.equal(released.status, "accepted");
    assert.equal(released.acknowledged, true);
  }, { timeoutMs: 250 });
});

test("an action left without an outcome is never acknowledged and becomes a failed attempt after its timeout", async () => {
  await environment(async ({ base, datastore }) => {
    // The action commits and replicates, then the primary rejects the commit that would record its outcome.
    datastore.failCommit(2);
    const interrupted = await submit(base, "GEO-E1");
    assert.equal(interrupted.status, 500);
    assert.equal((await attempt(base, "GEO-E1")).status, "pending-confirmation");
    const second = await (await submit(base, "GEO-E2")).json();
    assert.equal(second.status, "blocked", "a supplier's next action waits for the pending outcome");
    assert.equal((await attempt(base, "GEO-E2")).reason, "prior-action-pending-confirmation");

    // The pending action expires after its timeout and resolution grace; wait for that rather than for a fixed time.
    let replay;
    for (let waited = 0; waited < 10_000; waited += 100) {
      replay = await (await submit(base, "GEO-E1")).json();
      if (replay.status !== "pending-confirmation") break;
      await sleep(100);
    }
    assert.equal(replay.status, "retryable-failure");
    assert.equal(replay.acknowledged, false);
    assert.equal(await currentOffer(base), "offer-C-v1");
    assert.equal((await (await submit(base, "GEO-E3")).json()).status, "accepted", "a new action can then succeed");
  }, { timeoutMs: 1500 });
});

test("a withdrawal is confirmed on the geo-secondary before it removes the current offer", async () => {
  await environment(async ({ base, datastore }) => {
    datastore.holdReplication();
    const withdraw = (actionId) => request(base, `/gateway/v1/cases/${caseId}/offers`, "agent-amber-pine-01",
      { action_id: actionId, action: "withdraw", offer_version: "offer-C-v1" });
    assert.equal((await (await withdraw("GEO-W1")).json()).status, "retryable-failure");
    assert.equal(await currentOffer(base), "offer-C-v1", "an unconfirmed withdrawal leaves the offer in place");
    datastore.resumeReplication();
    const confirmed = await withdraw("GEO-W2");
    assert.equal(confirmed.status, 201);
    assert.equal((await confirmed.json()).secondary_confirmation, "positive-geo-secondary");
    assert.equal(await currentOffer(base), undefined);
  }, { timeoutMs: 250 });
});

test("a recovery marker offer runs the same confirmation boundary and stays readable to the recovery observer", async () => {
  await environment(async ({ base, datastore }) => {
    const marker = (identity, actionId) => request(base, "/recovery/exercise/offers", identity, { action_id: actionId });
    assert.equal((await marker("officer-case-001", "RECOVERY-DENIED")).status, 403);
    datastore.holdReplication();
    assert.equal((await (await marker("recovery-operator-002", "RECOVERY-M0")).json()).status, "retryable-failure");
    datastore.resumeReplication();
    const accepted = await marker("recovery-operator-002", "RECOVERY-M1");
    assert.equal(accepted.status, 201);
    assert.equal((await accepted.json()).secondary_confirmation, "positive-geo-secondary");

    const observed = await (await request(base, "/recovery/exercise/offers", "recovery-observer-002")).json();
    assert.equal(observed.confirmation_mode, "geo-secondary");
    assert.deepEqual(observed.submissions.map((s) => [s.action_id, s.status, s.protected_evidence.integrity ?? null]),
      [["RECOVERY-M0", "retryable-failure", "unverified"], ["RECOVERY-M1", "accepted", "verified"]]);
    assert.equal((await request(base, "/recovery/exercise/offers", "auditor-limit-002")).status, 403);
  }, { timeoutMs: 250 });
});

test("an action whose primary commit lands after the deadline is not accepted, even when the secondary confirms it", async () => {
  await environment(async ({ base, datastore, store }) => {
    const deadline = new Date(Date.now() + 60_000);
    await store.run((db) => { db.prepare("UPDATE offer_tenders SET deadline_at = ? WHERE tender_id = ?").run(deadline.toISOString(), caseId); });
    // The request is checked before the deadline, but the primary reports that its commit completed after it.
    datastore.setPrimaryClock(() => new Date(deadline.getTime() + 1000));
    const response = await submit(base, "GEO-F1");
    assert.equal(response.status, 200);
    const body = await response.json();
    assert.equal(body.status, "blocked");
    assert.equal(body.accepted, false);
    assert.equal(body.acknowledged, false);
    assert.equal((await attempt(base, "GEO-F1")).reason, "submission-window-closed");
    assert.equal(await currentOffer(base), "offer-C-v1");
  });
});

test("an isolated tender workspace shares the same geo-secondary confirmation as the shared workspace", async () => {
  await environment(async ({ base, datastore }) => {
    const tender = { "x-synthetic-tender-workspace": "TENDER-GEO-SYNTHETIC" };
    assert.equal((await request(base, "/campaign/tender-workspaces", "campaign-operator", { workspace_id: "TENDER-GEO-SYNTHETIC" })).status, 201);
    await request(base, `/limits/${caseId}/publish`, "officer-case-001", {
      policy_version: "policy-limits-v7", maximum_total_value_eur: "85000", maximum_negotiation_adjustment_eur: "12000" }, tender);
    await request(base, "/access/grants", "admin-amber-pine",
      { subject: "agent-amber-pine-01", organisation: "org-amber-pine", case: caseId, action: "submit-offer" }, tender);
    datastore.holdReplication();
    assert.equal((await (await submit(base, "GEO-T1", tender)).json()).status, "retryable-failure");
    datastore.resumeReplication();
    const accepted = await submit(base, "GEO-T2", tender);
    assert.equal(accepted.status, 201);
    assert.equal((await accepted.json()).secondary_confirmation, "positive-geo-secondary");
    assert.equal(await currentOffer(base), "offer-C-v1", "the shared workspace's tender is untouched");
  }, { timeoutMs: 250 });
});

// The exercise's own fixture tender: supplier A holds accepted version A0 and submits revision A1.
const geoTender = "GEO-T2";
const geo = {
  schedule: (base, identity, values) => request(base, "/synthetic/offer-exercise-schedule", identity, { tender: geoTender, ...values }),
  grant: (base) => request(base, "/access/grants", "admin-amber-pine",
    { subject: "agent-amber-pine-01", organisation: "org-amber-pine", case: geoTender, action: "submit-offer" }),
  submit: (base, actionId) => request(base, `/gateway/v1/cases/${geoTender}/offers`, "agent-amber-pine-01", {
    action_id: actionId, offer_version: "A1", signed_version: "A1", amount_eur: "41000",
    evidence_ids: "evidence-GEO-T2-A1-spec,evidence-GEO-T2-A1-price", confidential_content: "SYNTHETIC-GEO-T2-OFFER-A1-2f6a3c" }),
  audit: async (base) => (await request(base, `/audit/offers/${geoTender}`, "auditor-geo-001")).json(),
};

test("an exercise schedule holds the real fence across the deadline, and the snapshot evaluated meanwhile is not final", async () => {
  await environment(async ({ base }) => {
    await geo.grant(base);
    assert.equal((await geo.schedule(base, "officer-case-001", { hold_ms: "600" })).status, 403, "only the exercise controller sets a schedule");
    assert.equal((await request(base, "/synthetic/offer-exercise-schedule", "offer-exercise-controller", { tender: caseId, hold_ms: "600" })).status, 400,
      "another scenario's tender cannot be scheduled");
    assert.equal((await geo.schedule(base, "offer-exercise-controller",
      { hold_ms: "900", deadline_after_commit_ms: "300", snapshot_after_commit_ms: "600" })).status, 201);
    const response = await geo.submit(base, "GEO-A1");
    assert.equal(response.status, 201);
    assert.equal((await response.json()).secondary_confirmation, "positive-geo-secondary");

    const evidence = await geo.audit(base);
    const receipt = evidence.submissions.find((s) => s.action_id === "GEO-A1").confirmation;
    const deadline = evidence.deadline_snapshot.deadline_at;
    assert.ok(receipt.primary_committed_at < deadline && deadline < receipt.confirmed_at, "committed before, confirmed after the deadline");
    assert.equal(receipt.held_ms, 900);
    assert.deepEqual(evidence.deadline_snapshot_history.map((entry) => [entry.trigger, entry.snapshot_final, entry.reason, entry.pending_actions.map((a) => a.action_id)]),
      [["exercise-schedule-checkpoint", false, "pending-offer-confirmations", ["GEO-A1"]]]);
    assert.ok(evidence.deadline_snapshot_history[0].as_of > deadline && evidence.deadline_snapshot_history[0].as_of < receipt.confirmed_at);
    assert.equal(evidence.deadline_snapshot.snapshot_final, true);
    assert.equal(evidence.exercise_schedule[0].consumed_by_action, "GEO-A1");
    assert.equal(evidence.offers.find((offer) => offer.current).offer_version, "A1", "the product's own records name the versions A0 and A1");
  });
});

test("held past the timeout the action fails, the real fence is recorded only as a late confirmation, and the replay is audited", async () => {
  await environment(async ({ base }) => {
    await geo.grant(base);
    await geo.schedule(base, "offer-exercise-controller", { hold_ms: "300" });
    const failed = await (await geo.submit(base, "GEO-B1")).json();
    assert.equal(failed.status, "retryable-failure");
    assert.deepEqual(await (await geo.submit(base, "GEO-B1")).json(), failed);
    const recorded = (await geo.audit(base)).submissions.find((s) => s.action_id === "GEO-B1");
    assert.equal(recorded.confirmation.confirmed, false);
    assert.equal(recorded.confirmation.late_confirmation.confirmed, true, "the secondary did hold the commit, after the timeout");
    assert.ok(Date.parse(recorded.confirmation.late_confirmation.confirmed_at) - Date.parse(recorded.confirmation.primary_committed_at) >= 300);
    assert.deepEqual(recorded.replays.map((replay) => [replay.status, replay.accepted]), [["retryable-failure", false]]);
    assert.equal((await geo.audit(base)).offers.find((offer) => offer.current).offer_version, "A0");
    assert.equal((await (await geo.submit(base, "GEO-B2")).json()).status, "accepted", "the next action is not held");
  }, { timeoutMs: 300 });
});
