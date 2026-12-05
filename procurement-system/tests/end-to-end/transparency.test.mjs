import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "../..");

async function workspace(run) {
  const server = spawn(process.execPath, ["src/officer-workspace/server.ts"], {
    cwd: root, env: { ...process.env, PORT: "0", CASE_DB: ":memory:" },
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
