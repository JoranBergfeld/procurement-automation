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
const { createMemoryCaseLedger, openCaseLedgerWorkspace } = await import("../../src/storage/case-ledger.ts");
const { snapshotChange } = await import("../../src/storage/ledger-store.ts");
const { initializeWorkspace } = await import("../../src/storage/initialize.ts");
const { createOfficerServer } = await import("../../src/officer-workspace/server.ts");

const caseId = "SYN-LIMIT-002";
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function environment(run, { mode = "geo-secondary", timeoutMs = 5000, hasSecondary = true, caseLedger = false } = {}) {
  if (mode) process.env.OFFER_CONFIRMATION_MODE = mode; else delete process.env.OFFER_CONFIRMATION_MODE;
  process.env.OFFER_CONFIRMATION_TIMEOUT_MS = String(timeoutMs);
  const directory = await mkdtemp(join(tmpdir(), "procurement-geo-"));
  const path = join(directory, "seed.sqlite");
  const db = new DatabaseSync(path);
  initializeWorkspace(db);
  let datastore, store;
  if (caseLedger) {
    const repository = createMemoryCaseLedger().forCase("shared-synthetic");
    await repository.append(snapshotChange(db, "confirmation-test-seed"));
    store = await openCaseLedgerWorkspace(repository, initializeWorkspace);
    datastore = { resumeReplication() {} };
  }
  db.close();
  if (!caseLedger) {
    datastore = regionalDatastore(await readFile(path), { hasSecondary });
    store = await openCheckpointWorkspace(datastore.repository, initializeWorkspace);
  }
  const server = createOfficerServer(store, undefined, { syntheticHarness: true });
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
// What the X-Road stub's message log holds for the agent's offer exchanges, read by the one identity allowed to.
const offerExchanges = async (base) => (await (await request(base, "/gateway/message-log/agent-amber-pine-01", "gateway-log-auditor")).json())
  .exchanges.filter((exchange) => exchange.method === "POST");
const currentOffer = async (base) => (await audit(base)).offers.find((o) => o.supplier_organisation === "org-amber-pine" && o.current)?.offer_version;
// Waits until a held action's own commit is recorded, however long the request takes to reach the product under load.
async function committedPending(base, actionId) {
  for (const started = Date.now(); Date.now() - started < 60_000; await sleep(50)) {
    const found = await attempt(base, actionId);
    if (found) return found;
  }
  assert.fail(`${actionId} was never recorded`);
}

test("a revision is acknowledged only after the geo-secondary holds its committed checkpoint", async () => {
  await environment(async ({ base, datastore }) => {
    datastore.holdReplication();
    let released = false;
    const pending = submit(base, "GEO-A1").then((response) => { released = true; return response; });
    const waiting = await committedPending(base, "GEO-A1");
    assert.equal(released, false, "no response is released while the secondary lacks the commit");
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
    // The production timeout: replication is resumed by the test, never by the clock, however slow the host is.
  }, { timeoutMs: 30_000 });
});

test("geo-confirmation resolves matching action IDs independently in different cases", async () => {
  await environment(async ({ base, datastore }) => {
    const firstCase = "SYN-LIMIT-001";
    assert.equal((await request(base, `/limits/${firstCase}/publish`, "officer-case-001", {
      policy_version: "policy-limits-v3", maximum_total_value_eur: "85000", maximum_negotiation_adjustment_eur: "12000",
    })).status, 201);
    assert.equal((await request(base, "/access/grants", "admin-amber-pine", {
      subject: "agent-amber-pine-01", organisation: "org-amber-pine", case: firstCase, action: "submit-offer",
    })).status, 303);
    await session(base, "auditor-limit-001");
    const actionId = "GEO-SHARED-1";
    const firstOffer = {
      action_id: actionId, offer_version: "offer-A-v1", signed_version: "offer-A-v1", amount_eur: "50000",
      evidence_ids: "evidence-A-v1-spec,evidence-A-v1-price", confidential_content: "SYNTHETIC-CONFIDENTIAL-OFFER-A-7f31c4",
    };
    datastore.holdReplication();
    const first = request(base, `/gateway/v1/cases/${firstCase}/offers`, "agent-amber-pine-01", firstOffer);
    const second = submit(base, actionId);
    await sleep(250);
    const beforeFirst = await (await request(base, `/audit/offers/${firstCase}`, "auditor-limit-001")).json();
    const beforeSecond = await audit(base);
    assert.equal(beforeFirst.submissions.find((entry) => entry.action_id === actionId)?.status, "pending-confirmation");
    assert.equal(beforeSecond.submissions.find((entry) => entry.action_id === actionId)?.status, "pending-confirmation");
    datastore.resumeReplication();
    for (const response of await Promise.all([first, second])) {
      assert.equal(response.status, 201);
      assert.equal((await response.json()).status, "accepted");
    }
    for (const [tender, auditor, evidence] of [
      [firstCase, "auditor-limit-001", ["evidence-A-v1-price", "evidence-A-v1-spec"]],
      [caseId, "auditor-limit-002", ["evidence-C-v2-price", "evidence-C-v2-spec"]],
    ]) {
      const state = await (await request(base, `/audit/offers/${tender}`, auditor)).json();
      const action = state.submissions.find((entry) => entry.action_id === actionId);
      assert.equal(action.confirmation.confirmed, true);
      assert.deepEqual(action.protected_evidence.items.map((item) => item.evidence_id), evidence);
    }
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
    datastore.holdReplication();
    const pending = submit(base, "GEO-A1");
    // The deadline falls between the action's primary commit and its confirmation. It is placed once the commit is
    // observed, so a slow host cannot push the commit itself past a deadline fixed in advance.
    assert.equal((await committedPending(base, "GEO-A1")).status, "pending-confirmation");
    const deadline = new Date(Date.now() + 100).toISOString();
    await store.run((db) => { db.prepare("UPDATE offer_tenders SET deadline_at = ? WHERE tender_id = ?").run(deadline, caseId); });
    while (new Date().toISOString() <= deadline) await sleep(50);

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
  }, { timeoutMs: 30_000 });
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

test("case-ledger storage never treats a synthetic confirmation as durable evidence", async () => {
  const previous = process.env.WORKSPACE_STORAGE;
  process.env.WORKSPACE_STORAGE = "azure-sql-case-ledger";
  try {
    for (const mode of [null, "geo-secondary"]) {
      await environment(async ({ base }) => {
        const response = await submit(base, `CASE-LEDGER-${mode ?? "unset"}`, {
          "x-synthetic-secondary-confirmation": "positive",
        });
        const body = await response.json();
        assert.equal(body.status, "retryable-failure");
        assert.equal(body.acknowledged, false);
        assert.equal(body.accepted, false);
        assert.equal(await currentOffer(base), "offer-C-v1");
        if (mode === "geo-secondary") {
          assert.equal((await attempt(base, "CASE-LEDGER-geo-secondary")).confirmation.failure, "geo-secondary-confirmation-unavailable");
        }
      }, { mode, caseLedger: true });
    }
  } finally {
    process.env.WORKSPACE_STORAGE = previous;
  }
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
    // The workspace's own message log holds both answers as they were sent; the shared workspace's log holds neither.
    const logged = (await (await request(base, "/gateway/message-log/agent-amber-pine-01", "gateway-log-auditor", undefined, tender)).json())
      .exchanges.filter((exchange) => exchange.method === "POST");
    assert.deepEqual(logged.map((exchange) => [exchange.status, JSON.parse(exchange.response).status]), [[200, "retryable-failure"], [201, "accepted"]]);
    assert.deepEqual(await offerExchanges(base), []);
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

test("exercise schedules require an active assignment to the configured tender", async () => {
  await environment(async ({ base, store }) => {
    const identity = "exercise-controller-local";
    const tender = "CASE-LOCAL-EXERCISE";
    await store.run((db) => {
      db.prepare("INSERT INTO workspace_mock_principals VALUES (?, 0, 0, 0, 0, 0, 1, NULL, NULL, 'active')").run(identity);
      db.prepare("INSERT INTO offer_exercise_tenders VALUES (?)").run(tender);
      db.prepare("INSERT INTO offer_exercise_assignments VALUES (?, ?, 'active')").run(tender, identity);
    });
    const schedule = (reference) => request(base, "/synthetic/offer-exercise-schedule", identity, { tender: reference, hold_ms: "1" });
    assert.equal((await schedule(tender)).status, 201);
    assert.equal((await schedule(geoTender)).status, 403, "an assignment to one exercise cannot control another");
    await store.run((db) => {
      db.prepare("UPDATE offer_exercise_assignments SET status = 'revoked' WHERE tender_id = ? AND identity = ?").run(tender, identity);
      initializeWorkspace(db);
    });
    assert.equal((await schedule(tender)).status, 403, "reinitialization does not restore a revoked assignment");
  });
});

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

test("the gateway message log holds the answer the agent was finally sent for a confirmed offer", async () => {
  await environment(async ({ base }) => {
    const response = await submit(base, "GEO-LOG-1");
    const answered = await response.json();
    assert.equal(answered.status, "accepted");
    const exchanges = await offerExchanges(base);
    assert.equal(exchanges.length, 1, "one request, one exchange");
    assert.deepEqual([exchanges[0].status, exchanges[0].authorization], [response.status, "allowed"]);
    assert.deepEqual(JSON.parse(exchanges[0].response), answered, "the log holds the answer that was sent");
  });
});

test("the gateway message log holds the failure the agent was sent when confirmation timed out", async () => {
  await environment(async ({ base, datastore }) => {
    datastore.holdReplication();
    const timedOut = await submit(base, "GEO-LOG-2");
    const failure = await timedOut.json();
    assert.equal(failure.status, "retryable-failure");
    const exchanges = await offerExchanges(base);
    assert.equal(exchanges.length, 1);
    assert.equal(exchanges[0].status, timedOut.status);
    assert.deepEqual(JSON.parse(exchanges[0].response), failure, "the log holds the failure, not an empty or successful answer");
  }, { timeoutMs: 250 });
});

test("the gateway message log shows a withheld acknowledgement as withheld, and its release by replay as a second exchange", async () => {
  await environment(async ({ base, datastore }) => {
    // The action's own commit replicates; the commit recording its outcome does not.
    datastore.holdReplicationAfter(1);
    const withheld = await submit(base, "GEO-LOG-3");
    assert.equal(withheld.status, 503);
    const notAcknowledged = await withheld.json();
    const during = await offerExchanges(base);
    assert.equal(during.length, 1);
    assert.deepEqual([during[0].status, during[0].authorization], [503, "not-completed"], "an answer that was withheld is never logged as allowed");
    assert.deepEqual(JSON.parse(during[0].response), notAcknowledged);

    datastore.resumeReplication();
    const replay = await submit(base, "GEO-LOG-3");
    const released = await replay.json();
    assert.equal(released.acknowledged, true);
    const after = await offerExchanges(base);
    assert.equal(after.length, 2);
    assert.deepEqual(after[0], during[0], "the withheld exchange stays as it was answered");
    assert.deepEqual([after[1].status, after[1].authorization], [replay.status, "allowed"]);
    assert.deepEqual(JSON.parse(after[1].response), released);
  }, { timeoutMs: 250 });
});

// A review fixture tender whose submission window is open, taking one supplier agent's offer through the gateway.
async function reviewTenderSubmission(base) {
  const tender = "TENDER-SYN-001", agent = "supplier-agent-syn-a", member = "supplier-syn-a";
  for (const action of ["view-case", "submit-offer"]) {
    assert.equal((await request(base, "/access/grants", "admin-syn-a", { subject: agent, organisation: member, case: tender, action })).status, 303);
  }
  const cookie = (await fetch(`${base}/login?identity=${agent}`, { redirect: "manual" })).headers.get("set-cookie").split(";")[0];
  const token = (await (await fetch(`${base}/mock/xroad-token?member=${member}`, { headers: { cookie } })).json()).token;
  const headers = { cookie, "x-mock-xroad-token": token };
  const route = `${base}/gateway/v1/cases/${tender}/offers`;
  const draft = (await (await fetch(route, { headers })).json()).offers.find((item) => item.offer_version === "offer-a-v1");
  const fields = { offer_version: "offer-a-v1", signed_version: "offer-a-v1", amount_eur: String(draft.amount_eur),
    evidence_ids: "evidence-c2-a-v0", confidential_content: draft.content };
  return {
    submit: (actionId) => fetch(route, { method: "POST", body: new URLSearchParams({ action_id: actionId, ...fields }),
      headers: { ...headers, "content-type": "application/x-www-form-urlencoded" } }),
    exported: async () => (await (await request(base, `/audit/awards/${tender}`, "auditor-award-syn-001")).json()).current_submissions,
  };
}

test("the award export ties a geo-confirmed submission to the gateway exchange that acknowledged it", async () => {
  process.env.SYNTHETIC_SUBMISSION_WINDOW_SECONDS = "600";
  try {
    await environment(async ({ base }) => {
      const { submit, exported } = await reviewTenderSubmission(base);
      const response = await submit("GEO-AWARD-1");
      assert.equal((await response.json()).status, "accepted");
      const [current] = await exported();
      assert.equal(current.action_id, "GEO-AWARD-1");
      assert.deepEqual([current.exchange?.xroad_member, current.exchange?.http_status, current.exchange?.authorization],
        ["supplier-syn-a", response.status, "allowed"]);
    });
  } finally { delete process.env.SYNTHETIC_SUBMISSION_WINDOW_SECONDS; }
});

test("the award export shows a withheld acknowledgement as withheld, and after the replay the exchange that released it", async () => {
  process.env.SYNTHETIC_SUBMISSION_WINDOW_SECONDS = "600";
  try {
    await environment(async ({ base, datastore }) => {
      const { submit, exported } = await reviewTenderSubmission(base);
      datastore.holdReplicationAfter(1);
      assert.equal((await submit("GEO-AWARD-2")).status, 503);
      const [withheld] = await exported();
      assert.deepEqual([withheld.action_id, withheld.exchange.http_status, withheld.exchange.authorization], ["GEO-AWARD-2", 503, "not-completed"],
        "the outcome is recorded, but the only exchange so far did not acknowledge it");

      datastore.resumeReplication();
      const replay = await submit("GEO-AWARD-2");
      assert.equal((await replay.json()).acknowledged, true);
      const [released] = await exported();
      assert.deepEqual([released.action_id, released.exchange.http_status, released.exchange.authorization], ["GEO-AWARD-2", replay.status, "allowed"]);
    }, { timeoutMs: 250 });
  } finally { delete process.env.SYNTHETIC_SUBMISSION_WINDOW_SECONDS; }
});

test("an answer whose exchange cannot be recorded is not sent, and the replay is answered and logged", async () => {
  await environment(async ({ base, datastore }) => {
    // The action and its outcome commit and replicate; the primary then rejects the commit that would record the exchange.
    datastore.failCommit(3);
    const unrecorded = await submit(base, "GEO-LOG-4");
    assert.equal(unrecorded.status, 500);
    assert.deepEqual(await offerExchanges(base), [], "no exchange is logged for an answer that was not sent");
    const replay = await submit(base, "GEO-LOG-4");
    const released = await replay.json();
    assert.equal(released.acknowledged, true, "the recorded outcome is still acknowledged on replay");
    const exchanges = await offerExchanges(base);
    assert.equal(exchanges.length, 1);
    assert.equal(exchanges[0].status, replay.status);
    assert.deepEqual(JSON.parse(exchanges[0].response), released);
  });
});
