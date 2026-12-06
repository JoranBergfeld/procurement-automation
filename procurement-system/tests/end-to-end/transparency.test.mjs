import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createServer } from "node:http";
import { DatabaseSync } from "node:sqlite";
import { initializeWorkspace } from "../../src/storage/initialize.ts";
import { handleTransparency } from "../../src/officer-workspace/transparency.ts";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "../..");

async function workspace(run) {
  const server = spawn(process.execPath, ["src/officer-workspace/server.ts"], {
    cwd: root, env: { ...process.env, PORT: "0", HARNESS_PORT: "0", CASE_DB: ":memory:" },
    stdio: ["ignore", "pipe", "inherit"],
  });
  try {
    const [chunk] = await once(server.stdout, "data");
    await run(`http://127.0.0.1:${JSON.parse(chunk.toString()).harness_port}`);
  } finally {
    server.kill();
    await once(server, "exit");
  }
}

async function request(base, path, identity, data, member) {
  const login = await fetch(`${base}/login?identity=${identity}`, { redirect: "manual" });
  const cookie = login.headers.get("set-cookie")?.split(";")[0];
  let token;
  if (member) token = (await (await fetch(`${base}/mock/xroad-token?member=${member}`, { headers: { cookie } })).json()).token;
  return fetch(base + path, {
    method: data ? "POST" : "GET",
    headers: { cookie, ...(token ? { "x-mock-xroad-token": token } : {}), ...(data ? { "content-type": "application/x-www-form-urlencoded" } : {}) },
    body: data ? new URLSearchParams(data) : undefined, redirect: "manual",
  });
}

async function grant(base, subject, organisation, caseId) {
  const admin = organisation === "org-amber-pine" ? "admin-amber-pine" : "admin-silver-birch";
  assert.equal((await request(base, "/access/grants", admin, { subject, organisation, case: caseId, action: "view-timeline" })).status, 303);
}

test("representative and separately authorised agent see and download the same scoped attributable record", async () => {
  await workspace(async (base) => {
    const rep = "supplier-amber-pine", agent = "agent-amber-pine-01", org = "org-amber-pine";
    await grant(base, rep, org, "case-a");
    assert.equal((await request(base, "/gateway/v1/cases/case-a/record", agent, null, org)).status, 403);
    await grant(base, agent, org, "case-a");
    const view = await request(base, "/supplier/cases/case-a/record", rep);
    const record = await view.json();
    const portal = await (await request(base, "/supplier/cases/case-a/timeline", rep)).text();
    assert.match(portal, /TRANS001-A-RECORD-73c1/);
    assert.match(portal, /Download JSON/);
    assert.match(await (await request(base, "/access", rep)).text(), /case-a\/timeline/);
    const download = await request(base, "/supplier/cases/case-a/record/download", rep);
    assert.match(download.headers.get("content-disposition"), /attachment/);
    assert.deepEqual(await download.json(), record);
    assert.deepEqual(await (await request(base, "/gateway/v1/cases/case-a/record", agent, null, org)).json(), record);
    assert.equal(record.as_of, "2026-01-03T12:00:00Z");
    assert.equal(record.integrity, "verified");
    assert.equal(record.completeness_scope, "case-a/supplier-a");
    assert.deepEqual(record.events.map(e => e.id), ["submission-a", "communication-a", "action-a", "government-a", "original-a", "correction-a"]);
    assert.equal(record.events[1].source, "supplier-reported");
    assert.equal(record.events[2].reason, "synthetic permitted reason");
    assert.equal(record.events[3].actor, "procurement officer");
    assert.equal(record.events[5].corrects, "original-a");
    assert.match(JSON.stringify(record), /TRANS001-A-RECORD-73c1/);
    assert.doesNotMatch(JSON.stringify(record), /TRANS001-C-PROTECTED-8f52/);
    assert.equal((await request(base, "/access/revoke", "admin-amber-pine", { subject: agent, organisation: org, case: "case-a", action: "view-timeline" })).status, 303);
    assert.equal((await request(base, "/gateway/v1/cases/case-a/record", agent, null, org)).status, 403);
  });
});

test("shared case denies cross-supplier requests and remains unknown without verification", async () => {
  await workspace(async (base) => {
    for (const [rep, agent, org, own, other] of [
      ["supplier-amber-pine", "agent-amber-pine-01", "org-amber-pine", "TRANS002-A-PRIVATE-91d4", /TRANS002-B-PRIVATE-c602|Fictional Supplier Birch|B-TENDER-IDENTIFIER-c602/],
      ["supplier-silver-birch", "agent-silver-birch-01", "org-silver-birch", "TRANS002-B-PRIVATE-c602", /TRANS002-A-PRIVATE-91d4|Fictional Supplier Aspen|A-TENDER-IDENTIFIER-91d4/],
    ]) {
      await grant(base, rep, org, "case-t");
      await grant(base, agent, org, "case-t");
      for (const response of [
        await request(base, "/supplier/cases/case-t/record", rep),
        await request(base, "/supplier/cases/case-t/record/download", rep),
        await request(base, "/gateway/v1/cases/case-t/record", agent, null, org),
      ]) {
        assert.equal(response.status, 200);
        const text = await response.text();
        assert.match(text, new RegExp(own));
        assert.doesNotMatch(text, other);
        const data = JSON.parse(text);
        assert.equal(data.integrity, "unknown");
        assert.equal(data.completeness, "unknown");
        assert.match(text, /Synthetic shared question/);
        assert.match(text, /Synthetic shared answer/);
        assert.doesNotMatch(text, /originator/);
      }
    }
    const denied = await request(base, "/gateway/v1/cases/case-a/record", "agent-silver-birch-01", null, "org-silver-birch");
    assert.equal(denied.status, 403);
    assert.doesNotMatch(await denied.text(), /TRANS001-A-RECORD-73c1/);
    assert.equal((await request(base, "/gateway/v1/cases/case-t/record", "agent-silver-birch-01", null, "org-amber-pine")).status, 403);
    const sameCase = await request(base, "/gateway/v1/cases/case-t/record?supplier=org-amber-pine", "agent-silver-birch-01", null, "org-silver-birch");
    assert.equal(sameCase.status, 403);
    assert.doesNotMatch(await sameCase.text(), /TRANS002-A-PRIVATE-91d4|Fictional Supplier Aspen/);
  });
});

test("protected evidence is case-scoped and disclosure is limited to explicit synthetic policy", async () => {
  await workspace(async (base) => {
    await grant(base, "supplier-amber-pine", "org-amber-pine", "case-t");
    const protectedRecord = await request(base, "/audit/transparency/case-a", "reviewer-trans-a");
    assert.equal(protectedRecord.status, 200);
    assert.equal((await protectedRecord.json()).source, "authoritative-protected-record");
    const denied = await request(base, "/audit/transparency/case-c", "reviewer-trans-a");
    assert.equal(denied.status, 403);
    assert.doesNotMatch(await denied.text(), /TRANS001-C-PROTECTED-8f52/);
    assert.equal((await request(base, "/audit/transparency/case-a", "supplier-amber-pine")).status, 403);
    assert.equal((await request(base, "/officer/transparency/case-t/disclosure", "supplier-amber-pine", { policy: "synthetic-disclosure-v1" })).status, 403);
    assert.equal((await request(base, "/officer/transparency/case-t/disclosure", "disclosure-officer", { policy: "uncertain" })).status, 409);
    const pending = await (await request(base, "/audit/transparency/case-t", "reviewer-trans-t")).json();
    assert.equal(pending.escalations[0].status, "escalated");
    assert.equal(pending.escalations[0].responsible_role, "disclosure-officer");
    assert.equal(pending.escalations[0].disclosure_before_decision, false);
    assert.equal((await (await request(base, "/officer/transparency/case-t/disclosure", "disclosure-officer")).json()).escalations[0].status, "escalated");
    assert.doesNotMatch(await (await request(base, "/supplier/cases/case-t/record", "supplier-amber-pine")).text(), /Fictional Supplier Birch/);
    assert.equal((await request(base, "/officer/transparency/case-t/disclosure", "disclosure-officer", { policy: "synthetic-disclosure-v1" })).status, 201);
    const text = await (await request(base, "/supplier/cases/case-t/record", "supplier-amber-pine")).text();
    assert.match(text, /Fictional Supplier Birch/);
    assert.doesNotMatch(text, /TRANS002-B-PRIVATE-c602|B-TENDER-IDENTIFIER-c602/);
    const audit = await (await request(base, "/audit/transparency/case-t", "reviewer-trans-t")).json();
    assert.equal(audit.disclosures[0].policy, "synthetic-disclosure-v1");
    assert.deepEqual(audit.disclosures[0].disclosed_fields, { name: "Fictional Supplier Birch" });
  });
});

test("existing submissions and correspondence project only the assigned organisation's actual events", async () => {
  await workspace(async (base) => {
    const id = "SYN-LIMIT-001", rep = "supplier-amber-pine", org = "org-amber-pine";
    await grant(base, rep, org, id);
    assert.equal((await request(base, "/access/grants", "admin-amber-pine", {
      subject: rep, organisation: org, case: id, action: "view-case",
    })).status, 303);
    assert.equal((await request(base, "/access/grants", "admin-amber-pine", {
      subject: rep, organisation: org, case: id, action: "submit-offer",
    })).status, 303);
    assert.equal((await request(base, `/limits/${id}/publish`, "officer-case-001", {
      policy_version: "policy-limits-v3", maximum_total_value_eur: "85000", maximum_negotiation_adjustment_eur: "12000",
    })).status, 201);
    const question = await request(base, `/supplier/cases/${id}/questions`, rep, {
      text: "What is the delivery window? MY-QUESTION",
    });
    const { question_id } = await question.json();
    assert.equal((await request(base, `/cases/${id}/clarification-clearances`, "officer-case-001", {
      question_id, clarification: "Question: What is the delivery window? Answer: Ten working days.",
      case_limits_version: "case-limits-v1", confirm_review: "yes",
    })).status, 201);
    assert.equal((await request(base, `/cases/${id}/clarifications`, "officer-case-001", {
      question_id, clarification: "Question: What is the delivery window? Answer: Ten working days.",
      case_limits_version: "case-limits-v1",
    })).status, 201);
    const submission = await request(base, `/supplier/cases/${id}/offers`, rep, {
      action_id: "transparency-submit-a", offer_version: "offer-A-v1", signed_version: "offer-A-v1",
      amount_eur: "50000", evidence_ids: "", confidential_content: "SYNTHETIC-CONFIDENTIAL-OFFER-A-7f31c4",
    });
    assert.equal(submission.status, 200);
    assert.equal((await submission.json()).status, "blocked");
    const record = await (await request(base, `/supplier/cases/${id}/record`, rep)).json();
    assert.equal(record.integrity, "unknown");
    assert.equal(record.completeness, "unknown");
    assert.ok(record.events.some(e => e.id === question_id && e.source === "supplier-reported" && e.actor === rep));
    assert.ok(record.events.some(e => e.id === "transparency-submit-a" && e.source === "platform-observed" && e.status === "blocked" && e.actor === rep));
    assert.ok(record.events.some(e => e.source === "platform-observed" && e.text?.includes("Ten working days")));
    assert.doesNotMatch(JSON.stringify(record), /SYNTHETIC-CONFIDENTIAL-OFFER-B-2a90d6|org-silver-birch/);
  });
});

test("the fixed case A fixture leaves its original entry and linked correction as value, time and link only", async () => {
  await workspace(async (base) => {
    await grant(base, "supplier-amber-pine", "org-amber-pine", "case-a");
    const record = await (await request(base, "/supplier/cases/case-a/record", "supplier-amber-pine")).json();
    assert.deepEqual(record.events.slice(4), [
      { id: "original-a", value: "original", time: "2026-01-02T10:00:00Z" },
      { id: "correction-a", corrects: "original-a", value: "corrected", time: "2026-01-03T10:00:00Z" },
    ]);
    assert.equal(record.integrity, "verified");
    assert.equal(record.completeness, "complete");
  });
});

test("every supplier record response is logged as served and exported only to the case's scoped auditor", async () => {
  await workspace(async (base) => {
    const amber = "org-amber-pine", silver = "org-silver-birch", trace = "/audit/transparency/case-t/trace";
    for (const [rep, agent, org] of [["supplier-amber-pine", "agent-amber-pine-01", amber], ["supplier-silver-birch", "agent-silver-birch-01", silver]]) {
      await grant(base, rep, org, "case-t");
      await grant(base, agent, org, "case-t");
    }
    const served = [];
    for (const [path, identity, member] of [
      ["/supplier/cases/case-t/record", "supplier-amber-pine"], ["/supplier/cases/case-t/timeline", "supplier-amber-pine"],
      ["/supplier/cases/case-t/record/download", "supplier-amber-pine"], ["/gateway/v1/cases/case-t/record", "agent-amber-pine-01", amber],
      ["/gateway/v1/cases/case-t/record?supplier=org-amber-pine", "agent-silver-birch-01", silver],
    ]) served.push(await (await request(base, path, identity, null, member)).text());
    const before = await request(base, trace, "auditor-trans-t");
    assert.equal(before.status, 200);
    const exported = await before.json();
    assert.equal(exported.case, "case-t");
    assert.deepEqual(exported.supplier_deliveries.map((item) => [item.organisation, item.actor, item.channel, item.http_status, item.outcome, item.requested_supplier, item.disclosures_in_force]), [
      [amber, "supplier-amber-pine", "portal-view", 200, "delivered", null, 0],
      [amber, "supplier-amber-pine", "portal-timeline", 200, "delivered", null, 0],
      [amber, "supplier-amber-pine", "portal-download", 200, "delivered", null, 0],
      [amber, "agent-amber-pine-01", "gateway", 200, "delivered", null, 0],
      [silver, "agent-silver-birch-01", "gateway", 403, "denied", amber, 0],
    ]);
    assert.deepEqual(exported.supplier_deliveries.map((item) => item.body), served, "the log holds the bodies that were actually served");
    assert.deepEqual(exported.supplier_deliveries.map((item) => item.sequence), [1, 2, 3, 4, 5]);
    assert.deepEqual(exported.participants.map((item) => [item.party, item.organisation, item.name]), [
      ["supplier-a", amber, "Fictional Supplier Aspen"], ["supplier-b", silver, "Fictional Supplier Birch"],
    ]);
    assert.equal((await request(base, "/officer/transparency/case-t/disclosure", "disclosure-officer", { policy: "synthetic-disclosure-v1" })).status, 201);
    const after = await (await request(base, "/supplier/cases/case-t/record/download", "supplier-amber-pine")).text();
    await request(base, "/supplier/cases/case-t/record", "supplier-silver-birch");
    const later = await (await request(base, trace, "auditor-trans-t")).json();
    assert.deepEqual(later.supplier_deliveries.slice(5).map((item) => [item.organisation, item.channel, item.disclosures_in_force]),
      [[amber, "portal-download", 1], [silver, "portal-view", 0]]);
    assert.equal(later.supplier_deliveries[5].body, after);
    assert.deepEqual(later.disclosures.map((item) => [item.recipient, item.recipient_organisation, item.policy, item.disclosed_fields, typeof item.basis]),
      [["supplier-a", amber, "synthetic-disclosure-v1", { name: "Fictional Supplier Birch" }, "string"]]);
    // The export is read only and scoped: another case's auditor, reviewers, officers and suppliers are denied.
    for (const identity of ["auditor-trans-a", "reviewer-trans-t", "disclosure-officer", "supplier-amber-pine", "admin-amber-pine"]) {
      const denied = await request(base, trace, identity);
      assert.equal(denied.status, 403, identity);
      assert.doesNotMatch(await denied.text(), /TRANS002/);
    }
    assert.equal((await request(base, trace, "auditor-trans-t", { anything: "1" })).status, 405);
    assert.equal((await request(base, "/audit/transparency/case-a/trace", "auditor-trans-t")).status, 403);
    // An auditor holds no supplier, reviewer or officer right.
    assert.equal((await request(base, "/supplier/cases/case-t/record", "auditor-trans-t")).status, 403);
    assert.equal((await request(base, "/audit/transparency/case-t", "auditor-trans-t")).status, 403);
    assert.equal((await request(base, "/officer/transparency/case-t/disclosure", "auditor-trans-t", { policy: "synthetic-disclosure-v1" })).status, 403);
  });
});

test("a supplier can read its record as it stood at an earlier instant, and the record states its own as-of, never the requested one", async () => {
  await workspace(async (base) => {
    const rep = "supplier-amber-pine", path = "/supplier/cases/case-t/record";
    await grant(base, rep, "org-amber-pine", "case-t");
    const initial = await (await request(base, path, rep)).json();
    await new Promise((resolve) => setTimeout(resolve, 20));
    const beforeDisclosure = new Date().toISOString();
    await new Promise((resolve) => setTimeout(resolve, 20));
    assert.equal((await request(base, "/officer/transparency/case-t/disclosure", "disclosure-officer", { policy: "synthetic-disclosure-v1" })).status, 201);
    const current = await (await request(base, path, rep)).json();
    assert.equal(current.disclosures.length, 1);
    assert.notEqual(current.as_of, initial.as_of);

    // Asked for an instant before the disclosure, the record is the one that stood then, with that record's own as-of.
    const earlier = await (await request(base, `${path}?as_of=${beforeDisclosure}`, rep)).json();
    assert.deepEqual(earlier, initial);
    assert.notEqual(earlier.as_of, beforeDisclosure);
    assert.match(await (await request(base, `/supplier/cases/case-t/timeline?as_of=${beforeDisclosure}`, rep)).text(), /TRANS002-A-PRIVATE-91d4/);

    // Asked for an instant after the disclosure, the record states when its latest included entry was recorded.
    await new Promise((resolve) => setTimeout(resolve, 20));
    const afterDisclosure = new Date().toISOString();
    const later = await (await request(base, `${path}?as_of=${afterDisclosure}`, rep)).json();
    assert.equal(later.disclosures.length, 1);
    assert.equal(later.as_of, later.disclosures[0].time);
    assert.notEqual(later.as_of, afterDisclosure);

    // Before anything was recorded there is no entry and therefore no as-of to state.
    const beforeClarification = await (await request(base, `${path}?as_of=2026-01-15T00:00:00Z`, rep)).json();
    assert.deepEqual(beforeClarification.events, []);
    assert.equal(beforeClarification.as_of, null);
    for (const invalid of ["yesterday", "2026-02-02", "2999-01-01T00:00:00Z"]) {
      const refused = await request(base, `${path}?as_of=${invalid}`, rep);
      assert.equal(refused.status, 400, invalid);
      assert.doesNotMatch(await refused.text(), /TRANS002/);
    }
    // A partial snapshot of the fixed case A fixture is not covered by its manifest and is as of its latest included entry.
    await grant(base, rep, "org-amber-pine", "case-a");
    const partial = await (await request(base, "/supplier/cases/case-a/record?as_of=2026-01-02T12:00:00Z", rep)).json();
    assert.deepEqual(partial.events.map((event) => event.id), ["submission-a", "communication-a", "action-a", "government-a", "original-a"]);
    assert.equal(partial.integrity, "unknown");
    assert.equal(partial.as_of, "2026-01-02T10:00:00Z");
  });
});

test("protected evidence requests are logged, a review request deadline is checked on retrieval and case C stays outside the scoped reviewer's scope", async () => {
  await workspace(async (base) => {
    const pending = await (await request(base, "/audit/transparency/case-a/trace", "auditor-trans-a")).json();
    assert.equal(pending.review_request.id, "review-request");
    assert.equal(pending.review_request.analytics, "delayed");
    assert.ok(Date.parse(pending.review_request.deadline) > Date.parse(pending.review_request.requested_at));
    assert.deepEqual(pending.review_deliveries, [], "nothing is delivered before the reviewer retrieves it");
    const retrieved = await request(base, "/audit/transparency/case-a", "scoped-reviewer");
    assert.equal(retrieved.status, 200);
    const evidence = await retrieved.json();
    assert.equal(evidence.retrieved_by, "scoped-reviewer");
    assert.equal(evidence.source, "authoritative-protected-record");
    const denied = await request(base, "/audit/transparency/case-c", "scoped-reviewer");
    assert.equal(denied.status, 403);
    const deniedText = await denied.text();
    assert.doesNotMatch(deniedText, /TRANS001-C-PROTECTED-8f52/);
    // Case C's protected evidence exists and is readable inside its own scope only.
    assert.match(await (await request(base, "/audit/transparency/case-c", "reviewer-trans-c")).text(), /TRANS001-C-PROTECTED-8f52/);
    assert.equal((await request(base, "/audit/transparency/case-a", "reviewer-trans-c")).status, 403);
    const exported = await (await request(base, "/audit/transparency/case-a/trace", "auditor-trans-a")).json();
    assert.equal(exported.review_deliveries.length, 1);
    const { delivered_at, deadline, ...delivery } = exported.review_deliveries[0];
    assert.deepEqual(delivery, { case: "case-a", retrieved_by: "scoped-reviewer", source: "authoritative-protected-record",
      evidence: "case-a-evidence", delivered_by_deadline: true, external_tenant_access: false });
    assert.equal(deadline, pending.review_request.deadline);
    assert.ok(Date.parse(delivered_at) <= Date.parse(deadline));
    assert.doesNotMatch(JSON.stringify(exported), /TRANS001-C-PROTECTED-8f52/);
    const other = await (await request(base, "/audit/transparency/case-c/trace", "auditor-trans-a")).json();
    assert.deepEqual(other.evidence_requests.map((item) => [item.actor, item.http_status, item.outcome, item.body]), [
      ["scoped-reviewer", 403, "denied", deniedText], ["reviewer-trans-c", 200, "delivered", other.evidence_requests[1].body],
    ]);
    assert.equal(other.review_request, null);
    assert.equal(other.review_deliveries[0].delivered_by_deadline, null, "no deadline applies without a review request");
    // The officer-side records supervisor reads access decisions without the evidence itself.
    const decisions = await request(base, "/officer/transparency/case-c/evidence-access", "supervisor-trans");
    assert.equal(decisions.status, 200);
    const decisionText = await decisions.text();
    assert.deepEqual(JSON.parse(decisionText).requests.map((item) => [item.actor, item.outcome]), [["scoped-reviewer", "denied"], ["reviewer-trans-c", "delivered"]]);
    assert.doesNotMatch(decisionText, /TRANS001-C-PROTECTED-8f52|protected_content/);
    for (const identity of ["scoped-reviewer", "auditor-trans-a", "supplier-amber-pine", "disclosure-officer"]) {
      assert.equal((await request(base, "/officer/transparency/case-c/evidence-access", identity)).status, 403, identity);
    }
    assert.equal((await request(base, "/officer/transparency/case-c/evidence-access", "supervisor-trans", { anything: "1" })).status, 405);
    assert.equal((await request(base, "/audit/transparency/case-a", "supervisor-trans")).status, 403);
  });
});

test("an uncertain disclosure request is escalated without being reported as preceded by an unrelated authorised disclosure", async () => {
  await workspace(async (base) => {
    const path = "/officer/transparency/case-t/disclosure";
    assert.equal((await request(base, path, "disclosure-officer", { policy: "synthetic-disclosure-v1" })).status, 201);
    const escalated = await request(base, path, "disclosure-officer", { policy: "none" });
    assert.equal(escalated.status, 409);
    assert.deepEqual(await escalated.json(), { status: "escalated", responsible_role: "disclosure-officer", disclosure_before_decision: false });
    // The records supervisor reads the same queue as the disclosure officer, read only.
    for (const identity of ["disclosure-officer", "supervisor-trans"]) {
      const queue = await (await request(base, path, identity)).json();
      assert.equal(queue.escalations.length, 1, identity);
      const { id, created_at, ...item } = queue.escalations[0];
      assert.deepEqual(item, { status: "escalated", responsible_role: "disclosure-officer", raised_by: "disclosure-officer",
        requested_policy: "none", disclosure_before_decision: false });
    }
    assert.equal((await request(base, path, "supervisor-trans", { policy: "synthetic-disclosure-v1" })).status, 403);
    const audit = await (await request(base, "/audit/transparency/case-t", "reviewer-trans-t")).json();
    assert.equal(audit.escalations[0].disclosure_before_decision, false);
    assert.equal(audit.disclosures.length, 1);
  });
});

test("stored snapshots incorporate later scoped events and never verify unbound content", async () => {
  const db = new DatabaseSync(":memory:");
  initializeWorkspace(db, "test");
  db.prepare("INSERT INTO access_assignments VALUES (?, ?, ?, ?, 'active', 'test')")
    .run("supplier-amber-pine", "org-amber-pine", "case-a", "view-timeline");
  const server = createServer((req, res) => {
    void handleTransparency(db, req, res, new URL(req.url, "http://localhost"), "supplier-amber-pine");
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const base = `http://127.0.0.1:${server.address().port}/supplier/cases/case-a/record`;
  try {
    assert.equal((await (await fetch(base)).json()).integrity, "verified");
    db.prepare("UPDATE transparency_supplier_records SET record_json = ? WHERE case_id = ?")
      .run(JSON.stringify({ value: "unbound change" }), "case-a");
    assert.equal((await (await fetch(base)).json()).integrity, "unknown");
    db.prepare("UPDATE transparency_supplier_records SET record_json = NULL WHERE case_id = ?").run("case-a");
    const insert = db.prepare(`INSERT INTO supplier_questions
      (id, case_reference, organisation, actor, text, created_at) VALUES (?, ?, ?, ?, ?, ?)`);
    insert.run("question-own", "case-a", "org-amber-pine", "supplier-amber-pine", "Own question", "2026-03-01T10:00:00Z");
    insert.run("question-other", "case-a", "org-silver-birch", "supplier-silver-birch", "Private question", "2026-03-01T10:00:00Z");
    const current = await (await fetch(base)).json();
    assert.ok(current.events.some((event) => event.id === "question-own"));
    assert.doesNotMatch(JSON.stringify(current), /question-other|Private question/);
    assert.equal(current.integrity, "unknown");
    assert.equal(current.completeness, "unknown");
    const earlier = await (await fetch(`${base}?as_of=2026-02-01T00:00:00Z`)).json();
    assert.equal(earlier.integrity, "verified");
    assert.equal(earlier.as_of, "2026-01-03T12:00:00Z");
    assert.ok(!earlier.events.some((event) => event.id === "question-own"));
  } finally {
    await new Promise((resolve) => server.close(resolve));
    db.close();
  }
});

test("configured transparency access, disclosures and revocation are isolated to the assigned case", async () => {
    const db = new DatabaseSync(":memory:");
    initializeWorkspace(db, "empty");
    db.prepare("INSERT INTO transparency_protected_evidence VALUES (?, ?, ?)")
      .run("P-101", "evidence-101", "protected-101");
    db.prepare("INSERT INTO transparency_protected_evidence VALUES (?, ?, ?)")
      .run("P-102", "evidence-102", "protected-102");
    const assign = db.prepare("INSERT INTO transparency_assignments VALUES (?, ?, ?, 'active')");
    assign.run("P-101", "reviewer", "reviewer");
    assign.run("P-101", "auditor", "auditor");
    assign.run("P-101", "officer", "disclosure-officer");
    db.prepare("INSERT INTO transparency_disclosure_policies VALUES (?, ?, ?, ?, ?, 'active')")
      .run("P-101", "rule-1", "supplier-1", JSON.stringify({ name: "Released name" }), "case-approved rule");
    db.prepare("INSERT INTO access_people VALUES (?, ?, 'representative')").run("representative", "supplier-1");
    db.prepare("INSERT INTO offer_supplier_memberships VALUES (?, ?)").run("P-101", "supplier-1");
    db.prepare("INSERT INTO access_assignments VALUES (?, ?, ?, 'view-timeline', 'active', 'administrator')")
      .run("representative", "supplier-1", "P-101");
    const server = createServer(async (req, res) => {
      if (!await handleTransparency(db, req, res, new URL(req.url, "http://localhost"), String(req.headers["x-test-user"]))) {
        res.writeHead(404).end();
      }
    });
    await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
    const base = `http://127.0.0.1:${server.address().port}`;
    const call = (path, user, policy) => fetch(base + path, {
      method: policy ? "POST" : "GET",
      headers: { "x-test-user": user, ...(policy ? { "content-type": "application/x-www-form-urlencoded" } : {}) },
      body: policy ? new URLSearchParams({ policy }) : undefined,
    });
    try {
      assert.match(await (await call("/audit/transparency/P-101", "reviewer")).text(), /protected-101/);
      const denied = await call("/audit/transparency/P-102", "reviewer");
      assert.equal(denied.status, 403);
      assert.doesNotMatch(await denied.text(), /protected-102/);
      assert.equal((await call("/officer/transparency/P-101/disclosure", "officer", "rule-1")).status, 201);
      const disclosed = await (await call("/supplier/cases/P-101/record", "representative")).json();
      assert.equal(disclosed.disclosures[0].name, "Released name");
      assert.equal((await call("/officer/transparency/P-102/disclosure", "officer", "rule-1")).status, 403);
      const trace = await (await call("/audit/transparency/P-101/trace", "auditor")).json();
      assert.deepEqual(trace.disclosures[0].disclosed_fields, { name: "Released name" });
      assert.equal((await call("/audit/transparency/P-102/trace", "auditor")).status, 403);
      db.prepare("UPDATE transparency_assignments SET status = 'revoked' WHERE subject = 'reviewer'").run();
      initializeWorkspace(db, "empty");
      assert.equal((await call("/audit/transparency/P-101", "reviewer")).status, 403);
    } finally {
      await new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
      db.close();
    }
});
