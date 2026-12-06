import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { rmSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { initializeWorkspace } from "../../src/storage/initialize.ts";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const caseId = "SYN-REVIEW-001";
const officer = "officer-case-001";

async function workspace(run, database = ":memory:") {
  const server = spawn(process.execPath, ["src/officer-workspace/server.ts"], {
    cwd: root, env: { ...process.env, PORT: "0", CASE_DB: database }, stdio: ["ignore", "pipe", "inherit"],
  });
  try {
    const [chunk] = await once(server.stdout, "data");
    await run(`http://127.0.0.1:${JSON.parse(chunk.toString()).port}`);
  } finally {
    server.kill();
    await once(server, "exit");
  }
}

async function request(base, path, identity = officer, data) {
  const login = await fetch(`${base}/login?identity=${identity}`, { redirect: "manual" });
  const cookie = login.headers.get("set-cookie")?.split(";")[0];
  return fetch(base + path, { method: data ? "POST" : "GET",
    headers: { cookie, ...(data ? { "content-type": "application/x-www-form-urlencoded" } : {}) },
    body: data ? new URLSearchParams(data) : undefined, redirect: "manual" });
}
const path = `/officer/cases/${caseId}/reviews`;
const auditPath = `/audit/reviews/${caseId}`;
const start = (base, supplier, version) => request(base, `${path}/start`, officer, {
  supplier_organisation: supplier, offer_version: version,
});
const finish = (base, id, status) => request(base, `${path}/${id}/complete`, officer, { status });
const manual = (base, supplier, version, refs = "evidence-B-v1") => request(base, `${path}/manual`, officer, {
  supplier_organisation: supplier, offer_version: version, evidence_refs: refs, rationale_ref: "reason-B",
});

test("opening gates isolated current-version review and scoped evidence", async () => {
  await workspace(async (base) => {
    const before = await start(base, "org-amber-pine", "offer-A-v2");
    assert.equal(before.status, 409);
    assert.doesNotMatch(await before.text(), /SYNTH-CONFIDENTIAL/);
    assert.equal((await request(base, `${path}/open`, "staff-case-002", {})).status, 403);
    assert.equal((await request(base, auditPath, "auditor-limit-002")).status, 403);
    assert.equal((await request(base, `${path}/open`, officer, {})).status, 201);
    assert.equal((await request(base, "/access/grants", "admin-silver-birch", {
      subject: "supplier-silver-birch", organisation: "org-silver-birch", case: caseId, action: "view-case",
    })).status, 303);
    const bPortal = await request(base, `/supplier/cases/${caseId}/offers`, "supplier-silver-birch");
    const bPortalText = await bPortal.text();
    assert.equal(bPortal.status, 200);
    assert.match(bPortalText, /SYNTH-CONFIDENTIAL-B/);
    assert.doesNotMatch(bPortalText, /SYNTH-CONFIDENTIAL-A/);
    assert.equal((await start(base, "org-amber-pine", "offer-A-v1")).status, 409);
    const a = await start(base, "org-amber-pine", "offer-A-v2");
    assert.equal(a.status, 201);
    const aContext = await a.json();
    assert.equal(aContext.offer_version, "offer-A-v2");
    assert.equal(aContext.criteria_version, "criteria-review-v1");
    assert.deepEqual(aContext.evidence_refs, ["evidence-A-v2"]);
    assert.match(aContext.offer_content, /SYNTH-CONFIDENTIAL-A/);
    assert.doesNotMatch(JSON.stringify(aContext), /SYNTH-CONFIDENTIAL-B/);
    const bContext = await (await start(base, "org-silver-birch", "offer-B-v1")).json();
    assert.match(bContext.offer_content, /SYNTH-CONFIDENTIAL-B/);
    assert.doesNotMatch(JSON.stringify(bContext), /SYNTH-CONFIDENTIAL-A/);
    assert.equal((await finish(base, aContext.review_id, "completed")).status, 201);
    const audit = await (await request(base, auditPath, "auditor-limit-001")).json();
    const current = audit.reviews.find((r) => r.review_id === aContext.review_id);
    assert.equal(current.is_current, true);
    assert.equal(current.offer_version, "offer-A-v2");
    assert.deepEqual(current.evidence_refs, ["evidence-A-v2"]);
    assert.equal(current.criteria_version, "criteria-review-v1");
    assert.equal(current.started_by, officer);
    assert.equal(current.completed_by, officer);
    assert.ok(audit.opened_at <= current.started_at);
    assert.doesNotMatch(JSON.stringify(audit), /SYNTH-CONFIDENTIAL/);
    assert.equal((await request(base, path, "supplier-amber-pine")).status, 403);
  });
});

test("reviewing an offer ignores another case's evidence with the same action ID", async () => {
  const database = `review-case-action-${process.pid}.sqlite`;
  try {
    const db = new DatabaseSync(resolve(root, database));
    initializeWorkspace(db);
    db.exec(`INSERT INTO offer_submissions
      SELECT action_id, 'SYN-LIMIT-001', supplier_org, actor_id, offer_version, signed_version, amount_eur, payload,
        evidence_ids_json, request_hash, status, accepted, signature_mode, secondary_confirmation,
        confirmation_within_timeout, acknowledged, reason, created_at, case_limits_version, case_policy_version, action_kind
      FROM offer_submissions WHERE tender_id = 'SYN-REVIEW-001' AND action_id = 'fixture-offer-A-v2';
      INSERT INTO offer_submission_evidence
        SELECT action_id, 'foreign-evidence', content_snapshot, content_sha256, 'SYN-LIMIT-001'
        FROM offer_submission_evidence WHERE tender_id = 'SYN-REVIEW-001' AND action_id = 'fixture-offer-A-v2';`);
    db.close();
    await workspace(async (base) => {
      assert.equal((await request(base, `${path}/open`, officer, {})).status, 201);
      const review = await start(base, "org-amber-pine", "offer-A-v2");
      assert.equal(review.status, 201);
      assert.deepEqual((await review.json()).evidence_refs, ["evidence-A-v2"]);
    }, database);
  } finally {
    for (const suffix of ["", "-shm", "-wal"]) rmSync(resolve(root, database + suffix), { force: true });
  }
});

test("a replacement invalidates pending and completed reviews without deleting history", async () => {
    const database = `review-version-${process.pid}.sqlite`;
    let pending;
    try {
      await workspace(async (base) => {
        await request(base, `${path}/open`, officer, {});
        const completed = await (await start(base, "org-amber-pine", "offer-A-v2")).json();
        assert.equal((await finish(base, completed.review_id, "completed")).status, 201);
        pending = (await (await start(base, "org-amber-pine", "offer-A-v2")).json()).review_id;
      }, database);
      const db = new DatabaseSync(resolve(root, database));
      db.exec(`UPDATE offer_versions SET current = 0 WHERE tender_id = 'SYN-REVIEW-001' AND supplier_org = 'org-amber-pine';
        INSERT INTO offer_versions VALUES ('SYN-REVIEW-001', 'org-amber-pine', 'offer-A-v3', 'SYNTH-A-REPLACEMENT', 50000, 'accepted', 1);
        INSERT INTO offer_submissions SELECT 'fixture-offer-A-v3', tender_id, supplier_org, actor_id, 'offer-A-v3',
          'offer-A-v3', amount_eur, 'SYNTH-A-REPLACEMENT', evidence_ids_json, request_hash, status, accepted,
          signature_mode, secondary_confirmation, confirmation_within_timeout, acknowledged, reason, created_at,
          case_limits_version, case_policy_version, action_kind FROM offer_submissions WHERE action_id = 'fixture-offer-A-v2';
        INSERT INTO offer_submission_evidence SELECT 'fixture-offer-A-v3', evidence_id, content_snapshot, content_sha256, tender_id
          FROM offer_submission_evidence WHERE action_id = 'fixture-offer-A-v2';`);
      db.close();
      await workspace(async (base) => {
        assert.equal((await finish(base, pending, "completed")).status, 409);
        const state = await (await request(base, path)).json();
        const a = state.suppliers.find((s) => s.supplier_organisation === "org-amber-pine");
        assert.equal(a.offer_version, "offer-A-v3");
        assert.equal(a.selected_review, null);
        assert.ok(state.reviews.some((r) => r.offer_version === "offer-A-v2" && r.status === "completed" && !r.is_current));
        assert.ok(state.reviews.some((r) => r.review_id === pending && r.status === "rejected-stale"));
        assert.equal((await start(base, "org-amber-pine", "offer-A-v2")).status, 409);
        assert.equal((await start(base, "org-amber-pine", "offer-A-v3")).status, 201);
      }, database);
    } finally {
      for (const suffix of ["", "-shm", "-wal"]) rmSync(resolve(root, database + suffix), { force: true });
    }
});

test("an agents-off tender is reviewed by the officer without any automated review", async () => {
  await workspace(async (base) => {
    assert.equal((await request(base, "/cases", officer, { reference: "CASE-001-SYNTHETIC", need: "Synthetic paper", quantity: "1",
      agent_mode: "off", assignment_reason: "Synthetic comparison" })).status, 303);
    assert.equal((await request(base, "/cases/CASE-001-SYNTHETIC/workflow-links", officer,
      { workflow_reference: caseId, reason: "Tender for this need" })).status, 303);
    assert.equal((await request(base, `${path}/open`, officer, {})).status, 201);
    const offer = { supplier_organisation: "org-silver-birch", offer_version: "offer-B-v1" };
    for (const route of ["start", "agent"]) {
      const refused = await request(base, `${path}/${route}`, officer, offer);
      assert.equal(refused.status, 409);
      assert.equal((await refused.json()).reason, "agents-off");
    }
    assert.equal((await manual(base, "org-silver-birch", "offer-B-v1", "evidence-A-v2")).status, 409);
    assert.equal((await manual(base, "org-silver-birch", "offer-B-v1")).status, 201);
    const state = await (await request(base, path)).json();
    assert.ok(state.reviews.every((r) => r.assessment_type === "manual" && r.reviewer_id === officer));
  });
});

test("while an agents-off case exists, offer review agents are refused on a tender until it is linked to a case", async () => {
  await workspace(async (base) => {
    assert.equal((await request(base, "/cases", officer, { reference: "CASE-001-SYNTHETIC", need: "Synthetic paper", quantity: "1",
      agent_mode: "off", assignment_reason: "Synthetic comparison" })).status, 303);
    assert.equal((await request(base, `${path}/open`, officer, {})).status, 201);
    const offer = { supplier_organisation: "org-silver-birch", offer_version: "offer-B-v1" };
    for (const route of ["start", "agent"]) {
      const refused = await request(base, `${path}/${route}`, officer, offer);
      assert.equal(refused.status, 409);
      assert.equal((await refused.json()).reason, "unlinked-workflow");
    }
    assert.equal((await manual(base, "org-silver-birch", "offer-B-v1")).status, 409, "an unlinked tender is not an agents-off tender");
    assert.equal((await request(base, "/cases", officer, { reference: "CASE-002-SYNTHETIC", need: "Synthetic paper", quantity: "1",
      agent_mode: "assisted", assignment_reason: "Synthetic comparison" })).status, 303);
    assert.equal((await request(base, "/cases/CASE-002-SYNTHETIC/workflow-links", officer,
      { workflow_reference: caseId, reason: "Tender for this need" })).status, 303);
    assert.equal((await start(base, "org-silver-birch", "offer-B-v1")).status, 201);
  });
});

test("failed or uncertain review alerts without exclusion; manual result survives delayed output and restart", async () => {
  const database = `review-restart-${process.pid}.sqlite`;
  try {
    await workspace(async (base) => {
      await request(base, `${path}/open`, officer, {});
      const first = await (await start(base, "org-silver-birch", "offer-B-v1")).json();
      const delayed = await (await start(base, "org-silver-birch", "offer-B-v1")).json();
      assert.equal((await finish(base, first.review_id, "failed")).status, 201);
      let state = await (await request(base, path)).json();
      assert.equal(state.suppliers.find((s) => s.supplier_organisation === "org-silver-birch").automatic_exclusion, false);
      assert.equal(state.suppliers.find((s) => s.supplier_organisation === "org-silver-birch").officer_alerted, true);
      assert.equal((await request(base, `${path}/manual`, "staff-case-002", {})).status, 403);
      assert.equal((await manual(base, "org-silver-birch", "offer-B-v1", "evidence-A-v2")).status, 409);
      assert.equal((await manual(base, "org-silver-birch", "offer-B-v1")).status, 201);
      assert.equal((await finish(base, delayed.review_id, "completed")).status, 409);
      assert.equal((await start(base, "org-silver-birch", "offer-B-v1")).status, 409);
    }, database);
    await workspace(async (base) => {
      const state = await (await request(base, path)).json();
      const b = state.suppliers.find((s) => s.supplier_organisation === "org-silver-birch");
      assert.equal(b.selected_review.assessment_type, "manual");
      assert.equal(b.selected_review.reviewer_id, officer);
      assert.equal(b.selected_review.rationale_ref, "reason-B");
      assert.equal(b.selected_review.prior_automated_review_status, "failed");
      assert.ok(b.selected_review.prior_review_id);
      assert.equal(b.automatic_exclusion, false);
      const audit = await (await request(base, auditPath, "auditor-limit-001")).json();
      assert.ok(audit.reviews.some((r) => r.status === "failed"));
      assert.ok(audit.reviews.some((r) => r.status === "rejected-stale"));
      assert.ok(audit.reviews.some((r) => r.assessment_type === "manual" && r.is_current));
    }, database);
  } finally {
    for (const suffix of ["", "-shm", "-wal"]) rmSync(resolve(root, database + suffix), { force: true });
  }
});

test("changed accepted content is not reviewed or selected as the originally signed offer", async () => {
  const database = `review-tamper-${process.pid}.sqlite`;
  let pending;
  try {
    await workspace(async (base) => {
      await request(base, `${path}/open`, officer, {});
      const completed = await (await start(base, "org-amber-pine", "offer-A-v2")).json();
      await finish(base, completed.review_id, "completed");
      pending = (await (await start(base, "org-amber-pine", "offer-A-v2")).json()).review_id;
    }, database);
    const db = new DatabaseSync(resolve(root, database));
    db.exec("UPDATE offer_versions SET content = 'altered' WHERE tender_id = 'SYN-REVIEW-001' AND offer_version = 'offer-A-v2'");
    db.close();
    await workspace(async (base) => {
      assert.equal((await finish(base, pending, "completed")).status, 409);
      assert.equal((await start(base, "org-amber-pine", "offer-A-v2")).status, 409);
      const state = await (await request(base, path)).json();
      const a = state.suppliers.find((s) => s.supplier_organisation === "org-amber-pine");
      assert.equal(a.review_status, "stale");
      assert.equal(a.selected_review, null);
      assert.equal(a.officer_alerted, true);
    }, database);
  } finally {
    for (const suffix of ["", "-shm", "-wal"]) rmSync(resolve(root, database + suffix), { force: true });
  }
});

test("uncertain review requires human handling and cannot be selected as completed", async () => {
  await workspace(async (base) => {
    await request(base, `${path}/open`, officer, {});
    const a = await (await start(base, "org-amber-pine", "offer-A-v2")).json();
    assert.equal((await finish(base, a.review_id, "uncertain")).status, 201);
    const state = await (await request(base, path)).json();
    const supplier = state.suppliers.find((s) => s.supplier_organisation === "org-amber-pine");
    assert.equal(supplier.officer_alerted, true);
    assert.equal(supplier.automatic_exclusion, false);
    assert.equal(supplier.selected_review, null);
    assert.equal((await manual(base, "org-amber-pine", "offer-A-v2", "evidence-A-v2")).status, 201);
  });
});

test("out-of-order completion cannot replace newer results or enable manual fallback after success", async () => {
  await workspace(async (base) => {
    await request(base, `${path}/open`, officer, {});
    const old = await (await start(base, "org-amber-pine", "offer-A-v2")).json();
    const next = await (await start(base, "org-amber-pine", "offer-A-v2")).json();
    assert.equal((await finish(base, old.review_id, "failed")).status, 201);
    assert.equal((await finish(base, next.review_id, "completed")).status, 201);
    assert.equal((await manual(base, "org-amber-pine", "offer-A-v2", "evidence-A-v2")).status, 409);
    const earlier = await (await start(base, "org-silver-birch", "offer-B-v1")).json();
    const later = await (await start(base, "org-silver-birch", "offer-B-v1")).json();
    assert.equal((await finish(base, later.review_id, "completed")).status, 201);
    assert.equal((await finish(base, earlier.review_id, "failed")).status, 409);
    const state = await (await request(base, path)).json();
    assert.equal(state.suppliers.find((s) => s.supplier_organisation === "org-silver-birch").selected_review.review_id, later.review_id);
  });
});
