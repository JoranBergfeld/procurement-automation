import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { rmSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { handleAward, initAward } from "../../src/officer-workspace/award.ts";
import { initializeWorkspace } from "../../src/storage/initialize.ts";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const review = "/officer/cases/SYN-REVIEW-001/reviews";
const award = "/officer/cases/SYN-REVIEW-001/award";
async function workspace(run, database = ":memory:") {
  const server = spawn(process.execPath, ["src/officer-workspace/server.ts"], {
    cwd: root, env: { ...process.env, PORT: "0", CASE_DB: database }, stdio: ["ignore", "pipe", "inherit"],
  });
  try {
    const [chunk] = await once(server.stdout, "data");
    const base = `http://127.0.0.1:${JSON.parse(chunk.toString()).port}`;
    const request = async (path, data, identity = "officer-case-001") => {
      const login = await fetch(`${base}/login?identity=${identity}`, { redirect: "manual" });
      return fetch(base + path, { method: data ? "POST" : "GET",
        headers: { cookie: login.headers.get("set-cookie")?.split(";")[0] ?? "",
          ...(data ? { "content-type": "application/x-www-form-urlencoded" } : {}) },
        body: data ? new URLSearchParams(data) : undefined });
    };
    await run(request);
  } finally { server.kill(); await once(server, "exit"); }
}
async function complete(request, supplier, version) {
  const start = await (await request(`${review}/start`, { supplier_organisation: supplier, offer_version: version })).json();
  assert.equal((await request(`${review}/${start.review_id}/complete`, { status: "completed" })).status, 201);
  return start.review_id;
}
async function assess(request, supplier, version, reviewId, eligibility, score, refs, rationale = "Evidence reviewed") {
  return request(`${award}/assessment`, { supplier_organisation: supplier, offer_version: version,
    review_id: reviewId, eligibility, score, evidence_refs: refs, rationale });
}

test("legacy unscoped awards remain unscoped and ambiguous default-scoped records block migration", () => {
  const db = new DatabaseSync(":memory:");
  try {
    initAward(db);
    db.exec("ALTER TABLE award_decisions DROP COLUMN tender_id");
    db.prepare(`INSERT INTO award_decisions
      (award_id, comparison_id, supplier_org, reason, officer, created_at) VALUES (?, ?, ?, ?, ?, ?)`)
      .run("legacy-award", "legacy-comparison", "supplier", "reason", "officer", "2026-01-01T00:00:00Z");
    initAward(db);
    assert.equal(db.prepare("SELECT tender_id FROM award_decisions WHERE award_id = ?").get("legacy-award").tender_id, null);
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM award_decisions WHERE tender_id = ?").get("CASE-OTHER").n, 0);
  } finally { db.close(); }

  const ambiguous = new DatabaseSync(":memory:");
  try {
    initAward(ambiguous);
    ambiguous.exec("ALTER TABLE award_decisions DROP COLUMN tender_id; ALTER TABLE award_decisions ADD COLUMN tender_id TEXT NOT NULL DEFAULT 'legacy'");
    ambiguous.prepare(`INSERT INTO award_decisions
      (award_id, comparison_id, supplier_org, reason, officer, created_at) VALUES (?, ?, ?, ?, ?, ?)`)
      .run("uncertain-award", "comparison", "supplier", "reason", "officer", "2026-01-01T00:00:00Z");
    assert.throws(() => initAward(ambiguous), /unverified legacy default/);
    assert.equal(ambiguous.prepare("SELECT tender_id FROM award_decisions").get().tender_id, "legacy");
  } finally { ambiguous.close(); }
});

test("a persisted workspace whose signatures kept the legacy tender column still starts and seeds", () => {
  const db = new DatabaseSync(":memory:");
  try {
    db.exec(`CREATE TABLE award_signatures (award_id TEXT PRIMARY KEY, officer TEXT NOT NULL, signed_at TEXT NOT NULL,
      tender_id TEXT NOT NULL DEFAULT 'SYN-REVIEW-001')`);
    initializeWorkspace(db, "synthetic");
    assert.ok(db.prepare("SELECT COUNT(*) AS n FROM award_signatures").get().n > 0);
  } finally { db.close(); }
});

test("comparison, inspection, correction and exact-version simulated signatures retain history", async () => {
  await workspace(async (request) => {
    assert.equal((await request(award, undefined, "supplier-amber-pine")).status, 403);
    await request(`${review}/open`, {});
    assert.equal((await request(`${award}/portal`, undefined, "supplier-amber-pine")).status, 403);
    const portal = await (await request(`${award}/portal`)).text();
    assert.match(portal, /Simulated.*legally invalid/i);
    assert.match(portal, /SYNTH-CONFIDENTIAL-A-CURRENT/);
    const a = await complete(request, "org-amber-pine", "offer-A-v2");
    const b = await complete(request, "org-silver-birch", "offer-B-v1");
    assert.equal((await assess(request, "org-amber-pine", "offer-A-v2", a, "eligible", "4", "evidence-A-v2")).status, 201);
    assert.equal((await request(`${award}/comparison`, {})).status, 409);
    assert.equal((await assess(request, "org-silver-birch", "offer-B-v1", b, "eligible", "4", "evidence-B-v1")).status, 201);
    assert.equal((await assess(request, "org-silver-birch", "offer-B-v1", b, "eligible", "3", "evidence-B-v1", "Correction based on evidence")).status, 201);
    const comparison = await (await request(`${award}/comparison`, {})).json();
    assert.deepEqual(comparison.offers.map((o) => [o.offer_version, o.score]), [["offer-A-v2", 4], ["offer-B-v1", 3]]);
    assert.equal(comparison.recommendation, "org-amber-pine");
    assert.equal((await request(`${award}/decision`, { comparison_id: comparison.comparison_id, supplier_organisation: "org-amber-pine", reason: "Higher score" })).status, 409);
    assert.equal((await request(`${award}/inspect`, { comparison_id: comparison.comparison_id })).status, 201);
    const decision = await (await request(`${award}/decision`, { comparison_id: comparison.comparison_id, supplier_organisation: "org-amber-pine", reason: "Higher score" })).json();
    assert.equal((await request(`${award}/sign`, { award_id: "wrong" })).status, 409);
    const signature = await (await request(`${award}/sign`, { award_id: decision.award_id })).json();
    assert.equal(signature.signature_kind, "simulated");
    assert.equal(signature.legal_effect, "none");
    assert.equal(signature.cryptographic_signature, false);
    const state = await (await request(award)).json();
    assert.equal(state.assessments.filter((r) => r.supplier_organisation === "org-silver-birch").length, 2);
    assert.equal(state.awards[0].award_id, decision.award_id);
    assert.equal(state.awards[0].signature.award_id, decision.award_id);
    const auditPath = "/audit/awards/SYN-REVIEW-001";
    const audit = await request(auditPath, undefined, "auditor-award-001");
    assert.equal(audit.status, 200);
    assert.equal((await audit.json()).awards[0].signature.award_id, decision.award_id);
    for (const identity of ["auditor-limit-001", "supplier-amber-pine", "supplier-silver-birch"]) {
      const denied = await request(auditPath, undefined, identity);
      assert.equal(denied.status, 403);
      assert.doesNotMatch(await denied.text(), /SYNTH-CONFIDENTIAL/);
    }
    for (const [admin, supplier, org, own, other] of [
      ["admin-amber-pine", "supplier-amber-pine", "org-amber-pine", "SYNTH-CONFIDENTIAL-A", "SYNTH-CONFIDENTIAL-B"],
      ["admin-silver-birch", "supplier-silver-birch", "org-silver-birch", "SYNTH-CONFIDENTIAL-B", "SYNTH-CONFIDENTIAL-A"],
    ]) {
      await request("/access/grants", { subject: supplier, organisation: org, case: "SYN-REVIEW-001", action: "view-case" }, admin);
      const text = await (await request("/supplier/cases/SYN-REVIEW-001/offers", undefined, supplier)).text();
      assert.match(text, new RegExp(own));
      assert.doesNotMatch(text, new RegExp(other));
    }
    const correction = await (await request(`${award}/decision`, { comparison_id: comparison.comparison_id, supplier_organisation: "org-silver-birch", reason: "Officer rationale", correction_reason: "Formal correction", prior_award_id: decision.award_id })).json();
    assert.notEqual(correction.award_id, decision.award_id);
    assert.equal((await request(`${award}/sign`, { award_id: decision.award_id })).status, 409);
    assert.equal((await request(`${award}/sign`, { award_id: correction.award_id })).status, 201);
    assert.equal((await (await request(award)).json()).awards.length, 2);
    // The synthetic persona workflow keeps its stand-in prompt point at the simulated signature.
    const signedOnly = await (await request(`${award}/portal`)).text();
    assert.match(signedOnly, /data-effort-prompt/);
    assert.match(signedOnly, /Close case on award/);
    for (const identity of ["auditor-award-001", "supplier-amber-pine"]) {
      assert.equal((await request(`${award}/close`, { award_id: correction.award_id, reason: "Closed" }, identity)).status, 403);
    }
    assert.equal((await request(`${award}/close`, { award_id: decision.award_id, reason: "Closed" })).status, 409);
    assert.equal((await request(`${award}/close`, { award_id: correction.award_id, reason: " " })).status, 409);
    const closure = await (await request(`${award}/close`, { award_id: correction.award_id, reason: "Contract concluded outside workspace" })).json();
    assert.equal(closure.outcome, "awarded");
    assert.equal(closure.award_id, correction.award_id);
    assert.equal(closure.legal_effect, "none");
    assert.equal(closure.closure_kind, "administrative-workspace-closure");
    assert.equal((await request(`${award}/close`, { award_id: correction.award_id, reason: "Again" })).status, 409);
    assert.equal((await request(`${award}/inspect`, { comparison_id: comparison.comparison_id })).status, 409);
    assert.equal((await (await request(award)).json()).closure.closed_by, "officer-case-001");
    assert.equal((await (await request(auditPath, undefined, "auditor-award-001")).json()).closure.award_id, correction.award_id);
    const closedCase = await (await request(`${award}/portal`)).text();
    assert.match(closedCase, /data-effort-prompt/);
    assert.match(closedCase, /case-close/);
  });
});

test("a case can be closed without a simulated signature and only on a usable latest decision", async () => {
  await workspace(async (request) => {
    await request(`${review}/open`, {});
    assert.equal((await request(`${award}/close`, { award_id: "none", reason: "Closed" })).status, 409);
    const a = await complete(request, "org-amber-pine", "offer-A-v2");
    const b = await complete(request, "org-silver-birch", "offer-B-v1");
    await assess(request, "org-amber-pine", "offer-A-v2", a, "eligible", "4", "evidence-A-v2");
    await assess(request, "org-silver-birch", "offer-B-v1", b, "eligible", "3", "evidence-B-v1");
    const comparison = await (await request(`${award}/comparison`, {})).json();
    await request(`${award}/inspect`, { comparison_id: comparison.comparison_id });
    const decision = await (await request(`${award}/decision`, { comparison_id: comparison.comparison_id, supplier_organisation: "org-amber-pine", reason: "Higher score" })).json();
    await assess(request, "org-silver-birch", "offer-B-v1", b, "eligible", "3", "evidence-B-v1", "Late correction");
    assert.equal((await request(`${award}/close`, { award_id: decision.award_id, reason: "Closed" })).status, 409);
    const fresh = await (await request(`${award}/comparison`, {})).json();
    await request(`${award}/inspect`, { comparison_id: fresh.comparison_id });
    const redecided = await (await request(`${award}/decision`, { comparison_id: fresh.comparison_id, supplier_organisation: "org-amber-pine", reason: "Higher score" })).json();
    const closure = await request(`${award}/close`, { award_id: redecided.award_id, reason: "Contract concluded outside workspace" });
    assert.equal(closure.status, 201);
    assert.equal((await request(`${award}/sign`, { award_id: redecided.award_id })).status, 409);
    const state = await (await request(award)).json();
    assert.equal(state.awards.at(-1).signature, null);
    assert.equal(state.closure.award_id, redecided.award_id);
    assert.match(await (await request(`${award}/portal`)).text(), /data-effort-prompt/);
  });
});

test("a signed-in person is prompted for effort only after the case close, never after a simulated signature", async () => {
  const database = `award-close-${process.pid}.sqlite`;
  let awardId;
  const portalFor = async (realUser) => {
    const db = new DatabaseSync(resolve(root, database));
    try {
      const res = { status: 0, body: "", headersSent: false, writeHead(status) { this.status = status; return this; },
        setHeader() {}, end(body) { this.body = String(body ?? ""); } };
      const url = new URL(`http://localhost${award}/portal`);
      assert.equal(await handleAward(db, { method: "GET", url: url.pathname, headers: {} }, res, url, "officer-case-001", {}, undefined, undefined, realUser), true);
      assert.equal(res.status, 200);
      return res.body;
    } finally { db.close(); }
  };
  try {
    await workspace(async (request) => {
      await request(`${review}/open`, {});
      const a = await complete(request, "org-amber-pine", "offer-A-v2");
      const b = await complete(request, "org-silver-birch", "offer-B-v1");
      await assess(request, "org-amber-pine", "offer-A-v2", a, "eligible", "4", "evidence-A-v2");
      await assess(request, "org-silver-birch", "offer-B-v1", b, "eligible", "3", "evidence-B-v1");
      const comparison = await (await request(`${award}/comparison`, {})).json();
      await request(`${award}/inspect`, { comparison_id: comparison.comparison_id });
      awardId = (await (await request(`${award}/decision`, { comparison_id: comparison.comparison_id, supplier_organisation: "org-amber-pine", reason: "Higher score" })).json()).award_id;
      assert.equal((await request(`${award}/sign`, { award_id: awardId })).status, 201);
    }, database);
    assert.doesNotMatch(await portalFor(true), /data-effort-prompt/);
    assert.match(await portalFor(false), /data-effort-prompt/);
    await workspace(async (request) => {
      assert.equal((await request(`${award}/close`, { award_id: awardId, reason: "Contract concluded outside workspace" })).status, 201);
    }, database);
    const closed = await portalFor(true);
    assert.match(closed, /data-effort-prompt/);
    assert.match(closed, /case-close/);
  } finally {
    for (const suffix of ["", "-shm", "-wal"]) rmSync(resolve(root, database + suffix), { force: true });
  }
});

test("uncertain, missing and human-excluded offers block or escalate without agent exclusion", async () => {
  await workspace(async (request) => {
    await request(`${review}/open`, {});
    const a = await complete(request, "org-amber-pine", "offer-A-v2");
    const b = await complete(request, "org-silver-birch", "offer-B-v1");
    await assess(request, "org-amber-pine", "offer-A-v2", a, "ineligible", "", "evidence-A-v2");
    await assess(request, "org-silver-birch", "offer-B-v1", b, "unresolved", "", "evidence-B-v1");
    assert.equal((await request(`${award}/comparison`, {})).status, 409);
    assert.equal((await request(`${award}/decision`, {}, "agent-amber-pine-01")).status, 403);
    await assess(request, "org-silver-birch", "offer-B-v1", b, "ineligible", "", "evidence-B-v1");
    const response = await request(`${award}/comparison`, {});
    assert.equal(response.status, 409);
    const blocked = await response.json();
    assert.equal(blocked.status, "no-eligible-offers");
    assert.ok(blocked.escalation_id);
    assert.equal((await (await request(award)).json()).awards.length, 0);
  });
});

test("new selected review invalidates inspected comparison and unsigned award", async () => {
  await workspace(async (request) => {
    await request(`${review}/open`, {});
    const a = await complete(request, "org-amber-pine", "offer-A-v2");
    const b = await complete(request, "org-silver-birch", "offer-B-v1");
    await assess(request, "org-amber-pine", "offer-A-v2", a, "eligible", "4", "evidence-A-v2");
    await assess(request, "org-silver-birch", "offer-B-v1", b, "eligible", "3", "evidence-B-v1");
    const comparison = await (await request(`${award}/comparison`, {})).json();
    await request(`${award}/inspect`, { comparison_id: comparison.comparison_id });
    const decision = await (await request(`${award}/decision`, { comparison_id: comparison.comparison_id, supplier_organisation: "org-amber-pine", reason: "Higher score" })).json();
    const newReview = await complete(request, "org-amber-pine", "offer-A-v2");
    assert.equal((await request(`${award}/sign`, { award_id: decision.award_id })).status, 409);
    assert.equal((await request(`${award}/comparison`, {})).status, 409);
    await assess(request, "org-amber-pine", "offer-A-v2", newReview, "eligible", "2", "evidence-A-v2", "Reassessment");
    const replacement = await (await request(`${award}/comparison`, {})).json();
    assert.notEqual(replacement.comparison_id, comparison.comparison_id);
    assert.equal(replacement.recommendation, "org-silver-birch");
    assert.equal((await request(`${award}/decision`, { comparison_id: comparison.comparison_id, supplier_organisation: "org-amber-pine", reason: "Stale" })).status, 409);
  });
});

test("another case's evidence cannot change an award comparison when action IDs coincide", async () => {
  const database = `award-case-action-${process.pid}.sqlite`;
  try {
    let comparisonId;
    await workspace(async (request) => {
      await request(`${review}/open`, {});
      const a = await complete(request, "org-amber-pine", "offer-A-v2");
      const b = await complete(request, "org-silver-birch", "offer-B-v1");
      await assess(request, "org-amber-pine", "offer-A-v2", a, "eligible", "4", "evidence-A-v2");
      await assess(request, "org-silver-birch", "offer-B-v1", b, "eligible", "3", "evidence-B-v1");
      comparisonId = (await (await request(`${award}/comparison`, {})).json()).comparison_id;
    }, database);
    const db = new DatabaseSync(resolve(root, database));
    db.exec(`INSERT INTO offer_submissions
      SELECT action_id, 'SYN-LIMIT-001', supplier_org, actor_id, offer_version, signed_version, amount_eur, payload,
        evidence_ids_json, request_hash, status, accepted, signature_mode, secondary_confirmation,
        confirmation_within_timeout, acknowledged, reason, created_at, case_limits_version, case_policy_version, action_kind
      FROM offer_submissions WHERE tender_id = 'SYN-REVIEW-001' AND action_id = 'fixture-offer-A-v2';
      INSERT INTO offer_submission_evidence
        SELECT action_id, 'foreign-evidence', content_snapshot, content_sha256, 'SYN-LIMIT-001'
        FROM offer_submission_evidence WHERE tender_id = 'SYN-REVIEW-001' AND action_id = 'fixture-offer-A-v2';`);
    db.close();
    await workspace(async (request) => {
      const state = await (await request(award)).json();
      assert.equal(state.comparisons.find((entry) => entry.comparison_id === comparisonId).current, true);
      assert.equal((await request(`${award}/inspect`, { comparison_id: comparisonId })).status, 201);
    }, database);
  } finally {
    for (const suffix of ["", "-shm", "-wal"]) rmSync(resolve(root, database + suffix), { force: true });
  }
});

test("an uncertain advisory flag can be corrected to unresolved but cannot exclude a supplier", async () => {
    await workspace(async (request) => {
      await request(`${review}/open`, {});
      const a = await complete(request, "org-amber-pine", "offer-A-v2");
      const start = await (await request(`${review}/start`, { supplier_organisation: "org-silver-birch", offer_version: "offer-B-v1" })).json();
      await request(`${review}/${start.review_id}/complete`, { status: "uncertain" });
      await assess(request, "org-amber-pine", "offer-A-v2", a, "eligible", "4", "evidence-A-v2");
      assert.equal((await assess(request, "org-silver-birch", "offer-B-v1", start.review_id, "ineligible", "", "evidence-B-v1")).status, 409);
      assert.equal((await assess(request, "org-silver-birch", "offer-B-v1", start.review_id, "unresolved", "", "evidence-B-v1", "Flag not established")).status, 201);
      const result = await (await request(`${award}/comparison`, {})).json();
      assert.equal(result.reason, "material uncertainty unresolved");
      assert.ok(result.escalation_id);
      const state = await (await request(award)).json();
      assert.equal(state.assessments.at(-1).eligibility, "unresolved");
      assert.equal((await (await request(review)).json()).reviews.find((r) => r.review_id === start.review_id).status, "uncertain");
  });
});

test("delayed advisory completion cannot replace an officer correction or signed award", async () => {
    await workspace(async (request) => {
      await request(`${review}/open`, {});
      const a = await complete(request, "org-amber-pine", "offer-A-v2");
      const b = await complete(request, "org-silver-birch", "offer-B-v1");
      const delayed = await (await request(`${review}/start`, { supplier_organisation: "org-silver-birch", offer_version: "offer-B-v1" })).json();
      await assess(request, "org-amber-pine", "offer-A-v2", a, "eligible", "4", "evidence-A-v2");
      await assess(request, "org-silver-birch", "offer-B-v1", b, "eligible", "4", "evidence-B-v1");
      await assess(request, "org-silver-birch", "offer-B-v1", b, "eligible", "3", "evidence-B-v1", "Corrected after source review");
      const comparison = await (await request(`${award}/comparison`, {})).json();
      await request(`${award}/inspect`, { comparison_id: comparison.comparison_id });
      const decision = await (await request(`${award}/decision`, { comparison_id: comparison.comparison_id, supplier_organisation: "org-amber-pine", reason: "Higher score" })).json();
      await request(`${award}/sign`, { award_id: decision.award_id });
      assert.equal((await request(`${review}/${delayed.review_id}/complete`, { status: "completed" })).status, 409);
      const state = await (await request(award)).json();
      assert.equal(state.comparisons.at(-1).current, true);
      assert.equal(state.assessments.at(-1).score, 3);
      assert.equal(state.awards[0].signature.award_id, decision.award_id);
      assert.equal((await (await request(review)).json()).reviews.find((r) => r.review_id === delayed.review_id).rejected_result_status, "completed");
    });
});

test("signed history survives restart and changed evidence blocks the old comparison", async () => {
  const database = `award-${process.pid}.sqlite`;
  let awardId, comparisonId;
  try {
    await workspace(async (request) => {
      await request(`${review}/open`, {});
      const a = await complete(request, "org-amber-pine", "offer-A-v2");
      const b = await complete(request, "org-silver-birch", "offer-B-v1");
      await assess(request, "org-amber-pine", "offer-A-v2", a, "eligible", "4", "evidence-A-v2");
      await assess(request, "org-silver-birch", "offer-B-v1", b, "eligible", "3", "evidence-B-v1");
      comparisonId = (await (await request(`${award}/comparison`, {})).json()).comparison_id;
      await request(`${award}/inspect`, { comparison_id: comparisonId });
      awardId = (await (await request(`${award}/decision`, { comparison_id: comparisonId, supplier_organisation: "org-amber-pine", reason: "Higher score" })).json()).award_id;
      await request(`${award}/sign`, { award_id: awardId });
    }, database);
    const db = new DatabaseSync(resolve(root, database));
    db.prepare("UPDATE offer_submission_evidence SET content_snapshot = 'tampered' WHERE action_id = 'fixture-offer-A-v2'").run();
    db.close();
    await workspace(async (request) => {
      const state = await (await request(award)).json();
      assert.equal(state.awards[0].signature.award_id, awardId);
      assert.equal(state.comparisons[0].current, false);
      assert.equal((await request(`${award}/inspect`, { comparison_id: comparisonId })).status, 409);
      assert.equal((await request(`${award}/comparison`, {})).status, 409);
    }, database);
  } finally {
    for (const suffix of ["", "-shm", "-wal"]) rmSync(resolve(root, database + suffix), { force: true });
  }
});

test("reviewer return keeps award blocked until the underlying assessment changes", async () => {
  await workspace(async (request) => {
    await request(`${review}/open`, {});
    const a = await complete(request, "org-amber-pine", "offer-A-v2");
    const b = await complete(request, "org-silver-birch", "offer-B-v1");
    await assess(request, "org-amber-pine", "offer-A-v2", a, "ineligible", "", "evidence-A-v2");
    await assess(request, "org-silver-birch", "offer-B-v1", b, "ineligible", "", "evidence-B-v1");
    const blocked = await (await request(`${award}/comparison`, {})).json();
    assert.match(await (await request("/escalations", undefined, "reviewer-esc-001")).text(), new RegExp(blocked.escalation_id));
    await request(`/escalations/${blocked.escalation_id}/review`, {}, "reviewer-esc-001");
    await request(`/escalations/${blocked.escalation_id}/decision`, {
      outcome: "return", rationale: "Recheck the evidence", named_recipient: "officer-case-001", specified_action: "reassess",
    }, "reviewer-esc-001");
    assert.equal((await request(`${award}/comparison`, {})).status, 409);
    await assess(request, "org-amber-pine", "offer-A-v2", a, "eligible", "4", "evidence-A-v2", "Rechecked source");
    const comparison = await request(`${award}/comparison`, {});
    assert.equal(comparison.status, 201);
  });
});
