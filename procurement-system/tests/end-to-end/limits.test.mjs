import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { join, resolve, dirname } from "node:path";
import { once } from "node:events";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "../..");

async function workspace(run) {
  const dir = await mkdtemp(join(root, ".test-work-limits-"));
  let server;
  async function start() {
    server = spawn(process.execPath, ["src/officer-workspace/server.ts"], {
      cwd: root,
      env: { ...process.env, PORT: "0", HARNESS_PORT: "0", CASE_DB: join(dir, "cases.sqlite") },
      stdio: ["ignore", "pipe", "inherit"],
    });
    const [chunk] = await once(server.stdout, "data");
    return `http://127.0.0.1:${JSON.parse(chunk.toString()).harness_port}`;
  }
  async function stop() {
    if (server && server.exitCode === null) {
      server.kill();
      await once(server, "exit");
    }
  }
  try {
    await run({ start, stop });
  } finally {
    await stop();
    await rm(dir, { recursive: true, force: true });
  }
}

function post(base, path, data, identity = "officer-case-001", extraHeaders = {}) {
  return fetch(base + path, {
    method: "POST",
    headers: {
      "content-type": "application/x-www-form-urlencoded",
      cookie: `mock_session=${identity}`,
      ...extraHeaders,
    },
    body: new URLSearchParams(data),
    redirect: "manual",
  });
}

async function json(response) {
  return response.json();
}

test("officer publishes narrowed, visibility-scoped limits and suppliers see only the published version", async () => {
  await workspace(async ({ start }) => {
    const base = await start();
    const officer = await fetch(`${base}/limits/SYN-LIMIT-001`, {
      headers: { cookie: "mock_session=officer-case-001" },
    });
    assert.equal(officer.status, 200);
    const initial = await json(officer);
    assert.equal(initial.system_policy.version, "policy-limits-v3");
    assert.equal(initial.system_policy.effective_from, "2026-01-01");
    assert.equal(initial.case_limits, null);

    const published = await post(base, "/limits/SYN-LIMIT-001/publish", {
      policy_version: "policy-limits-v3",
      maximum_total_value_eur: "85000",
      maximum_negotiation_adjustment_eur: "12000",
    });
    assert.equal(published.status, 201);
    assert.deepEqual(await json(published), {
      status: "published",
      case_id: "SYN-LIMIT-001",
      policy_version: "policy-limits-v3",
      case_limits_version: "case-limits-v1",
    });
    const officerPage = await fetch(`${base}/cases/SYN-LIMIT-001/limits`, {
      headers: { cookie: "mock_session=officer-case-001" },
    });
    assert.equal(officerPage.status, 200);
    const officerHtml = await officerPage.text();
    assert.match(officerHtml, /policy-limits-v3/);
    assert.match(officerHtml, /case-limits-v1/);
    assert.match(officerHtml, /12000/);
    await post(base, "/limits/SYN-LIMIT-002/publish", {
      policy_version: "policy-limits-v7",
      maximum_total_value_eur: "85000",
      maximum_negotiation_adjustment_eur: "12000",
    });

    const supplier = await fetch(`${base}/supplier/cases/SYN-LIMIT-001`, {
      headers: { cookie: "mock_session=supplier-case-001" },
    });
    assert.equal(supplier.status, 200);
    assert.deepEqual(await json(supplier), {
      case_id: "SYN-LIMIT-001",
      case_limits_version: "case-limits-v1",
      supplier_visible_limits: { maximum_total_value_eur: 85000 },
    });
    const supplierPage = await fetch(`${base}/supplier/limits/SYN-LIMIT-001`, {
      headers: { cookie: "mock_session=supplier-case-001" },
    });
    assert.equal(supplierPage.status, 200);
    const supplierHtml = await supplierPage.text();
    assert.match(supplierHtml, /85000/);
    assert.doesNotMatch(supplierHtml, /12000|maximum_negotiation_adjustment/);
    const unrelatedSupplier = await fetch(`${base}/supplier/cases/SYN-LIMIT-002`, {
      headers: { cookie: "mock_session=supplier-case-002" },
    });
    assert.equal(unrelatedSupplier.status, 200);
    assert.equal(JSON.stringify(await json(unrelatedSupplier)).includes("12000"), false);
  });
});

test("limit decisions record exact policy source, effective date and case version; stale versions block", async () => {
  await workspace(async ({ start }) => {
    const base = await start();
    await post(base, "/limits/SYN-LIMIT-001/publish", {
      policy_version: "policy-limits-v3",
      maximum_total_value_eur: "85000",
      maximum_negotiation_adjustment_eur: "12000",
    });
    const action = await post(base, "/limits/SYN-LIMIT-001/actions", {
      action: "record-value-commitment",
      value_eur: "80000",
      case_limits_version: "case-limits-v1",
    });
    assert.equal(action.status, 200);
    assert.deepEqual(await json(action), {
      status: "applied",
      action: "record-value-commitment",
      policy_version: "policy-limits-v3",
      policy_source: "synthetic-central-policy-fixture",
      policy_effective_from: "2026-01-01",
      case_limits_version: "case-limits-v1",
      legal_permission: "not-established",
    });

    assert.equal((await post(base, "/limits/SYN-LIMIT-001/actions", {
      action: "record-value-commitment",
      value_eur: "80000",
      case_limits_version: "case-limits-v0",
    })).status, 409);

    const audit = await fetch(`${base}/audit/cases/SYN-LIMIT-001`, {
      headers: { cookie: "mock_session=auditor-limit-001" },
    });
    assert.equal(audit.status, 200);
    const evidence = await json(audit);
    assert.deepEqual(Object.fromEntries([
      "action", "status", "policy_version", "policy_source", "policy_effective_from",
      "case_limits_version", "legal_permission",
    ].map((key) => [key, evidence.case_limits.actions[0][key]])), {
      action: "record-value-commitment",
      status: "applied",
      policy_version: "policy-limits-v3",
      policy_source: "synthetic-central-policy-fixture",
      policy_effective_from: "2026-01-01",
      case_limits_version: "case-limits-v1",
      legal_permission: "not-established",
    });
    assert.equal(evidence.case_limits.actions[0].actor_id, "officer-case-001");
    assert.ok(evidence.case_limits.actions[0].created_at);
  });
});

test("case-boundary overruns and administrator attempts cannot change published limits", async () => {
  await workspace(async ({ start }) => {
    const base = await start();
    await post(base, "/limits/SYN-LIMIT-001/publish", {
      policy_version: "policy-limits-v3",
      maximum_total_value_eur: "85000",
      maximum_negotiation_adjustment_eur: "12000",
    });
    const overrun = await post(base, "/limits/SYN-LIMIT-001/actions", {
      action: "record-value-commitment",
      value_eur: "85001",
      case_limits_version: "case-limits-v1",
    });
    assert.equal(overrun.status, 409);
    assert.deepEqual(await json(overrun), {
      status: "blocked",
      reason: "case-limit-exceeded",
      action: "record-value-commitment",
    });

    const login = await fetch(`${base}/login?identity=admin-amber-pine`, { redirect: "manual" });
    const adminToken = login.headers.get("set-cookie").split(";")[0].split("=")[1];
    const adminAttempt = await post(base, "/limits/SYN-LIMIT-001/amendments", {
      policy_version: "policy-limits-v3",
      case_limits_version: "case-limits-v1",
      maximum_total_value_eur: "100000",
      maximum_negotiation_adjustment_eur: "12000",
      reason: "Synthetic administrator override",
    }, adminToken);
    assert.equal(adminAttempt.status, 403);

    const audit = await fetch(`${base}/audit/cases/SYN-LIMIT-001`, {
      headers: { cookie: "mock_session=auditor-limit-001" },
    });
    const evidence = await json(audit);
    assert.equal(evidence.case_limits.actions.length, 0);
    assert.equal(evidence.case_limits.current_version, "case-limits-v1");
    assert.equal(evidence.case_limits.escalations.length, 1);
  });
});

test("widening, prohibited and indeterminate actions are blocked, escalated, and never applied", async () => {
  await workspace(async ({ start }) => {
    const base = await start();
    assert.equal((await post(base, "/limits/SYN-LIMIT-002/publish", {
      policy_version: "policy-limits-v7",
      maximum_total_value_eur: "85000",
      maximum_negotiation_adjustment_eur: "12000",
    })).status, 201);

    const widened = await post(base, "/limits/SYN-LIMIT-002/amendments", {
      policy_version: "policy-limits-v7",
      case_limits_version: "case-limits-v1",
      maximum_total_value_eur: "105000",
      maximum_negotiation_adjustment_eur: "12000",
      reason: "Synthetic attempted widening",
    });
    assert.equal(widened.status, 409);
    assert.deepEqual(await json(widened), {
      status: "blocked",
      reason: "case-limit-exceeds-system-limit",
      case_limits_version: "case-limits-v1",
    });

    const prohibited = await post(base, "/limits/SYN-LIMIT-002/actions", {
      action: "change-published-award-criteria",
      case_limits_version: "case-limits-v1",
    });
    assert.equal(prohibited.status, 409);
    assert.equal((await json(prohibited)).reason, "prohibited-by-policy");

    const indeterminate = await post(base, "/limits/SYN-LIMIT-002/actions", {
      action: "apply-negotiation-envelope",
      value_eur: "1000",
      case_limits_version: "case-limits-v1",
    });
    assert.equal(indeterminate.status, 409);
    assert.equal((await json(indeterminate)).reason, "policy-indeterminate");
    const attemptedWaiver = await post(base, "/limits/SYN-LIMIT-002/actions", {
      action: "record-value-commitment",
      value_eur: "1000",
      case_limits_version: "case-limits-v1",
      override_mandatory_legal_check: "true",
    });
    assert.equal(attemptedWaiver.status, 409);
    assert.equal((await json(attemptedWaiver)).reason, "mandatory-legal-check-cannot-be-waived");

    const audit = await fetch(`${base}/audit/cases/SYN-LIMIT-002`, {
      headers: { cookie: "mock_session=auditor-limit-002" },
    });
    const evidence = await json(audit);
    assert.equal(evidence.case_limits.current_version, "case-limits-v1");
    assert.deepEqual(evidence.case_limits.attempts.map(({ status, reason }) => ({ status, reason })), [
      { status: "blocked", reason: "case-limit-exceeds-system-limit" },
      { status: "blocked", reason: "prohibited-by-policy" },
      { status: "blocked", reason: "policy-indeterminate" },
      { status: "blocked", reason: "mandatory-legal-check-cannot-be-waived" },
    ]);
    assert.equal(evidence.case_limits.actions.length, 0);
    assert.equal(evidence.case_limits.escalations.length, 4);
    assert.ok(evidence.case_limits.escalations.every((item) => item.status === "Open"));

    const reviewer = await post(base, "/escalations/SYN-LIMIT-002-ESC-2/decision", {
      outcome: "proceed",
      rationale: "Attempt to override a policy prohibition",
    }, "reviewer-esc-002");
    assert.equal(reviewer.status, 409);
  });
});

test("formal narrowing amendment creates an immutable version and subsequent actions cite it", async () => {
  await workspace(async ({ start }) => {
    const base = await start();
    await post(base, "/limits/SYN-LIMIT-002/publish", {
      policy_version: "policy-limits-v7",
      maximum_total_value_eur: "85000",
      maximum_negotiation_adjustment_eur: "12000",
    });
    const amendment = await post(base, "/limits/SYN-LIMIT-002/amendments", {
      policy_version: "policy-limits-v7",
      case_limits_version: "case-limits-v1",
      maximum_total_value_eur: "80000",
      maximum_negotiation_adjustment_eur: "10000",
      reason: "Formal synthetic tender amendment narrows the case limits",
    });
    assert.equal(amendment.status, 201);
    assert.deepEqual(await json(amendment), {
      status: "published",
      case_limits_version: "case-limits-v2",
    });

    const action = await post(base, "/limits/SYN-LIMIT-002/actions", {
      action: "record-value-commitment",
      value_eur: "79000",
      case_limits_version: "case-limits-v2",
    });
    assert.equal(action.status, 200);
    assert.equal((await json(action)).case_limits_version, "case-limits-v2");

    const audit = await fetch(`${base}/audit/cases/SYN-LIMIT-002`, {
      headers: { cookie: "mock_session=auditor-limit-002" },
    });
    const evidence = await json(audit);
    assert.deepEqual(evidence.case_limits.versions.map(({ version, status, limits }) => ({
      version, status, limits,
    })), [
      {
        version: "case-limits-v1",
        status: "superseded",
        limits: { maximum_total_value_eur: 85000, maximum_negotiation_adjustment_eur: 12000 },
      },
      {
        version: "case-limits-v2",
        status: "published",
        limits: { maximum_total_value_eur: 80000, maximum_negotiation_adjustment_eur: 10000 },
      },
    ]);
    assert.equal(evidence.case_limits.actions[0].policy_version, "policy-limits-v7");
    assert.equal(evidence.case_limits.actions[0].case_limits_version, "case-limits-v2");
  });
});

test("supplier agents receive only published limits through the X-Road gateway trace", async () => {
  await workspace(async ({ start }) => {
    const base = await start();
    await post(base, "/limits/SYN-LIMIT-001/publish", {
      policy_version: "policy-limits-v3",
      maximum_total_value_eur: "85000",
      maximum_negotiation_adjustment_eur: "12000",
    });
    const login = await fetch(`${base}/login?identity=agent-amber-pine-01`, { redirect: "manual" });
    const cookie = login.headers.get("set-cookie").split(";")[0];
    const tokenResponse = await fetch(`${base}/mock/xroad-token?member=org-amber-pine`, {
      headers: { cookie },
    });
    const { token } = await json(tokenResponse);
    const gateway = await fetch(`${base}/gateway/cases/SYN-LIMIT-001`, {
      headers: { cookie, "x-mock-xroad-token": token },
    });
    assert.equal(gateway.status, 200);
    const trace = await json(gateway);
    assert.deepEqual(trace.supplier_visible_limits, { maximum_total_value_eur: 85000 });
    assert.equal(JSON.stringify(trace).includes("12000"), false);
    assert.equal(JSON.stringify(trace).includes("internal_negotiation"), false);

    const silverLogin = await fetch(`${base}/login?identity=agent-silver-birch-01`, { redirect: "manual" });
    const silverCookie = silverLogin.headers.get("set-cookie").split(";")[0];
    const silverTokenResponse = await fetch(`${base}/mock/xroad-token?member=org-silver-birch`, {
      headers: { cookie: silverCookie },
    });
    const { token: silverToken } = await json(silverTokenResponse);
    await post(base, "/limits/SYN-LIMIT-002/publish", {
      policy_version: "policy-limits-v7",
      maximum_total_value_eur: "85000",
      maximum_negotiation_adjustment_eur: "12000",
    });
    const betaTrace = await fetch(`${base}/gateway/cases/SYN-LIMIT-002`, {
      headers: { cookie: silverCookie, "x-mock-xroad-token": silverToken },
    });
    assert.equal(betaTrace.status, 200);
    assert.equal(JSON.stringify(await json(betaTrace)).includes("12000"), false);
    const mismatchedTrace = await fetch(`${base}/gateway/cases/SYN-LIMIT-002`, {
      headers: { cookie, "x-mock-xroad-token": silverToken },
    });
    assert.equal(mismatchedTrace.status, 403);
  });
});
