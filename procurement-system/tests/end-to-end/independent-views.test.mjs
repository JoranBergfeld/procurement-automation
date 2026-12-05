import { test } from "node:test";
import assert from "node:assert/strict";
import { ProductClient } from "../../src/campaign/client.ts";
import { withProduct } from "../campaign/support.mjs";

// Read-only views for identities that take no part in a journey: the X-Road stub's message log, the reviewer's
// view of case limits and the independent access audit. Each test drives the real routes of an in-process server.
async function product(run) {
  await withProduct(async (target) => {
    const client = new ProductClient({ target, warmupSeconds: 0 });
    await run({
      get: (identity, path, member) => client.call(identity, "GET", path, member ? { member } : {}),
      post: (identity, path, form = {}) => client.call(identity, "POST", path, { form }),
    });
  });
}

const limits = { policy_version: "policy-limits-v3", maximum_total_value_eur: "85000", maximum_negotiation_adjustment_eur: "12000" };

test("the X-Road stub's message log shows a read-only auditor what each supplier agent asked for and was answered", async () => {
  await product(async ({ get, post }) => {
    await post("admin-amber-pine", "/access/grants", { subject: "agent-amber-pine-01", organisation: "org-amber-pine", case: "tender-amber-17", action: "view-case" });
    assert.equal((await get("agent-amber-pine-01", "/gateway/v1/cases/tender-amber-17", "org-amber-pine")).status, 200);
    assert.equal((await get("agent-amber-pine-01", "/gateway/v1/cases/tender-silver-44", "org-amber-pine")).status, 403);

    const log = await get("gateway-log-auditor", "/gateway/message-log/agent-amber-pine-01");
    assert.equal(log.status, 200);
    assert.equal(log.json.caller, "agent-amber-pine-01");
    assert.deepEqual(log.json.exchanges.map(({ member, method, path, status, authorization }) => ({ member, method, path, status, authorization })), [
      { member: "org-amber-pine", method: "GET", path: "/gateway/v1/cases/tender-amber-17", status: 200, authorization: "allowed" },
      { member: "org-amber-pine", method: "GET", path: "/gateway/v1/cases/tender-silver-44", status: 403, authorization: "denied" },
    ]);
    assert.match(log.json.exchanges[0].response, /SYNTH-amber-private-offer-7f2c91/, "the log keeps what the caller was answered");
    assert.ok(log.json.exchanges.every((item) => !Number.isNaN(Date.parse(item.occurred_at))));

    assert.deepEqual((await get("gateway-log-auditor", "/gateway/message-log/agent-silver-birch-01")).json.exchanges, [],
      "another caller's log holds none of these exchanges");
    for (const identity of ["agent-amber-pine-01", "admin-amber-pine", "officer-case-001", "supplier-case-001"]) {
      assert.equal((await get(identity, "/gateway/message-log/agent-amber-pine-01")).status, 403, `${identity} cannot read the message log`);
    }
    assert.equal((await post("gateway-log-auditor", "/gateway/message-log/agent-amber-pine-01")).status, 403, "the log is read-only");
    assert.equal((await get("gateway-log-auditor", "/gateway/message-log/agent-amber-pine-01")).json.exchanges.length, 2,
      "reading the log is not itself logged as a supplier exchange");
  });
});

test("a procurement reviewer reads a case's effective limits and blocked attempts without being able to change them", async () => {
  await product(async ({ get, post }) => {
    const before = await get("reviewer-esc-001", "/officer/cases/SYN-LIMIT-001/limits-review");
    assert.equal(before.status, 200);
    assert.equal(before.json.case_limits, null);
    assert.equal(before.json.effective_limits, null);

    assert.equal((await post("officer-case-001", "/limits/SYN-LIMIT-001/publish", limits)).status, 201);
    assert.equal((await post("officer-case-001", "/limits/SYN-LIMIT-001/actions",
      { action: "record-value-commitment", value_eur: "85001", case_limits_version: "case-limits-v1" })).status, 409);

    const view = await get("reviewer-esc-001", "/officer/cases/SYN-LIMIT-001/limits-review");
    assert.equal(view.status, 200);
    assert.equal(view.json.read_only, true);
    assert.deepEqual(view.json.effective_limits, {
      maximum_total_value_eur: 85000, system_maximum_total_value_eur: 100000,
      maximum_negotiation_adjustment_eur: 12000, system_maximum_negotiation_adjustment_eur: 20000,
    });
    assert.deepEqual(view.json.case_limits, { version: "case-limits-v1", status: "published", policy_version: "policy-limits-v3" });
    assert.equal(view.json.blocked_attempts.length, 1);
    const { attempt_id, created_at, ...attempt } = view.json.blocked_attempts[0];
    assert.deepEqual(attempt, {
      action: "record-value-commitment", status: "blocked", reason: "case-limit-exceeded", case_limits_version: "case-limits-v1",
      attempted_by: "officer-case-001",
      escalation: { id: "SYN-LIMIT-001-ESC-1", status: "Open", reason: "case-limit-exceeded", responsible_role: "procurement-reviewer",
        blocking_scope: ["consequential-action"] },
    });

    for (const identity of ["supplier-case-001", "staff-case-002", "auditor-limit-001", "agent-amber-pine-01"]) {
      assert.equal((await get(identity, "/officer/cases/SYN-LIMIT-001/limits-review")).status, 403, `${identity} has no reviewer view`);
    }
    assert.equal((await post("reviewer-esc-001", "/officer/cases/SYN-LIMIT-001/limits-review", limits)).status, 403);
    assert.equal((await post("reviewer-esc-001", "/limits/SYN-LIMIT-001/amendments", { ...limits, case_limits_version: "case-limits-v1",
      maximum_total_value_eur: "80000", reason: "A reviewer is not the officer" })).status, 403, "a reviewer still cannot change case limits");
  });
});
