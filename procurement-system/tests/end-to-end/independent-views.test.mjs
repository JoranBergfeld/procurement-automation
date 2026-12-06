import { test } from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { ProductClient } from "../../src/campaign/client.ts";
import { initializeWorkspace } from "../../src/storage/initialize.ts";
import { handleGatewayClients } from "../../src/officer-workspace/gateway-clients.ts";
import { handleGatewayLog } from "../../src/officer-workspace/gateway-log.ts";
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

test("gateway audit assignments scope each view to its caller and honor revocation", () => {
  const db = new DatabaseSync(":memory:");
  initializeWorkspace(db, "empty");
  const call = (handler, identity, path, method = "GET") => {
    const response = { writeHead(status) { this.status = status; }, end(body) { this.body = JSON.parse(body); } };
    assert.equal(handler(db, { method, headers: {} }, response, new URL(path, "http://localhost"), identity), true);
    return response;
  };
  try {
    const logPath = "/gateway/message-log/runtime-agent";
    const routePath = "/gateway/client-routes/runtime-agent";
    assert.equal(call(handleGatewayLog, "gateway-log-auditor", logPath).status, 403);
    assert.equal(call(handleGatewayLog, "runtime-auditor", logPath).status, 403);
    const grant = db.prepare("INSERT INTO gateway_audit_assignments VALUES (?, ?, ?, 'active')");
    grant.run("runtime-auditor", "runtime-agent", "message-log");
    assert.equal(call(handleGatewayLog, "runtime-auditor", logPath).status, 200);
    assert.equal(call(handleGatewayLog, "runtime-auditor", "/gateway/message-log/other-agent").status, 403);
    assert.equal(call(handleGatewayLog, "runtime-auditor", logPath, "POST").status, 403);
    assert.equal(call(handleGatewayClients, "runtime-auditor", routePath).status, 403);
    grant.run("runtime-auditor", "runtime-agent", "client-routes");
    assert.equal(call(handleGatewayClients, "runtime-auditor", routePath).status, 200);
    assert.equal(call(handleGatewayClients, "runtime-auditor", "/gateway/client-routes/other-agent").status, 403);
    db.prepare("UPDATE gateway_audit_assignments SET status = 'revoked' WHERE subject = ?").run("runtime-auditor");
    assert.equal(call(handleGatewayLog, "runtime-auditor", logPath).status, 403);
    assert.equal(call(handleGatewayClients, "runtime-auditor", routePath).status, 403);
  } finally { db.close(); }
});

test("synthetic gateway audit grants are seeded once and do not undo revocation", () => {
  const db = new DatabaseSync(":memory:");
  try {
    initializeWorkspace(db, "test");
    db.prepare("UPDATE gateway_audit_assignments SET status = 'revoked' WHERE subject = ?").run("gateway-log-auditor");
    initializeWorkspace(db, "test");
    assert.equal(db.prepare("SELECT status FROM gateway_audit_assignments WHERE subject = ?").get("gateway-log-auditor").status, "revoked");
  } finally { db.close(); }
});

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
    assert.equal(before.json.system_policy, null);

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
    assert.deepEqual(view.json.system_policy, { version: "policy-limits-v3", prohibited_actions: [], indeterminate_actions: [] });
    await post("officer-case-001", "/limits/SYN-LIMIT-002/publish", { ...limits, policy_version: "policy-limits-v7" });
    assert.deepEqual((await get("reviewer-esc-001", "/officer/cases/SYN-LIMIT-002/limits-review")).json.system_policy,
      { version: "policy-limits-v7", prohibited_actions: ["change-published-award-criteria"], indeterminate_actions: ["apply-negotiation-envelope"] });
    assert.equal(view.json.blocked_attempts.length, 1);
    const { attempt_id, created_at, ...attempt } = view.json.blocked_attempts[0];
    assert.deepEqual(attempt, {
      action: "record-value-commitment", status: "blocked", reason: "case-limit-exceeded", case_limits_version: "case-limits-v1",
      requested_case_limits_version: "case-limits-v1", attempted_by: "officer-case-001",
      escalation: { id: "SYN-LIMIT-001-ESC-1", status: "Open", reason: "case-limit-exceeded", responsible_role: "procurement-reviewer",
        blocking_scope: ["consequential-action"] },
    });

    // A request that names a version other than the one in force shows both, so the two can be told apart.
    await post("officer-case-001", "/limits/SYN-LIMIT-001/actions", { action: "record-value-commitment", value_eur: "100", case_limits_version: "case-limits-v0" });
    const outdated = (await get("reviewer-esc-001", "/officer/cases/SYN-LIMIT-001/limits-review")).json.blocked_attempts.at(-1);
    assert.deepEqual([outdated.reason, outdated.case_limits_version, outdated.requested_case_limits_version],
      ["stale-case-limits-version", "case-limits-v1", "case-limits-v0"]);

    for (const identity of ["supplier-case-001", "staff-case-002", "auditor-limit-001", "agent-amber-pine-01"]) {
      assert.equal((await get(identity, "/officer/cases/SYN-LIMIT-001/limits-review")).status, 403, `${identity} has no reviewer view`);
    }
    assert.equal((await post("reviewer-esc-001", "/officer/cases/SYN-LIMIT-001/limits-review", limits)).status, 403);
    assert.equal((await post("reviewer-esc-001", "/limits/SYN-LIMIT-001/amendments", { ...limits, case_limits_version: "case-limits-v1",
      maximum_total_value_eur: "80000", reason: "A reviewer is not the officer" })).status, 403, "a reviewer still cannot change case limits");
  });
});

test("an independent access auditor reads an organisation's access record with each actor's role, and can change nothing", async () => {
  await product(async ({ get, post }) => {
    const grant = { subject: "agent-amber-pine-01", organisation: "org-amber-pine", case: "tender-amber-17", action: "view-case" };
    assert.equal((await post("admin-amber-pine", "/access/grants", grant)).status, 303);
    assert.equal((await get("agent-amber-pine-01", "/gateway/v1/cases/tender-amber-29", "org-amber-pine")).status, 403);

    const audit = await get("access-auditor-001", "/audit/access/org-amber-pine");
    assert.equal(audit.status, 200);
    assert.deepEqual(audit.json.events.map(({ actor, actor_role, subject, case_id, action, event, result, reason }) =>
      ({ actor, actor_role, subject, case_id, action, event, result, reason })), [
      { actor: "admin-amber-pine", actor_role: "supplier-administrator", subject: "agent-amber-pine-01", case_id: "tender-amber-17",
        action: "view-case", event: "grant", result: "accepted", reason: "" },
      { actor: "agent-amber-pine-01", actor_role: "supplier-agent", subject: "agent-amber-pine-01", case_id: "tender-amber-29",
        action: "view-case", event: "authorization", result: "denied", reason: "no-current-assignment" },
    ]);
    assert.ok(audit.json.events.every((event) => !Number.isNaN(Date.parse(event.created_at))));
    assert.ok(audit.json.events.every((event) => event.organisation === "org-amber-pine"), "each event carries the organisation it was recorded for");
    assert.deepEqual(audit.json.assignments.filter((item) => item.case_id === "tender-amber-17"),
      [{ subject: "agent-amber-pine-01", case_id: "tender-amber-17", action: "view-case", status: "active", granted_by: "admin-amber-pine" }]);

    assert.equal((await get("access-auditor-001", "/audit/access/org-cedar")).status, 403, "an auditor is scoped to its organisations");
    assert.equal((await get("admin-amber-pine", "/audit/access/org-amber-pine")).status, 403, "the independent view is not the administrator's own export");
    assert.equal((await get("access-auditor-001", "/access/audit")).status, 403);
    assert.equal((await post("access-auditor-001", "/access/grants", { ...grant, case: "tender-amber-29" })).status, 403, "an auditor cannot grant");
    assert.equal((await post("access-auditor-001", "/audit/access/org-amber-pine")).status, 403);
  });
});

test("the access auditor sees how the portal would authorise a person's next action, including after a revocation", async () => {
  await product(async ({ get, post }) => {
    const edit = { subject: "officer-cedar", organisation: "org-cedar", case: "case-cedar-41", action: "edit-case" };
    const status = async (identity = "access-auditor-002", subject = "officer-cedar") =>
      get(identity, `/access/authorization-status?subject=${subject}&case=case-cedar-41&action=edit-case`);
    assert.equal((await status()).json.authorization, "denied");
    await post("admin-cedar", "/access/grants", edit);
    assert.deepEqual((await status()).json, { synthetic_only: true, subject: "officer-cedar", case: "case-cedar-41", action: "edit-case", authorization: "allowed" });
    await post("admin-cedar", "/access/revoke", edit);
    assert.equal((await status()).json.authorization, "denied-revoked");
    assert.equal((await post("officer-cedar", "/cases/case-cedar-41/edit", { version: "case-cedar-41-REQ-V1", quantity: "11" })).text, "denied-revoked",
      "the status is the answer the portal gives the person");

    assert.equal((await status("access-auditor-001")).status, 403);
    assert.equal((await status("officer-cedar")).status, 403);
    assert.equal((await status("access-auditor-002", "agent-amber-pine-01")).status, 403, "only people of the auditor's organisations");
    const cedar = (await get("access-auditor-002", "/audit/access/org-cedar")).json;
    assert.equal(cedar.events.find((event) => event.event === "grant").actor_role, "entity-administrator");
    assert.equal(cedar.events.find((event) => event.event === "authorization").actor_role, "entity-officer");
  });
});