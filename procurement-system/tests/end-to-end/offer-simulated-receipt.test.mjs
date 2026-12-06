import { test } from "node:test";
import assert from "node:assert/strict";
import { once } from "node:events";
import { createOfficerServer } from "../../src/officer-workspace/server.ts";
import { openLocalWorkspace } from "../../src/storage/workspace.ts";
import { initializeWorkspace } from "../../src/storage/initialize.ts";

const caseId = "SYN-LIMIT-002";

async function local(run) {
  const store = await openLocalWorkspace(":memory:", initializeWorkspace);
  const server = createOfficerServer(store, undefined, { syntheticHarness: true });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const base = `http://127.0.0.1:${server.address().port}`;
  const call = async (identity, path, data, headers = {}) => {
    const login = await fetch(`${base}/login?identity=${identity}`, { redirect: "manual" });
    const cookie = login.headers.get("set-cookie")?.split(";")[0] ?? `mock_session=${identity}`;
    const token = path.startsWith("/gateway/") ? (await (await fetch(`${base}/mock/xroad-token?member=org-amber-pine`, { headers: { cookie } })).json()).token : undefined;
    return fetch(base + path, { method: data ? "POST" : "GET", redirect: "manual", body: data ? new URLSearchParams(data) : undefined,
      headers: { cookie, ...headers, ...(token ? { "x-mock-xroad-token": token } : {}), ...(data ? { "content-type": "application/x-www-form-urlencoded" } : {}) } });
  };
  try {
    await call("officer-case-001", `/limits/${caseId}/publish`, { policy_version: "policy-limits-v7", maximum_total_value_eur: "85000", maximum_negotiation_adjustment_eur: "12000" });
    await call("admin-amber-pine", "/access/grants", { subject: "agent-amber-pine-01", organisation: "org-amber-pine", case: caseId, action: "submit-offer" });
    await run({
      submit: (actionId, simulation) => call("agent-amber-pine-01", `/gateway/v1/cases/${caseId}/offers`, {
        action_id: actionId, offer_version: "offer-C-v2", signed_version: "offer-C-v2", amount_eur: "53000",
        evidence_ids: "evidence-C-v2-spec,evidence-C-v2-price", confidential_content: "SYNTHETIC-CONFIDENTIAL-OFFER-C-REV2-1d6b73",
      }, simulation ? { "x-synthetic-secondary-confirmation": simulation } : {}),
      attempt: async (actionId) => (await (await call("auditor-limit-002", `/audit/offers/${caseId}`)).json()).submissions.find((s) => s.action_id === actionId),
    });
  } finally {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
    await store.close();
  }
}

test("the labelled simulation records when its confirmation was applied and when the outcome was recorded, never as a geo-secondary receipt", async () => {
  await local(async ({ submit, attempt }) => {
    assert.equal((await (await submit("SIM-LATE", "late")).json()).status, "retryable-failure", "a late simulated confirmation is still the timeout failure");
    const late = await attempt("SIM-LATE");
    assert.equal(late.confirmation, undefined, "a simulation is never shown where a geo-secondary receipt would be");
    assert.equal(late.simulated_confirmation.simulated, true);
    assert.equal(late.simulated_confirmation.label, "late-positive-simulated");
    assert.equal(late.simulated_confirmation.confirmed, false);
    assert.equal(late.simulated_confirmation.confirmed_at, null);
    assert.ok(late.simulated_confirmation.late_confirmation.confirmed_at >= late.resolved_at, "the late simulated confirmation follows the recorded failure");

    assert.equal((await (await submit("SIM-MISSING")).json()).status, "retryable-failure");
    const missing = await attempt("SIM-MISSING");
    assert.equal(missing.simulated_confirmation.confirmed, false);
    assert.equal(missing.simulated_confirmation.confirmed_at, null);
    assert.equal(missing.simulated_confirmation.late_confirmation, undefined);

    const response = await submit("SIM-OK", "positive");
    assert.equal(response.status, 201);
    assert.equal((await response.json()).secondary_confirmation, "positive-simulated");
    const accepted = await attempt("SIM-OK");
    assert.equal(accepted.confirmation, undefined);
    const receipt = accepted.simulated_confirmation;
    assert.equal(receipt.simulated, true);
    assert.equal(receipt.label, "positive-simulated");
    assert.equal(receipt.method, "labelled-local-simulation");
    assert.equal(receipt.confirmed, true);
    assert.equal(receipt.secondary_server, null);
    assert.equal(receipt.checkpoint_version, null);
    assert.ok(Number.isFinite(Date.parse(receipt.confirmed_at)) && Number.isFinite(Date.parse(accepted.resolved_at)));
    assert.ok(receipt.confirmed_at <= accepted.resolved_at, "the outcome is recorded no earlier than the simulated confirmation");
  });
});
