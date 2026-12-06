import { test } from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { withProduct } from "../campaign/support.mjs";
import { initializeWorkspace } from "../../src/storage/initialize.ts";

test("a newly seeded current offer starts its observation history with a baseline", () => {
  const db = new DatabaseSync(":memory:");
  try {
    initializeWorkspace(db, "test");
    const events = db.prepare(`SELECT kind, offer_version FROM offer_events
      WHERE tender_id = ? AND supplier_org = ? ORDER BY id`).all("SYN-LIMIT-002", "org-amber-pine");
    assert.deepEqual(events.map((event) => ({ ...event })), [{ kind: "baseline-current-version", offer_version: "offer-C-v1" }]);
    initializeWorkspace(db, "test");
    assert.equal(db.prepare(`SELECT COUNT(*) AS n FROM offer_events WHERE tender_id = ? AND supplier_org = ?`)
      .get("SYN-LIMIT-002", "org-amber-pine").n, 1);
  } finally { db.close(); }
});

// The read-only supplier observation views: who may read them, what they withhold, and that they report what
// happened to an offer in the order it happened.
async function session(base, identity) {
  const login = await fetch(`${base}/login?identity=${encodeURIComponent(identity)}`, { redirect: "manual" });
  assert.equal(login.status, 303, identity);
  const cookie = login.headers.get("set-cookie").split(";")[0];
  return async (path, form, { member, confirmation } = {}) => {
    const headers = { cookie };
    if (member) headers["x-mock-xroad-token"] = (await (await fetch(`${base}/mock/xroad-token?member=${member}`, { headers: { cookie } })).json()).token;
    if (confirmation) headers["x-synthetic-secondary-confirmation"] = confirmation;
    if (form) headers["content-type"] = "application/x-www-form-urlencoded";
    return fetch(base + path, { method: form ? "POST" : "GET", headers, redirect: "manual", ...(form ? { body: new URLSearchParams(form) } : {}) });
  };
}

const REVISION = { offer_version: "offer-C-v2", signed_version: "offer-C-v2", amount_eur: "53000",
  evidence_ids: "evidence-C-v2-spec,evidence-C-v2-price", confidential_content: "SYNTHETIC-CONFIDENTIAL-OFFER-C-REV2-1d6b73" };

async function reviseWithTimeoutAndReplay(base) {
  const officer = await session(base, "officer-case-001");
  assert.equal((await officer("/limits/SYN-LIMIT-002/publish", { policy_version: "policy-limits-v7", maximum_total_value_eur: "85000",
    maximum_negotiation_adjustment_eur: "12000" })).status, 201);
  const admin = await session(base, "admin-amber-pine");
  for (const [subject, action] of [["agent-amber-pine-01", "view-case"], ["agent-amber-pine-01", "submit-offer"], ["observer-amber-pine", "view-case"]]) {
    assert.equal((await admin("/access/grants", { subject, organisation: "org-amber-pine", case: "SYN-LIMIT-002", action })).status, 303);
  }
  const agent = await session(base, "agent-amber-pine-01");
  const send = (form, confirmation) => agent("/gateway/v1/cases/SYN-LIMIT-002/offers", form, { member: "org-amber-pine", confirmation });
  assert.equal((await (await send({ action_id: "late-01", ...REVISION }, "late")).json()).status, "retryable-failure");
  assert.equal((await (await send({ action_id: "late-01", ...REVISION }, "positive")).json()).status, "retryable-failure");
  assert.equal((await send({ action_id: "late-01", ...REVISION, amount_eur: "53500" }, "positive")).status, 409);
  assert.equal((await (await send({ action_id: "retry-02", ...REVISION }, "positive")).json()).status, "accepted");
  assert.equal((await (await send({ action_id: "withdraw-03", action: "withdraw", offer_version: "offer-C-v2" }, "positive")).json()).status, "accepted");
}

test("the offer history reports each action, replay and conflict with the current offer it left behind", async () => {
  await withProduct(async (base) => {
    await reviseWithTimeoutAndReplay(base);
    const audit = await (await (await session(base, "auditor-limit-002"))("/audit/offer-history/SYN-LIMIT-002")).json();
    const amber = audit.suppliers.find((item) => item.supplier_organisation === "org-amber-pine");
    assert.deepEqual(amber.history.map((item) => [item.kind, item.action_id, item.status, item.current_offer_after.offer_version ?? item.current_offer_after.state]), [
      ["baseline", null, "accepted", "offer-C-v1"],
      ["action", "late-01", "retryable-failure", "offer-C-v1"],
      ["replay", "late-01", "retryable-failure", "offer-C-v1"],
      ["action-id-conflict", "late-01", "rejected", "offer-C-v1"],
      ["action", "retry-02", "accepted", "offer-C-v2"],
      ["action", "withdraw-03", "accepted", "no-current-offer"],
    ]);
    assert.deepEqual(amber.current_offer, { state: "no-current-offer" });
    assert.equal(amber.history[1].secondary_confirmation, "late-positive-simulated");
    assert.deepEqual(amber.history[4].signature, { signer: "agent-amber-pine-01", signature_type: "simulated", legal_effect: "none", signed_version: "offer-C-v2" });
    assert.equal(amber.history[5].signature, null, "a withdrawal is not represented as signed");
    // A supplier-scoped trace holds that supplier only; drafts are never part of the case record.
    const scoped = await (await (await session(base, "auditor-limit-002"))("/audit/offer-history/SYN-LIMIT-002?supplier=org-silver-birch")).text();
    assert.match(scoped, /OFFER-D-b49f20/);
    assert.doesNotMatch(scoped, /OFFER-C-/);
    assert.doesNotMatch(JSON.stringify(audit), /OFFER-C-RESUBMIT-6b9f82/, "the unsent draft offer-C-v3 is not disclosed to the auditor");
    // The gateway's log attributes the actions to the agent that sent them through the X-Road stub.
    const gateway = await (await (await session(base, "gateway-auditor-001"))("/gateway/audit/cases/SYN-LIMIT-002")).json();
    assert.deepEqual(gateway.offer_actions.map((item) => [item.kind, item.actor_id, item.surface]).at(-1), ["action", "agent-amber-pine-01", "supplier-xroad-gateway"]);
    assert.doesNotMatch(JSON.stringify(gateway), /SYNTHETIC-CONFIDENTIAL/);
  });
});

test("each observation view is read-only, scoped to its reader and withholds sealed offer content from the officer", async () => {
  await withProduct(async (base) => {
    await reviseWithTimeoutAndReplay(base);
    const views = {
      "/audit/offer-history/SYN-LIMIT-002": "auditor-limit-002", "/officer/cases/SYN-LIMIT-002/offer-register": "officer-offer-register-001",
      "/supplier/cases/SYN-LIMIT-002/offer-history": "observer-amber-pine", "/gateway/audit/cases/SYN-LIMIT-002": "gateway-auditor-001",
      "/audit/access/cases/SYN-LIMIT-002": "auditor-supplier-access-001",
    };
    const readers = [...Object.values(views), "auditor-limit-001", "supplier-silver-birch", "agent-amber-pine-01", "auditor-variants-001"];
    for (const [path, reader] of Object.entries(views)) {
      for (const identity of readers) {
        const response = await (await session(base, identity))(path);
        assert.equal(response.status, identity === reader ? 200 : 403, `${identity} reads ${path}`);
      }
      assert.equal((await (await session(base, reader))(path, { anything: "1" })).status, 405, `${path} accepts no writes`);
    }
    const register = await (await (await session(base, "officer-offer-register-001"))("/officer/cases/SYN-LIMIT-002/offer-register")).text();
    assert.doesNotMatch(register, /SYNTHETIC-CONFIDENTIAL|5[234]000|evidence-C|agent-amber-pine-01/, "no content, price, evidence or signer");
    assert.match(register, /"offer_version":"offer-C-v2"/);
    assert.equal(JSON.parse(await (await (await session(base, "officer-offer-register-001"))("/officer/cases/SYN-VARIANTS-001/offer-register")).text()).readiness,
      "unsupported-offer-variants-stop-and-escalate-before-proceeding");
    // The read-only identities have no other reach: no case, no supplier view, no grant.
    const reader = await session(base, "officer-offer-register-001");
    assert.equal((await reader("/cases")).status, 403);
    assert.equal((await reader("/supplier/cases/SYN-LIMIT-002/offers")).status, 403);
    assert.equal((await reader("/access/grants", { subject: "agent-amber-pine-01", organisation: "org-amber-pine", case: "SYN-LIMIT-002", action: "submit-offer" })).status, 403);
  });
});
