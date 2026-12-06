import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdir, rm } from "node:fs/promises";
import { join, resolve, dirname } from "node:path";
import { once } from "node:events";
import { fileURLToPath } from "node:url";
import { initializeWorkspace } from "../../src/storage/initialize.ts";
import { openLocalWorkspace } from "../../src/storage/workspace.ts";
import { createOfficerServer } from "../../src/officer-workspace/server.ts";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "../..");

async function workspace(run) {
  const dir = join(root, `.operations-test-${process.pid}-${Date.now()}`);
  await mkdir(dir);
  const server = spawn(process.execPath, ["src/officer-workspace/server.ts"], {
    cwd: root, env: { ...process.env, PORT: "0", HARNESS_PORT: "0", CASE_DB: join(dir, "cases.sqlite") },
    stdio: ["ignore", "pipe", "inherit"],
  });
  try {
    const [chunk] = await once(server.stdout, "data");
    await run(`http://127.0.0.1:${JSON.parse(chunk.toString()).harness_port}`);
  } finally {
    if (server.exitCode === null) { server.kill(); await once(server, "exit"); }
    await rm(dir, { recursive: true, force: true });
  }
}

function request(base, path, identity, options = {}) {
  return fetch(base + path, {
    ...options,
    headers: {
      ...(options.headers ?? {}),
      ...(options.body ? { "content-type": "application/x-www-form-urlencoded" } : {}),
      cookie: `mock_session=${identity}`,
    },
  });
}

function post(base, path, identity, values = {}, headers = {}) {
  return request(base, path, identity, {
    method: "POST",
    redirect: "manual",
    headers,
    body: new URLSearchParams(values),
  });
}

test("configured incident work and assignments stay scoped without fixture identities", async () => {
  const store = await openLocalWorkspace(":memory:", (db) => initializeWorkspace(db, "empty"));
  await store.run((db) => {
    const principal = db.prepare("INSERT INTO workspace_mock_principals VALUES (?, 0, 0, 0, 0, 0, 1, NULL, NULL, 'active')");
    for (const identity of ["operator", "reviewer", "supplier", "auditor"]) principal.run(identity);
    const work = db.prepare("INSERT INTO incident_work VALUES (?, ?, ?, 'in_progress', ?, ?)");
    for (const [id, incident] of [["work-A", "INC-RED"], ["work-B", "INC-RED"], ["work-C", "INC-BLUE"]]) {
      work.run(id, incident, "supplier", "2031-04-15T12:00:00Z", "2031-04-15T12:00:00Z");
    }
    db.prepare("INSERT INTO incident_pause_targets VALUES (?, ?, 1)").run("INC-RED", "work-A");
    const role = db.prepare("INSERT INTO incident_role_assignments VALUES (?, ?, ?, 'active')");
    role.run("INC-RED", "operator", "platform-administrator");
    role.run("INC-RED", "reviewer", "procurement-reviewer");
    role.run("INC-RED", "auditor", "audit");
    db.prepare("INSERT INTO incident_supplier_assignments VALUES (?, ?, 'active')").run("work-A", "supplier");
  });
  const server = createOfficerServer(store, undefined, { keyRequired: false, syntheticHarness: true });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  try {
    const base = `http://127.0.0.1:${server.address().port}`;
    assert.equal((await request(base, "/operations/incidents/INC-RED", "operator")).status, 200);
    assert.equal((await request(base, "/operations/incidents/INC-BLUE", "operator")).status, 403);
    assert.equal((await post(base, "/operations/incidents/INC-RED/pause", "operator", {
      reason: "An affected dependency requires review.",
    })).status, 303);
    const audit = await (await request(base, "/operations/audit/INC-RED", "auditor")).json();
    assert.deepEqual(audit.work.map(({ id, state }) => [id, state]), [["work-A", "paused"], ["work-B", "in_progress"]]);
    assert.deepEqual(audit.escalation.blocking_scope, ["work-A"]);
    assert.equal((await request(base, "/operations/audit/INC-BLUE", "auditor")).status, 403);
    assert.equal((await request(base, "/supplier/operations/work-A", "supplier")).status, 200);
    assert.equal((await request(base, "/supplier/operations/work-B", "supplier")).status, 403);
    await store.run((db) => db.prepare("UPDATE incident_role_assignments SET status = 'revoked' WHERE identity = ?").run("reviewer"));
    assert.equal((await post(base, "/operations/work/work-A/resolve", "reviewer", {
      outcome: "proceed", reason: "The dependency is available again.",
    })).status, 403);
    assert.equal((await (await request(base, "/operations/audit/INC-RED", "auditor")).json()).work[0].state, "paused");
  } finally {
    await new Promise((resolve) => server.close(resolve));
    await store.close();
  }
});

test("an authorised operator pauses only affected work and escalates the recorded reason", async () => {
  await workspace(async (base) => {
    assert.equal((await post(base, "/operations/incidents/OPS-001/pause", "ops-admin-001", {
      reason: "A dependency outage requires review before affected work can continue.",
    })).status, 303);

    const queue = await request(base, "/operations/incidents/OPS-001", "ops-reviewer-001");
    assert.equal(queue.status, 200);
    const html = await queue.text();
    assert.match(html, /A dependency outage requires review before affected work can continue\./);
    assert.match(html, /ops001-work-resume/);
    assert.match(html, /ops001-work-cancel/);
    assert.doesNotMatch(html, /ops001-work-unrelated.*paused/s);

    for (const id of ["ops001-work-resume", "ops001-work-cancel"]) {
      const supplier = await request(base, `/supplier/operations/${id}`, `ops-supplier-${id}`);
      assert.equal(supplier.status, 200);
      assert.match(await supplier.text(), /paused/);
    }
    assert.equal((await request(base, "/supplier/operations/ops001-work-resume", "ops-supplier-ops001-work-cancel")).status, 403);

    const gateway = await request(base, "/gateway/operations/ops001-work-resume", "ops-gateway-001");
    assert.equal(gateway.status, 200);
    assert.match(await gateway.text(), /paused/);

    const evidence = await (await request(base, "/operations/audit/OPS-001", "ops-auditor-001")).json();
    assert.deepEqual(evidence.work.map(({ id, state }) => [id, state]), [
      ["ops001-work-cancel", "paused"],
      ["ops001-work-resume", "paused"],
      ["ops001-work-unrelated", "in_progress"],
    ]);
    assert.equal(evidence.escalation.reason, "A dependency outage requires review before affected work can continue.");
    assert.equal(evidence.escalation.responsible_role, "procurement-reviewer");
    assert.deepEqual(evidence.escalation.blocking_scope, ["ops001-work-resume", "ops001-work-cancel"]);
    assert.equal(evidence.events[0].actor, "ops-admin-001");
    assert.equal(evidence.events[0].action, "pause");
    const trace = await (await request(base, "/operations/traces/OPS-001", "ops-trace-reader-001")).json();
    const traceText = JSON.stringify(trace);
    assert.doesNotMatch(traceText, /ops001-work-|ops-admin-001|dependency outage|reason|actor/i);
  });
});

test("unauthorised resolutions are denied without changing state, deadlines or content-free trace scope", async () => {
  await workspace(async (base) => {
    const privateContent = "OPS002-PRIVATE-CONTENT-CANARY-7f4e3a9c";
    const credential = "OPS002-SYNTHETIC-CREDENTIAL-CANARY-a1d8c6b5";
    assert.equal((await request(base, "/operations/incidents/OPS-002", "ops-unauthorised-001")).status, 403);
    for (const outcome of ["proceed", "stop"]) {
      assert.equal((await post(base, "/operations/work/ops002-paused-work/resolve", "ops-unauthorised-001", {
        outcome, reason: `${privateContent} ${credential}`,
      })).status, 403);
    }

    const exportResponse = await request(base, "/operations/audit/OPS-002", "ops-auditor-002");
    assert.equal(exportResponse.status, 200);
    const evidence = await exportResponse.json();
    assert.deepEqual(evidence.work, [{
      id: "ops002-paused-work",
      state: "paused",
      original_deadline: "2031-04-15T12:00:00Z",
      current_deadline: "2031-04-15T12:00:00Z",
    }]);
    assert.deepEqual(evidence.events.slice(-2).map(({ action, result, actor }) => ({ action, result, actor })), [
      { action: "resume", result: "denied", actor: "ops-unauthorised-001" },
      { action: "cancel", result: "denied", actor: "ops-unauthorised-001" },
    ]);

    const traceResponse = await request(base, "/operations/traces/OPS-002", "ops-trace-reader-002");
    assert.equal(traceResponse.status, 200);
    const traceText = await traceResponse.text();
    assert.doesNotMatch(traceText, /ops-unauthorised-001|PRIVATE-CONTENT-CANARY|CREDENTIAL-CANARY/);
    assert.doesNotMatch(traceText, /reason|actor|work_id|authorization|credential/i);
    assert.equal((await request(base, "/operations/traces/OPS-002", "ops-auditor-002")).status, 403);
    assert.equal((await request(base, "/operations/traces/OPS-001", "ops-trace-reader-002")).status, 403);
    assert.equal((await request(base, "/operations/audit/OPS-002", "ops-trace-reader-002")).status, 403);
    assert.equal((await request(base, "/operations/audit/OPS-001", "ops-auditor-002")).status, 403);

    const kpis = await (await request(base, "/operations/kpis/OPS-002", "ops-kpi-reader-002")).json();
    assert.equal(kpis.paused, 1);
    assert.equal(kpis.resumed, 0);
    assert.equal(kpis.cancelled, 0);
    assert.equal((await request(base, "/operations/kpis/OPS-002", "ops-auditor-002")).status, 403);
    assert.equal((await request(base, "/operations/kpis/OPS-001", "ops-kpi-reader-002")).status, 403);
  });
});

test("an authorised reviewer records decisions before resuming one item and cancelling another", async () => {
  await workspace(async (base) => {
    await post(base, "/operations/incidents/OPS-001/pause", "ops-admin-001", {
      reason: "A dependency outage requires review before affected work can continue.",
    });
    for (const [id, outcome, reason, state] of [
      ["ops001-work-resume", "proceed", "The synthetic dependency recovered; continuation is authorised.", "resumed"],
      ["ops001-work-cancel", "stop", "This synthetic work item cannot safely continue.", "cancelled"],
    ]) {
      assert.equal((await post(base, `/operations/work/${id}/resolve`, "ops-reviewer-001", {
        outcome, reason,
      })).status, 303);
      const supplier = await request(base, `/supplier/operations/${id}`, `ops-supplier-${id}`);
      assert.equal(supplier.status, 200);
      assert.match(await supplier.text(), new RegExp(state));
    }

    const evidence = await (await request(base, "/operations/audit/OPS-001", "ops-auditor-001")).json();
    assert.equal(evidence.escalation.status, "Resolved");
    const resumeEvents = evidence.events.filter((event) => event.work_id === "ops001-work-resume").slice(-2);
    assert.deepEqual(resumeEvents.map(({ action, result, outcome, authority }) => ({ action, result, outcome, authority })), [
      { action: "decision-proceed", result: "authorised", outcome: "authorised-proceed", authority: "authorised" },
      { action: "work-state", result: "authorised", outcome: "resumed", authority: "authorised" },
    ]);
    assert.ok(resumeEvents[0].created_at <= resumeEvents[1].created_at);
    const cancelEvents = evidence.events.filter((event) => event.work_id === "ops001-work-cancel").slice(-2);
    assert.deepEqual(cancelEvents.map(({ action, result, outcome }) => ({ action, result, outcome })), [
      { action: "decision-stop", result: "authorised", outcome: "stop" },
      { action: "work-state", result: "authorised", outcome: "cancelled" },
    ]);
    assert.ok(evidence.work.every((item) => item.original_deadline === item.current_deadline));

    const kpis = await (await request(base, "/operations/kpis/OPS-001", "ops-kpi-reader-001")).json();
    assert.equal(kpis.paused, 0);
    assert.equal(kpis.resumed, 1);
    assert.equal(kpis.cancelled, 1);
  });
});

test("supplier response failure is surfaced to operators and recoverable through the gateway", async () => {
  await workspace(async (base) => {
    await post(base, "/operations/incidents/OPS-001/pause", "ops-admin-001", {
      reason: "A dependency outage requires review before affected work can continue.",
    });
    const workId = "ops001-work-resume";
    assert.equal((await post(base, `/operations/work/${workId}/resolve`, "ops-reviewer-001", {
      outcome: "proceed",
      reason: "The synthetic dependency recovered; continuation is authorised.",
    }, { "x-synthetic-gateway-failure": "1" })).status, 303);

    const operatorPage = await request(base, "/operations/incidents/OPS-001", "ops-reviewer-001");
    assert.match(await operatorPage.text(), /Response \/ recovery failures/);
    const gateway = await (await request(base, `/gateway/operations/${workId}`, "ops-gateway-001")).json();
    assert.equal(gateway.notifications.at(-1).delivery_status, "failed");
    const failedKpis = await (await request(base, "/operations/kpis/OPS-001", "ops-kpi-reader-001")).json();
    assert.equal(failedKpis.failed_supplier_responses, 1);

    assert.equal((await post(base, `/operations/work/${workId}/notifications/retry`, "ops-reviewer-001")).status, 303);
    const recoveredPage = await request(base, "/operations/incidents/OPS-001", "ops-reviewer-001");
    assert.doesNotMatch(await recoveredPage.text(), /Response \/ recovery failures/);
    const supplier = await request(base, `/supplier/operations/${workId}`, "ops-supplier-ops001-work-resume");
    assert.match(await supplier.text(), /resumed \(delivered\)/);
    const recoveredGateway = await (await request(base, `/gateway/operations/${workId}`, "ops-gateway-001")).json();
    assert.equal(recoveredGateway.notifications.at(-1).delivery_status, "delivered");
    const audit = await (await request(base, "/operations/audit/OPS-001", "ops-auditor-001")).json();
    assert.ok(audit.events.some((event) => event.action === "supplier-notification" && event.result === "failed"));
    assert.ok(audit.events.some((event) => event.action === "notification-retry" && event.result === "recovered"));
  });
});

test("the incident's escalation record is readable by an operator who takes no part, while it is open and after it is resolved", async () => {
  await workspace(async (base) => {
    const reason = "A dependency outage requires review before affected work can continue.";
    const record = () => request(base, "/operations/incidents/OPS-001/escalation", "ops-reviewer-001");
    assert.deepEqual(await (await record()).json(), { synthetic_only: true, incident: "OPS-001", escalation: null });

    assert.equal((await post(base, "/operations/incidents/OPS-001/pause", "ops001-pause-administrator", { reason })).status, 303);
    const routed = { reason, responsible_role: "procurement-reviewer", blocking_scope: ["ops001-work-resume", "ops001-work-cancel"] };
    assert.deepEqual((await (await record()).json()).escalation, { status: "Open", ...routed });
    for (const [id, outcome] of [["ops001-work-resume", "proceed"], ["ops001-work-cancel", "stop"]]) {
      assert.equal((await post(base, `/operations/work/${id}/resolve`, "ops001-procurement-reviewer",
        { outcome, reason: "The synthetic reviewer recorded this resolution." })).status, 303);
    }
    assert.deepEqual((await (await record()).json()).escalation, { status: "Resolved", ...routed });

    const evidence = await (await request(base, "/operations/audit/OPS-001", "ops-auditor-001")).json();
    assert.deepEqual([...new Set(evidence.events.filter((event) => event.action !== "supplier-notification").map((event) => `${event.actor}/${event.actor_role}`))],
      ["ops001-pause-administrator/platform-administrator", "ops001-procurement-reviewer/procurement-reviewer"]);
    for (const identity of ["ops-unauthorised-001", "ops002-unauthorised-resolver", "ops-auditor-001", "ops-supplier-ops001-work-resume"]) {
      assert.equal((await request(base, "/operations/incidents/OPS-001/escalation", identity)).status, 403, `${identity} has no incident console`);
    }
    assert.equal((await post(base, "/operations/work/ops002-paused-work/resolve", "ops001-pause-administrator",
      { outcome: "proceed", reason: "An administrator is not the reviewer." })).status, 403, "an administrator cannot resolve");
  });
});