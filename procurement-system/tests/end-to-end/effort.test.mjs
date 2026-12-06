import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { campaignKpis, loadCampaign } from "../../src/reporting/campaign.ts";

async function withServer(run, environment = {}) {
  const server = spawn(process.execPath, ["src/officer-workspace/server.ts"], {
    cwd: new URL("../..", import.meta.url),
    env: { ...process.env, PORT: "0", CASE_DB: ":memory:", WORKSPACE_PROFILE: "test",
      OBSERVED_EFFORT_ENABLED: undefined, ...environment },
    stdio: ["ignore", "pipe", "inherit"],
  });
  try {
    const [chunk] = await Promise.race([
      once(server.stdout, "data"),
      once(server, "exit").then(([code]) => { throw new Error(`Workspace exited before startup: ${code}`); }),
    ]);
    await run(`http://127.0.0.1:${JSON.parse(chunk.toString()).port}`);
  } finally {
    if (server.exitCode === null && server.signalCode === null) {
      const exited = once(server, "exit");
      server.kill();
      await exited;
    }
  }
}

const as = (identity) => ({ cookie: `mock_session=${identity}`, "content-type": "application/x-www-form-urlencoded" });
async function accessCookie(base, identity, headers = {}) {
  const login = await fetch(`${base}/login?identity=${identity}`, { redirect: "manual", headers });
  return { ...headers, cookie: login.headers.get("set-cookie").split(";")[0], "content-type": "application/x-www-form-urlencoded" };
}
const post = (base, headers, fields) => fetch(`${base}/measurement/effort`, { method: "POST", headers, body: new URLSearchParams(fields) });
const postObserved = (base, headers, fields) => fetch(`${base}/measurement/observed-effort`, {
  method: "POST", headers, body: new URLSearchParams(fields),
});

test("observed effort is disabled by default on workspace pages and the API in every deployment environment", async () => {
  const accessKey = "synthetic-access-key-for-tests-123456";
  const privateMode = {
    SYNTHETIC_PRIVATE_DEPLOYMENT: "internal-container-apps", SYNTHETIC_ONLY: "true",
    REAL_RIA_CONNECTION: "false", SYNTHETIC_ACCESS_KEY: accessKey,
    RELEASE_IMAGE: `example.test/workspace@sha256:${"a".repeat(64)}`, AGENT_VERSION: "test-agent",
    APPLICATIONINSIGHTS_CONNECTION_STRING: "InstrumentationKey=00000000-0000-0000-0000-000000000000;IngestionEndpoint=https://127.0.0.1:9/",
    AZURE_CLIENT_ID: "00000000-0000-0000-0000-000000000000",
  };
  for (const environment of [
    {},
    { OBSERVED_EFFORT_ENABLED: "false" },
    { OBSERVED_EFFORT_ENABLED: "TRUE" },
    ...["test", "qualification", "prod-sim"].map((name) => ({ ...privateMode, DEPLOYMENT_ENVIRONMENT: name })),
  ]) {
    await withServer(async (base) => {
      const key = environment.SYNTHETIC_ACCESS_KEY ? { "x-synthetic-access-key": accessKey } : {};
      const officer = { ...as("officer-case-001"), ...key };
      const reference = "EFFORT-DEFAULT-SYNTHETIC";
      const created = await fetch(`${base}/cases`, { method: "POST", headers: officer, redirect: "manual",
        body: new URLSearchParams({ reference, need: "Synthetic chairs", quantity: "3" }) });
      assert.ok(created.status < 400);
      const supplier = await accessCookie(base, "supplier-amber-pine", key);
      const admin = await accessCookie(base, "admin-amber-pine", key);
      const grant = await fetch(`${base}/access/grants`, { method: "POST", headers: admin, redirect: "manual",
        body: new URLSearchParams({ subject: "supplier-amber-pine", organisation: "org-amber-pine",
          case: "SYN-LIMIT-001", action: "view-case" }) });
      assert.ok(grant.status < 400);
      for (const [path, headers] of [
        [`/workspace/officer/${reference}`, officer],
        ["/workspace/supplier/SYN-LIMIT-001/offer-A-v1", supplier],
        ["/officer/cases/SYN-REVIEW-001/award/portal", officer],
      ]) {
        const page = await fetch(`${base}${path}`, { headers });
        assert.equal(page.status, 200);
        assert.doesNotMatch(await page.text(), /data-observed-effort-tracker|\/measurement\/observed-effort/);
      }
      for (const [headers, event] of [
        [officer, { case: reference, activity: "case-review" }],
        [supplier, { case: "SYN-LIMIT-001", activity: "response-preparation", response_reference: "offer-A-v1" }],
      ]) {
        const denied = await postObserved(base, headers, { ...event,
          event_id: "75e4c945-2041-41c4-86b8-8ded4f0ef951", active_seconds: "30" });
        assert.equal(denied.status, 403);
        assert.equal((await denied.json()).status, "observed-effort-disabled");
      }
      for (const caseId of [reference, "SYN-LIMIT-001"]) {
        const view = await (await fetch(`${base}/measurement/effort?case=${caseId}`, {
          headers: { ...as("assurance-owner"), ...key },
        })).json();
        assert.deepEqual(view.observed, []);
      }
      assert.equal((await post(base, officer, { case: reference, subject: "buyer", hours: "1",
        kind: "measured", activity: "case review" })).status, 201);
    }, environment);
  }
});

test("focused active time is recorded once per user, case, activity and supplier response without replacing self-reports", async () => {
  await withServer(async (base) => {
    const officer = as("officer-case-001");
    const created = await fetch(`${base}/cases`, { method: "POST", headers: officer, redirect: "manual",
      body: new URLSearchParams({ reference: "EFFORT-OBS-001-SYNTHETIC", need: "Synthetic chairs", quantity: "3" }) });
    assert.ok(created.status < 400);
    for (const path of ["/workspace/officer/EFFORT-OBS-001-SYNTHETIC", "/officer/cases/SYN-REVIEW-001/award/portal"]) {
      const page = await fetch(`${base}${path}`, { headers: officer });
      assert.equal(page.status, 200);
      assert.match(await page.text(), /data-observed-effort-tracker[\s\S]*data-observed-effort-notice/);
    }

    const buyerEvent = { event_id: "75e4c945-2041-41c4-86b8-8ded4f0ef951", case: "EFFORT-OBS-001-SYNTHETIC",
      activity: "case-review", active_seconds: "30" };
    const buyer = await postObserved(base, officer, buyerEvent);
    assert.equal(buyer.status, 201);
    assert.equal((await postObserved(base, officer, buyerEvent)).status, 200);

    const supplier = await accessCookie(base, "supplier-amber-pine");
    const admin = await accessCookie(base, "admin-amber-pine");
    const granted = await fetch(`${base}/access/grants`, { method: "POST", headers: admin,
      body: new URLSearchParams({ subject: "supplier-amber-pine", organisation: "org-amber-pine",
        case: "SYN-LIMIT-001", action: "view-case" }) });
    assert.ok(granted.status < 400, await granted.text());
    const supplierPage = await fetch(`${base}/workspace/supplier/SYN-LIMIT-001/offer-A-v1`, { headers: supplier });
    assert.equal(supplierPage.status, 200);
    assert.match(await supplierPage.text(), /data-observed-effort-tracker[\s\S]*data-observed-effort-notice/);
    const supplierEvent = { event_id: "20a42f26-8aa2-4c53-8ce7-539124ae14e4", case: "SYN-LIMIT-001",
      activity: "response-preparation", response_reference: "OFFER-V2", active_seconds: "15" };
    assert.equal((await postObserved(base, supplier, supplierEvent)).status, 201);
    assert.equal((await postObserved(base, supplier, { ...supplierEvent, event_id: "a1b01887-182f-4f4f-9f4f-f01f5848882d",
      response_reference: "" })).status, 400);
    assert.equal((await postObserved(base, supplier, { ...supplierEvent, event_id: "4960a7fd-83d6-4a14-913a-8a24838cda95",
      active_seconds: "61" })).status, 400);
    assert.equal((await postObserved(base, as("agent-amber-pine-01"), { ...buyerEvent,
      event_id: "6f798071-bc3a-41f5-bc99-0c8b3c1618a5" })).status, 403);

    const view = await (await fetch(`${base}/measurement/effort?case=EFFORT-OBS-001-SYNTHETIC`, {
      headers: as("assurance-owner"),
    })).json();
    assert.equal(view.observed.length, 1);
    assert.deepEqual([view.observed[0].actor, view.observed[0].subject, view.observed[0].activity,
      view.observed[0].responseReference, view.observed[0].activeSeconds],
    ["officer-case-001", "buyer", "case-review", null, 30]);
    assert.deepEqual(view.reports, []);
    const supplierView = await (await fetch(`${base}/measurement/effort?case=SYN-LIMIT-001`, {
      headers: as("assurance-owner"),
    })).json();
    assert.deepEqual([supplierView.observed[0].actor, supplierView.observed[0].subject,
      supplierView.observed[0].responseReference, supplierView.observed[0].activeSeconds],
    ["supplier-amber-pine", "org-amber-pine", "OFFER-V2", 15]);
  }, { OBSERVED_EFFORT_ENABLED: "true" });
});

test("officers and supplier representatives record explicit effort, corrections and completeness for their own side", async () => {
  await withServer(async (base) => {
    const officer = as("officer-case-001");
    const created = await fetch(`${base}/cases`, { method: "POST", headers: officer, redirect: "manual",
      body: new URLSearchParams({ reference: "EFFORT-001-SYNTHETIC", need: "Synthetic chairs", quantity: "3" }) });
    assert.ok(created.status < 400);

    const first = await post(base, officer, { case: "EFFORT-001-SYNTHETIC", subject: "buyer", hours: "1.5", kind: "measured", activity: "supervision" });
    assert.equal(first.status, 201);
    const firstId = (await first.json()).id;
    const estimate = await post(base, officer, { case: "EFFORT-001-SYNTHETIC", subject: "buyer", hours: "0.5", kind: "stubbed-estimate", activity: "stubbed register lookup" });
    assert.equal(estimate.status, 201);
    const correction = await post(base, officer, { case: "EFFORT-001-SYNTHETIC", subject: "buyer", hours: "2", kind: "measured",
      activity: "supervision", supersedes: firstId, complete: "1" });
    assert.equal(correction.status, 201);

    const supplier = await accessCookie(base, "supplier-amber-pine");
    assert.equal((await post(base, supplier, { case: "EFFORT-001-SYNTHETIC", subject: "org-amber-pine",
      hours: "0", kind: "measured", activity: "response preparation" })).status, 403);
    const admin = await accessCookie(base, "admin-amber-pine");
    const granted = await fetch(`${base}/access/grants`, { method: "POST", headers: admin,
      body: new URLSearchParams({ subject: "supplier-amber-pine", organisation: "org-amber-pine",
        case: "SYN-LIMIT-001", action: "view-case" }) });
    assert.ok(granted.status < 400, await granted.text());
    assert.equal((await post(base, supplier, { case: "SYN-LIMIT-001", subject: "org-amber-pine",
      hours: "0", kind: "measured", activity: "response preparation" })).status, 201);

    assert.equal((await post(base, supplier, { case: "EFFORT-001-SYNTHETIC", subject: "buyer", hours: "1", kind: "measured", activity: "x" })).status, 403);
    assert.equal((await post(base, supplier, { case: "EFFORT-001-SYNTHETIC", subject: "org-silver-birch", hours: "1", kind: "measured", activity: "x" })).status, 403);
    assert.equal((await post(base, officer, { case: "EFFORT-001-SYNTHETIC", subject: "org-amber-pine", hours: "1", kind: "measured", activity: "x" })).status, 403);
    const agent = await accessCookie(base, "agent-amber-pine-01");
    assert.equal((await post(base, agent, { case: "EFFORT-001-SYNTHETIC", subject: "org-amber-pine", hours: "1", kind: "measured", activity: "x" })).status, 403);
    assert.equal((await post(base, officer, { case: "EFFORT-001-SYNTHETIC", subject: "buyer", hours: "-1", kind: "measured", activity: "x" })).status, 400);
    assert.equal((await post(base, officer, { case: "EFFORT-001-SYNTHETIC", subject: "buyer", hours: "1", kind: "inferred", activity: "x" })).status, 400);
    assert.equal((await post(base, officer, { case: "EFFORT-001-SYNTHETIC", subject: "buyer", hours: "1", kind: "measured", activity: "x", supersedes: firstId })).status, 409);
    assert.equal((await post(base, officer, { case: "MISSING-SYNTHETIC", subject: "buyer", hours: "1", kind: "measured", activity: "x" })).status, 404);

    assert.equal((await fetch(`${base}/measurement/effort?case=EFFORT-001-SYNTHETIC`, { headers: supplier })).status, 403);
    const view = await (await fetch(`${base}/measurement/effort?case=EFFORT-001-SYNTHETIC`, { headers: as("assurance-owner") })).json();
    assert.deepEqual(view.reports.map((r) => [r.subject, r.hours, r.kind, r.active, r.actor]), [
      ["buyer", 1.5, "measured", false, "officer-case-001"],
      ["buyer", 0.5, "stubbed-estimate", true, "officer-case-001"],
      ["buyer", 2, "measured", true, "officer-case-001"],
    ]);
    const supplierView = await (await fetch(`${base}/measurement/effort?case=SYN-LIMIT-001`,
      { headers: as("assurance-owner") })).json();
    assert.deepEqual(supplierView.reports.map((r) => [r.subject, r.hours, r.actor]),
      [["org-amber-pine", 0, "supplier-amber-pine"]]);
    assert.equal(view.reports[2].supersedes, firstId);
    assert.ok(view.reports.every((r) => r.source === "explicit self-declared report in the workspace" && /Z$/.test(r.recordedAt)));
    assert.deepEqual(view.complete.map((c) => [c.subject, c.declaredBy]), [["buyer", "officer-case-001"]]);
  });
});

test("effort declared through the workspace reaches the campaign KPI report from the exported image", async () => {
  const directory = mkdtempSync(join(tmpdir(), "effort-image-"));
  const server = spawn(process.execPath, ["src/officer-workspace/server.ts"], {
    cwd: new URL("../..", import.meta.url), env: { ...process.env, PORT: "0", CASE_DB: join(directory, "run.sqlite") },
    stdio: ["ignore", "pipe", "inherit"],
  });
  try {
    const [chunk] = await once(server.stdout, "data");
    const base = `http://127.0.0.1:${JSON.parse(chunk.toString()).port}`, officer = as("officer-case-001");
    await fetch(`${base}/cases`, { method: "POST", headers: officer, redirect: "manual",
      body: new URLSearchParams({ reference: "EFFORT-002-SYNTHETIC", need: "Synthetic desks", quantity: "2", procedure_type: "below-threshold" }) });
    await post(base, officer, { case: "EFFORT-002-SYNTHETIC", subject: "buyer", hours: "0.75", kind: "stubbed-estimate", activity: "requirements review" });
    await post(base, officer, { case: "EFFORT-002-SYNTHETIC", subject: "buyer", hours: "0.25", kind: "measured", activity: "approval", complete: "1" });
  } finally {
    server.kill();
    await once(server, "exit");
  }
  const manifestPath = join(directory, "campaign-manifest.json");
  writeFileSync(manifestPath, JSON.stringify({ campaign: "EFFORT", synthetic: true, exportedAt: new Date(Date.now() + 1000).toISOString(),
    units: [{ case: "EFFORT-002-SYNTHETIC", mode: "scripted", workflow: "below-threshold", publicationApplicable: false, image: "run.sqlite" }] }));
  const buyer = campaignKpis(loadCampaign(manifestPath)).datasets.scripted.workflows["below-threshold"].buyer;
  assert.deepEqual([buyer.eligible, buyer.observed, buyer.totalHours, buyer.measuredHours, buyer.estimatedHours], [1, 1, 1, 0.25, 0.75]);
});

test("whenever observed capture is enabled, its tracker shows the assumption-based privacy notice in both languages", async () => {
  const { observedEffortTracking } = await import("../../src/officer-workspace/effort.ts");
  const previous = process.env.OBSERVED_EFFORT_ENABLED;
  try {
    process.env.OBSERVED_EFFORT_ENABLED = "true";
    const english = observedEffortTracking("CASE-1", "case-review");
    const notice = english.match(/<section[^>]*data-observed-effort-notice[^>]*>([\s\S]*?)<\/section>/)?.[1];
    assert.ok(notice, "the tracker must carry a privacy notice");
    for (const required of [/public authority responsible for this procurement/, /Article 6\(1\)\(e\)/, /not consent/,
      /your user identifier, case, activity, supplier response version, active seconds and time/,
      /not used to assess individual performance/, /12 months/, /object/, /Andmekaitse Inspektsioon/,
      /assumptions recorded in place of a data protection officer or legal review/, /not an approval/]) {
      assert.match(notice, required);
    }
    const estonian = observedEffortTracking("CASE-1", "case-review", undefined, "et");
    assert.match(estonian, /data-observed-effort-notice/);
    for (const required of [/artikli 6 lõike 1 punkt e/, /12 kuud/, /Andmekaitse Inspektsioon/, /ei ole kinnitus/]) {
      assert.match(estonian, required);
    }
    process.env.OBSERVED_EFFORT_ENABLED = "false";
    assert.equal(observedEffortTracking("CASE-1", "case-review"), "");
  } finally {
    if (previous === undefined) delete process.env.OBSERVED_EFFORT_ENABLED; else process.env.OBSERVED_EFFORT_ENABLED = previous;
  }
});

test("observed active time older than 12 months is deleted at startup, even after capture is switched off, while self-reports are kept", async () => {
  const { DatabaseSync } = await import("node:sqlite");
  const { initEffort } = await import("../../src/officer-workspace/effort.ts");
  const file = join(mkdtempSync(join(tmpdir(), "effort-retention-")), "cases.sqlite");
  const seed = new DatabaseSync(file);
  initEffort(seed);
  const day = 24 * 60 * 60 * 1000;
  const insert = seed.prepare(`INSERT INTO observed_effort
    (id, case_reference, subject, actor, activity, response_reference, active_seconds, recorded_at)
    VALUES (?, 'EFFORT-RET-SYNTHETIC', 'buyer', 'officer-case-001', 'case-review', NULL, 30, ?)`);
  insert.run("expired-observation", new Date(Date.now() - 400 * day).toISOString());
  insert.run("current-observation", new Date(Date.now() - 300 * day).toISOString());
  seed.prepare(`INSERT INTO effort_reports (id, case_reference, subject, hours, kind, activity, source, actor, supersedes, recorded_at)
    VALUES ('old-report', 'EFFORT-RET-SYNTHETIC', 'buyer', 2, 'measured', 'case review', 'self', 'officer-case-001', NULL, ?)`)
    .run(new Date(Date.now() - 400 * day).toISOString());
  seed.close();
  await withServer(async (base) => {
    const view = await (await fetch(`${base}/measurement/effort?case=EFFORT-RET-SYNTHETIC`, {
      headers: as("assurance-owner"),
    })).json();
    assert.equal(view.observed.length, 1);
    assert.equal(view.reports.length, 1);
  }, { CASE_DB: file });
});
