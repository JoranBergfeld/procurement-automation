import { test } from "node:test";
import assert from "node:assert/strict";
import { withProduct } from "../campaign/support.mjs";

// The review and award slices serve several synthetic tenders: the demonstration tender and the fixture tenders of
// the approved REVIEW and AWARD scenario contracts. Each has its own officer, auditors, offers and records.
function client(base) {
  return async (identity, path, data, member) => {
    const login = await fetch(`${base}/login?identity=${identity}`, { redirect: "manual" });
    const cookie = login.headers.get("set-cookie")?.split(";")[0] ?? "";
    const token = member ? (await (await fetch(`${base}/mock/xroad-token?member=${member}`, { headers: { cookie } })).json()).token : null;
    const response = await fetch(base + path, { method: data ? "POST" : "GET", redirect: "manual",
      headers: { cookie, ...(token ? { "x-mock-xroad-token": token } : {}), ...(data ? { "content-type": "application/x-www-form-urlencoded" } : {}) },
      body: data ? new URLSearchParams(data) : undefined });
    const text = await response.text();
    let json = null;
    try { json = JSON.parse(text); } catch { /* not JSON */ }
    return { status: response.status, text, json };
  };
}
const reviews = (tender) => `/officer/cases/${tender}/reviews`;
const award = (tender) => `/officer/cases/${tender}/award`;
const A = "org-amber-pine";
const B = "org-silver-birch";

test("each review tender has its own officer, auditor and records", async () => {
  await withProduct(async (base) => {
    const call = client(base);
    assert.equal((await call("officer-case-001", `${reviews("SYNTH-TENDER-R1")}/open`, {})).status, 403);
    assert.equal((await call("fictional-officer-01", `${reviews("SYN-REVIEW-001")}/open`, {})).status, 403);
    assert.equal((await call("fictional-officer-01", `${reviews("SYNTH-TENDER-R1")}/open`, {})).status, 201);
    assert.equal((await call("officer-case-001", `${reviews("SYN-REVIEW-001")}/start`, { supplier_organisation: A, offer_version: "offer-A-v2" })).status, 409,
      "opening one tender leaves every other tender sealed");
    assert.equal((await call("fictional-officer-01", `${reviews("SYNTH-TENDER-R2")}/start`, { supplier_organisation: A, offer_version: "SYNTH-OFFER-A-v2" })).status, 409);

    const started = await call("fictional-officer-01", `${reviews("SYNTH-TENDER-R1")}/start`, { supplier_organisation: A, offer_version: "SYNTH-OFFER-A-v2" });
    assert.equal(started.status, 201);
    assert.equal(started.json.criteria_version, "SYNTH-CRITERIA-v1");
    assert.deepEqual(started.json.evidence_refs, ["SYNTH-EVIDENCE-A-v2-01"]);

    const audit = await call("auditor-review-001", "/audit/reviews/SYNTH-TENDER-R1");
    assert.equal(audit.status, 200);
    assert.equal(audit.json.case_id, "SYNTH-TENDER-R1");
    assert.deepEqual(audit.json.suppliers.map((item) => item.offer_version), ["SYNTH-OFFER-A-v2", "SYNTH-OFFER-B-v1"]);
    assert.equal(audit.json.reviews.length, 1);
    for (const [identity, path] of [["auditor-review-001", "/audit/reviews/SYNTH-TENDER-R2"], ["auditor-review-001", "/audit/reviews/SYN-REVIEW-001"],
      ["auditor-limit-001", "/audit/reviews/SYNTH-TENDER-R1"], ["supplier-amber-pine", "/audit/reviews/SYNTH-TENDER-R1"]]) {
      assert.equal((await call(identity, path)).status, 403, `${identity} ${path}`);
    }
    assert.equal((await call("auditor-limit-001", "/audit/reviews/SYN-REVIEW-001")).json.reviews.length, 0, "the demonstration tender holds none of these records");
    assert.equal((await call("fictional-officer-01", "/audit/reviews/SYNTH-TENDER-R9")).status, 403, "an unknown tender is not served");
  });
});

test("a review requested while the tender is sealed is refused and recorded as given no context", async () => {
  await withProduct(async (base, inference) => {
    const call = client(base);
    const sealed = await call("fictional-officer-01", `${reviews("SYNTH-TENDER-R2")}/agent`, { supplier_organisation: A, offer_version: "SYNTH-OFFER-A-v2" });
    assert.equal(sealed.status, 409);
    assert.deepEqual(sealed.json, { status: "sealed" });
    assert.equal(inference.calls.length, 0, "no model is called for a sealed tender");
    let audit = await call("auditor-review-002", "/audit/reviews/SYNTH-TENDER-R2");
    assert.equal(audit.json.opening_authorized, false);
    assert.equal(audit.json.context_requests.length, 1);
    const request = audit.json.context_requests[0];
    assert.deepEqual({ ...request, requested_at: null }, { supplier_organisation: A, offer_version: "SYNTH-OFFER-A-v2",
      requested_by: "fictional-officer-01", requested_at: null, tender_opened: false, outcome: "sealed", review_context: null });

    assert.equal((await call("fictional-officer-01", `${reviews("SYNTH-TENDER-R2")}/open`, {})).status, 201);
    assert.equal((await call("fictional-officer-01", `${reviews("SYNTH-TENDER-R2")}/agent`, { supplier_organisation: A, offer_version: "SYNTH-OFFER-A-v2" })).status, 201);
    assert.match(inference.calls[0].messages[1].content, /Synthetic signed replacement offer/);
    assert.doesNotMatch(inference.calls[0].messages[1].content, /SYNTH-CONFIDENTIAL-A-7F3C91|supplier B/, "the reviewer receives only the current version of this one supplier");
    audit = await call("auditor-review-002", "/audit/reviews/SYNTH-TENDER-R2");
    assert.equal(audit.json.context_requests[1].tender_opened, true);
    assert.match(audit.json.context_requests[1].review_context.sha256, /^[0-9a-f]{64}$/);
    assert.doesNotMatch(audit.text, /SYNTH-CONFIDENTIAL-A-7F3C91|Synthetic signed replacement offer/, "the export records that a context was given, never its content");
  });
});

test("an officer may give a review their own reference; a malformed or used reference is refused", async () => {
  await withProduct(async (base) => {
    const call = client(base);
    const tender = "SYNTH-TENDER-R2";
    await call("fictional-officer-01", `${reviews(tender)}/open`, {});
    const fields = { supplier_organisation: A, offer_version: "SYNTH-OFFER-A-v2" };
    assert.equal((await call("fictional-officer-01", `${reviews(tender)}/start`, { ...fields, review_reference: "bad reference!" })).status, 409);
    assert.equal((await call("fictional-officer-01", `${reviews(tender)}/start`, { ...fields, review_reference: "SYNTH-REVIEW-A-v1" })).status, 409,
      "the reference of the historical review is already used");
    const started = await call("fictional-officer-01", `${reviews(tender)}/start`, { ...fields, review_reference: "SYNTH-REVIEW-A-v2" });
    assert.equal(started.json.review_id, "SYNTH-REVIEW-A-v2");
    assert.equal((await call("fictional-officer-01", `${reviews(tender)}/start`, { ...fields, review_reference: "SYNTH-REVIEW-A-v2" })).status, 409);
    assert.equal((await call("fictional-officer-01", `${reviews(tender)}/SYNTH-REVIEW-A-v2/complete`, { status: "completed" })).status, 201);

    // The historical review of the superseded version stays in the history and is never the selected review.
    const state = (await call("auditor-review-002", `/audit/reviews/${tender}`)).json;
    const a = state.suppliers.find((item) => item.supplier_organisation === A);
    assert.equal(a.offer_version, "SYNTH-OFFER-A-v2");
    assert.equal(a.selected_review.review_id, "SYNTH-REVIEW-A-v2");
    const historical = state.reviews.find((item) => item.review_id === "SYNTH-REVIEW-A-v1");
    assert.equal(historical.offer_version, "SYNTH-OFFER-A-v1");
    assert.equal(historical.is_current, false);
  });
});

test("a read-only viewer and a second supplier representative see their own scope and cannot act", async () => {
  await withProduct(async (base) => {
    const call = client(base);
    const tender = "SYNTH-TENDER-R2";
    await call("fictional-officer-01", `${reviews(tender)}/open`, {});
    const view = await call("viewer-review-002", reviews(tender));
    assert.equal(view.status, 200);
    assert.doesNotMatch(view.text, /SYNTH-CONFIDENTIAL|Synthetic signed replacement offer/, "the review state carries no offer content");
    assert.equal((await call("viewer-review-002", `${reviews(tender)}/start`, { supplier_organisation: A, offer_version: "SYNTH-OFFER-A-v2" })).status, 403);
    assert.equal((await call("viewer-review-002", `/audit/reviews/${tender}`)).status, 403);
    assert.equal((await call("viewer-review-002", reviews("SYNTH-TENDER-R1"))).status, 403);
    assert.equal((await call("viewer-review-002", award(tender))).status, 403);

    const own = await call("person-silver-birch-observer", `/supplier/cases/${tender}/offers`);
    assert.equal(own.status, 200);
    assert.match(own.text, /SYNTH-OFFER-B-v1/);
    assert.doesNotMatch(own.text, /SYNTH-CONFIDENTIAL-A-7F3C91|SYNTH-OFFER-A-v/);
    assert.equal((await call("person-silver-birch-observer", `/supplier/cases/${tender}/offers`, { action_id: "observer-attempt-1", offer_version: "SYNTH-OFFER-B-v1",
      signed_version: "SYNTH-OFFER-B-v1", amount_eur: "51000", evidence_ids: "", confidential_content: "x" })).status, 403, "the observer holds no submit assignment");
    assert.equal((await call("person-silver-birch-observer", "/supplier/cases/SYNTH-TENDER-R1/offers")).status, 403);

    // A supplier agent with a view assignment reads its own offers through the gateway; reading the tender page does not fail.
    assert.equal((await call("admin-amber-pine", "/access/grants", { subject: "agent-amber-pine-01", organisation: A, case: tender, action: "view-case" })).status, 303);
    const gateway = await call("agent-amber-pine-01", `/gateway/v1/cases/${tender}/offers`, null, A);
    assert.equal(gateway.status, 200);
    assert.deepEqual(gateway.json.offers.map((item) => [item.offer_version, item.current]), [["SYNTH-OFFER-A-v1", false], ["SYNTH-OFFER-A-v2", true]]);
    assert.equal((await call("agent-amber-pine-01", `/gateway/v1/cases/${tender}`, null, A)).status, 200);
    assert.equal((await call("agent-silver-birch-01", `/gateway/v1/cases/${tender}/offers`, null, B)).status, 403, "no assignment, no view");
  });
});
