import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { createServer } from "node:http";
import { DatabaseSync } from "node:sqlite";
import { initializeWorkspace } from "../../src/storage/initialize.ts";
import { handleReviewApplications } from "../../src/officer-workspace/review-applications.ts";

test("a failed coverage invalidation cannot leave an application committed", async () => {
  const db = new DatabaseSync(":memory:");
  initializeWorkspace(db);
  const server = createServer((req, res) => {
    handleReviewApplications(db, req, res, new URL(req.url, "http://localhost"), "officer-case-001", () => true)
      .catch(() => { res.writeHead(500); res.end(); });
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const base = `http://127.0.0.1:${server.address().port}`;
  const post = (path, data) => fetch(base + path, { method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" }, body: new URLSearchParams(data) });
  try {
    assert.equal((await post("/review-applications/coverage", { case: "SYN-REVIEW-001", challengeable: "yes", complete: "yes" })).status, 200);
    db.exec(`CREATE TRIGGER simulate_coverage_failure BEFORE INSERT ON review_application_coverage_events
      WHEN NEW.complete = 'no' BEGIN SELECT RAISE(ABORT, 'simulated failure'); END`);
    const response = await post("/review-applications", { case: "SYN-REVIEW-001", review_reference: "UI-1", filed_on: "2026-12-01",
      applicant_role: "supplier", decision: "award", status: "pending", outcome: "pending" });
    assert.equal(response.status, 500);
    const view = await (await fetch(`${base}/review-applications?case=SYN-REVIEW-001`)).json();
    assert.equal(view.applications.length, 0);
    assert.equal(view.coverage[0].complete, "yes");
  } finally {
    await new Promise((resolve) => server.close(resolve));
    db.close();
  }
});

test("officers record review applications and explicit coverage without exposing them to suppliers", async () => {
  const server = spawn(process.execPath, ["src/officer-workspace/server.ts"], {
    cwd: new URL("../..", import.meta.url), env: { ...process.env, PORT: "0", CASE_DB: ":memory:" },
    stdio: ["ignore", "pipe", "inherit"],
  });
  try {
    const [chunk] = await once(server.stdout, "data");
    const base = `http://127.0.0.1:${JSON.parse(chunk.toString()).port}`;
    const request = (path, identity, data) => fetch(base + path, {
      method: data ? "POST" : "GET",
      headers: { cookie: `mock_session=${identity}`, ...(data ? { "content-type": "application/x-www-form-urlencoded" } : {}) },
      body: data ? new URLSearchParams(data) : undefined,
    });
    const officer = "officer-case-001", reference = "SYN-REVIEW-001";
    const page = await request(`/review-applications/page?case=${reference}`, officer);
    assert.equal(page.status, 200);
    assert.match(page.headers.get("content-type"), /text\/html/);
    assert.match(await page.text(), /name="review_reference"/);
    assert.equal((await request(`/review-applications/page?case=${reference}`, "supplier-case-001")).status, 403);
    const entry = { case: reference, review_reference: "SYNTHETIC-VAKO-0001", filed_on: "2026-12-01", applicant_role: "supplier", decision: "award",
      status: "pending", outcome: "pending" };
    const empty = await (await request("/reporting/outcomes", "programme-owner")).json();
    assert.equal(empty.disputeRegister.applications, "unknown");
    assert.equal((await request("/review-applications/coverage", officer,
      { case: reference, challengeable: "no", complete: "no" })).status, 200);
    assert.equal((await request("/review-applications", "supplier-case-001", entry)).status, 403);
    const created = await request("/review-applications", officer, entry);
    assert.equal(created.status, 201);
    const { id } = await created.json();
    const incomplete = await (await request("/reporting/outcomes", "programme-owner")).json();
    assert.deepEqual([incomplete.disputeRegister.observedApplications, incomplete.disputeRegister.applications,
      incomplete.disputeRegister.unknownApplicability], [1, "unknown", 1]);
    assert.deepEqual([incomplete.disputeRegister.observedPending, incomplete.disputeRegister.pending,
      incomplete.disputeRegister.resolved, incomplete.disputeRegister.upheld], [1, "unknown", "unknown", "unknown"]);
    assert.equal((await request("/review-applications?case=" + reference, "supplier-case-001")).status, 403);
    assert.equal((await request(`/review-applications/${id}`, officer, { ...entry, status: "resolved", outcome: "upheld" })).status, 200);
    const list = await (await request("/review-applications?case=" + reference, officer)).json();
    assert.equal(list.applications[0].outcome, "upheld");
    assert.deepEqual(list.audit.map((event) => event.action), ["created", "updated"]);
    assert.deepEqual(list.coverageAudit.map((event) => event.challengeable), ["no", "unknown"]);
    assert.equal((await request("/review-applications/coverage", officer, { case: reference, challengeable: "yes", complete: "yes" })).status, 200);
    const report = await (await request("/reporting/outcomes", "programme-owner")).json();
    assert.equal(report.disputeRegister.applications, 1);
    assert.equal(report.disputeRegister.per100, 100);
    assert.equal(report.disputeRegister.upheldFraction, "1/1");
    assert.equal(report.disputeRegister.coverage, "1/1");
    assert.doesNotMatch(JSON.stringify(report.disputeRegister), /supplier-case|org-amber/);
  } finally {
    server.kill();
    await once(server, "close");
  }
});

test("the officer page records and updates a review using ordinary forms", async () => {
  const server = spawn(process.execPath, ["src/officer-workspace/server.ts"], {
    cwd: new URL("../..", import.meta.url), env: { ...process.env, PORT: "0", CASE_DB: ":memory:" },
    stdio: ["ignore", "pipe", "inherit"],
  });
  try {
    const [chunk] = await once(server.stdout, "data");
    const base = `http://127.0.0.1:${JSON.parse(chunk.toString()).port}`;
    const headers = { cookie: "mock_session=officer-case-001; workspace_locale=en", "content-type": "application/x-www-form-urlencoded" };
    const fields = { case: "SYN-REVIEW-001", review_reference: "UI-1", filed_on: "2026-12-01",
      applicant_role: "supplier", decision: "award", status: "pending", outcome: "pending", return_to_register: "yes" };
    const created = await fetch(`${base}/review-applications`, { method: "POST", headers, body: new URLSearchParams(fields) });
    assert.equal(created.status, 200);
    const html = await created.text();
    assert.match(html, /Update review application/);
    assert.match(html, /value="UI-1"/);
    const id = /action="\/review-applications\/([0-9a-f-]{36})"/.exec(html)?.[1];
    assert.ok(id);
    const updated = await fetch(`${base}/review-applications/${id}`, {
      method: "POST", headers, body: new URLSearchParams({ ...fields, status: "resolved", outcome: "upheld" }),
    });
    assert.match(await updated.text(), /value="upheld" selected/);
    const workspace = await fetch(`${base}/workspace/officer/SYN-REVIEW-001`, { headers });
    assert.match(await workspace.text(), /review-applications\/page\?case=SYN-REVIEW-001/);
  } finally {
    server.kill();
    await once(server, "close");
  }
});

test("evidence links match the review, and changes invalidate the coverage declaration", async () => {
  const server = spawn(process.execPath, ["src/officer-workspace/server.ts"], {
    cwd: new URL("../..", import.meta.url), env: { ...process.env, PORT: "0", CASE_DB: ":memory:" },
    stdio: ["ignore", "pipe", "inherit"],
  });
  try {
    const [chunk] = await once(server.stdout, "data");
    const base = `http://127.0.0.1:${JSON.parse(chunk.toString()).port}`;
    const request = (path, identity, data) => fetch(base + path, {
      method: data ? "POST" : "GET",
      headers: { cookie: `mock_session=${identity}`, ...(data ? { "content-type": "application/x-www-form-urlencoded" } : {}) },
      body: data ? new URLSearchParams(data) : undefined,
    });
    const delivery = await (await request("/evidence-delivery/requests", "review-evidence-officer", {
      case: "SYN-REVIEW-001", applicant: "org-amber-pine", kind: "written-response", received_on: "2026-12-03",
      review_reference: "VAKO-1", contested_decision: "award",
    })).json();
    const additional = await (await request("/evidence-delivery/requests", "review-evidence-officer", {
      case: "SYN-REVIEW-001", applicant: "org-amber-pine", kind: "additional-evidence", received_on: "2026-12-03",
      review_reference: "VAKO-1", contested_decision: "award",
    })).json();
    const data = { case: "SYN-REVIEW-001", review_reference: "VAKO-1", filed_on: "2026-12-01", applicant_role: "supplier",
      decision: "award", status: "pending", outcome: "pending", evidence_request_id: delivery.request_id };
    const officer = "officer-case-001";
    assert.equal((await request("/review-applications", officer, { ...data, review_reference: "VAKO-OTHER" })).status, 400);
    const created = await (await request("/review-applications", officer, data)).json();
    assert.equal((await request("/review-applications", officer, data)).status, 409);
    const links = new URLSearchParams(data);
    links.append("evidence_request_id", additional.request_id);
    assert.equal((await request(`/review-applications/${created.id}`, officer, links)).status, 200);
    const listing = await (await request("/review-applications?case=SYN-REVIEW-001", officer)).json();
    assert.deepEqual(listing.applications[0].evidence_request_ids, [delivery.request_id, additional.request_id]);
    assert.equal((await request("/review-applications/coverage", officer,
      { case: data.case, challengeable: "no", complete: "no" })).status, 409);
    assert.equal((await request("/review-applications/coverage", officer,
      { case: data.case, challengeable: "yes", complete: "yes" })).status, 200);
    assert.equal((await request(`/review-applications/${created.id}`, officer,
      { ...data, status: "resolved", outcome: "not-upheld" })).status, 200);
    const report = await (await request("/reporting/outcomes", "programme-owner")).json();
    assert.deepEqual([report.disputeRegister.applications, report.disputeRegister.observedApplications,
      report.disputeRegister.coverage, report.disputeRegister.per100], ["unknown", 1, "0/1", null]);
    const history = await (await request("/review-applications?case=SYN-REVIEW-001", officer)).json();
    assert.deepEqual(history.audit.map((event) => event.outcome), ["pending", "pending", "not-upheld"]);
    assert.deepEqual(history.coverageAudit.map((event) => event.complete), ["yes", "no"]);
    assert.equal((await request(`/evidence-delivery/requests/${delivery.request_id}`, officer)).status, 403);
  } finally {
    server.kill();
    await once(server, "close");
  }
});
