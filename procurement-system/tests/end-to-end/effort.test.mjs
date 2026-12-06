import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { campaignKpis, loadCampaign } from "../../src/reporting/campaign.ts";

async function withServer(run) {
  const server = spawn(process.execPath, ["src/officer-workspace/server.ts"], {
    cwd: new URL("../..", import.meta.url), env: { ...process.env, PORT: "0", CASE_DB: ":memory:" },
    stdio: ["ignore", "pipe", "inherit"],
  });
  try {
    const [chunk] = await once(server.stdout, "data");
    await run(`http://127.0.0.1:${JSON.parse(chunk.toString()).port}`);
  } finally {
    server.kill();
    await once(server, "exit");
  }
}

const as = (identity) => ({ cookie: `mock_session=${identity}`, "content-type": "application/x-www-form-urlencoded" });
async function accessCookie(base, identity) {
  const login = await fetch(`${base}/login?identity=${identity}`, { redirect: "manual" });
  return { cookie: login.headers.get("set-cookie").split(";")[0], "content-type": "application/x-www-form-urlencoded" };
}
const post = (base, headers, fields) => fetch(`${base}/measurement/effort`, { method: "POST", headers, body: new URLSearchParams(fields) });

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
    assert.equal((await post(base, supplier, { case: "EFFORT-001-SYNTHETIC", subject: "org-amber-pine", hours: "0", kind: "measured", activity: "response preparation" })).status, 201);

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
      ["org-amber-pine", 0, "measured", true, "supplier-amber-pine"],
    ]);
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
