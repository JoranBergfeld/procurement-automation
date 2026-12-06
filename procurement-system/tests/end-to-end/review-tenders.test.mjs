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

test("the award records of each tender are separate, and one export covers the tenders a scenario describes together", async () => {
  await withProduct(async (base) => {
    const call = client(base);
    const officer = "officer-syn-002";
    const [missing, none] = ["CASE-MISSING-ASSESSMENT", "CASE-NO-ELIGIBLE-OFFERS"];
    const complete = async (tender, supplier, version) => {
      const started = await call(officer, `${reviews(tender)}/start`, { supplier_organisation: supplier, offer_version: version });
      assert.equal((await call(officer, `${reviews(tender)}/${started.json.review_id}/complete`, { status: "completed" })).status, 201);
      return started.json;
    };
    const assess = (tender, supplier, version, review, eligibility, score, extra = {}) => call(officer, `${award(tender)}/assessment`, {
      supplier_organisation: supplier, offer_version: version, review_id: review.review_id, eligibility, score,
      evidence_refs: review.evidence_refs.join(","), rationale: "Synthetic reason", ...extra });
    for (const tender of [missing, none]) assert.equal((await call(officer, `${reviews(tender)}/open`, {})).status, 201);

    // One current offer assessed, the other without any review: the recommendation is blocked and nothing is recorded.
    const a = await complete(missing, "supplier-syn-002-a", "offer-syn-002-a-v1");
    assert.equal((await assess(missing, "supplier-syn-002-a", "offer-syn-002-a-v1", a, "eligible", "4", { correction_reason: "nothing to correct" })).status, 409,
      "a correction reason needs an earlier assessment to correct");
    assert.equal((await assess(missing, "supplier-syn-002-a", "offer-syn-002-a-v1", a, "eligible", "4")).status, 201);
    assert.equal((await call(officer, `${award(missing)}/comparison`, {})).status, 409);

    // Both offers determined ineligible by the officer: escalation, no comparison.
    for (const [supplier, version] of [["supplier-syn-002-a", "offer-syn-002-a-v1"], ["supplier-syn-002-b", "offer-syn-002-b-v1"]]) {
      assert.equal((await assess(none, supplier, version, await complete(none, supplier, version), "ineligible", "")).status, 201);
    }
    const refused = await call(officer, `${award(none)}/comparison`, {});
    assert.equal(refused.status, 409);
    assert.equal(refused.json.status, "no-eligible-offers");

    const exported = await call("auditor-award-syn-002", "/audit/award-cases/AWARD-002");
    assert.equal(exported.status, 200);
    assert.deepEqual(Object.keys(exported.json.cases), ["CASE-MISSING-ASSESSMENT", "CASE-MATERIAL-UNCERTAINTY", "CASE-NO-ELIGIBLE-OFFERS"]);
    const cases = exported.json.cases;
    assert.deepEqual(cases[missing].recommendation_state, { status: "blocked", recommendation: null,
      blocking_reason: "eligible current offer has no completed assessment", affected_offer_version: "offer-syn-002-b-v1" });
    assert.equal(cases[missing].assessments.length, 1);
    assert.equal(cases[missing].comparisons.length, 0);
    assert.deepEqual(cases[missing].offers.map((item) => [item.offer_version, item.eligibility_state, item.excluded_from_eligible_offer_set, item.eligibility_decided_by]),
      [["offer-syn-002-a-v1", "eligible", false, officer], ["offer-syn-002-b-v1", "unresolved", false, null]]);
    assert.deepEqual(cases["CASE-MATERIAL-UNCERTAINTY"].recommendation_state, { status: "sealed", recommendation: null }, "an unopened case stays sealed");
    assert.equal(cases["CASE-MATERIAL-UNCERTAINTY"].assessments.length, 0);
    assert.deepEqual(cases[none].recommendation_state, { status: "no-eligible-offers", recommendation: null });
    assert.equal(cases[none].assessments.length, 2);
    assert.deepEqual(cases[none].escalations.map((item) => [item.status, item.raised_by, item.blocking_scope]), [["Open", officer, ["award-recommendation"]]]);
    assert.equal(cases[missing].escalations.length, 0);
    assert.doesNotMatch(JSON.stringify([cases[missing].offers, cases[none].offers]), /CANARY/, "the offer state carries no offer content");

    for (const [identity, path] of [["auditor-award-syn-001", "/audit/award-cases/AWARD-002"], ["auditor-award-001", "/audit/award-cases/AWARD-002"],
      ["auditor-award-syn-002", "/audit/awards/TENDER-SYN-001"], ["auditor-award-syn-002", "/audit/awards/SYN-REVIEW-001"], [officer, `${award("TENDER-SYN-001")}`]]) {
      assert.equal((await call(identity, path)).status, 403, `${identity} ${path}`);
    }
    assert.equal((await call("auditor-award-syn-002", "/audit/award-cases/AWARD-002", {})).status, 405);

    // A supplier's second representative sees that supplier's own offers across the cases, never the other supplier's.
    const own = await call("person-syn-002-b-observer", "/supplier/tenders/offers");
    assert.equal(own.status, 200);
    assert.equal(own.json.tenders.length, 3);
    assert.match(own.text, /SYN_AWARD002_SUPPLIER_B_CANARY_5F20/);
    assert.doesNotMatch(own.text, /SYN_AWARD002_SUPPLIER_A_CANARY_61E3|supplier-syn-002-a/);
    assert.equal((await call("agent-amber-pine-01", "/supplier/tenders/offers")).status, 403);
    assert.deepEqual((await call("supplier-amber-pine", "/supplier/tenders/offers")).json.tenders, [], "no assignment, no tender");
  });
});

test("an officer may give a comparison and an award their own reference, and the audit export names who decided in which role", async () => {
  await withProduct(async (base) => {
    const call = client(base);
    const officer = "officer-syn-002";
    const tender = "CASE-MISSING-ASSESSMENT";
    await call(officer, `${reviews(tender)}/open`, {});
    const assessed = async (supplier, version, score, extra = {}) => {
      const state = (await call(officer, reviews(tender))).json.suppliers.find((item) => item.supplier_organisation === supplier);
      let review = state.selected_review;
      if (!review) {
        const started = await call(officer, `${reviews(tender)}/start`, { supplier_organisation: supplier, offer_version: version });
        await call(officer, `${reviews(tender)}/${started.json.review_id}/complete`, { status: "completed" });
        review = started.json;
      }
      return call(officer, `${award(tender)}/assessment`, { supplier_organisation: supplier, offer_version: version, review_id: review.review_id,
        eligibility: "eligible", score, evidence_refs: review.evidence_refs.join(","), rationale: `Scores ${score}`, ...extra });
    };
    assert.equal((await assessed("supplier-syn-002-a", "offer-syn-002-a-v1", "4")).status, 201);
    assert.equal((await assessed("supplier-syn-002-b", "offer-syn-002-b-v1", "4")).status, 201);
    assert.equal((await assessed("supplier-syn-002-b", "offer-syn-002-b-v1", "3", { correction_reason: "Evidence supports 3" })).status, 201);

    assert.equal((await call(officer, `${award(tender)}/comparison`, { comparison_reference: "no spaces allowed" })).status, 409);
    const compared = await call(officer, `${award(tender)}/comparison`, { comparison_reference: "comparison-ref-1" });
    assert.equal(compared.status, 201);
    assert.equal(compared.json.comparison_id, "comparison-ref-1");
    await call(officer, `${award(tender)}/inspect`, { comparison_id: "comparison-ref-1" });
    const decided = await call(officer, `${award(tender)}/decision`, { comparison_id: "comparison-ref-1", supplier_organisation: "supplier-syn-002-a",
      reason: "Higher score", award_reference: "award-ref-1" });
    assert.equal(decided.json.award_id, "award-ref-1");
    assert.equal((await call(officer, `${award(tender)}/sign`, { award_id: "award-ref-1" })).status, 201);
    assert.equal((await call(officer, `${award(tender)}/decision`, { comparison_id: "comparison-ref-1", supplier_organisation: "supplier-syn-002-b",
      reason: "Changed", prior_award_id: "award-ref-1", correction_reason: "Formal correction", award_reference: "award-ref-1" })).status, 409,
      "a used award reference is refused");

    // A later comparison cannot take the reference of an earlier one, and the earlier record keeps its identifier.
    assert.equal((await assessed("supplier-syn-002-b", "offer-syn-002-b-v1", "2", { correction_reason: "Second correction" })).status, 201);
    assert.equal((await call(officer, `${award(tender)}/comparison`, { comparison_reference: "comparison-ref-1" })).status, 409);
    assert.equal((await call(officer, `${award(tender)}/comparison`, { comparison_reference: "comparison-ref-2" })).json.comparison_id, "comparison-ref-2");
    assert.deepEqual((await call("auditor-award-syn-002", `/audit/awards/${tender}`)).json.comparisons.map((item) => [item.comparison_id, item.current]),
      [["comparison-ref-1", false], ["comparison-ref-2", true]]);
    assert.equal((await call("auditor-award-syn-002", `/audit/awards/${tender}`)).json.awards[0].comparison_id, "comparison-ref-1");
  });
});

test("the audit export names who decided in which role and what the comparison showed", async () => {
  await withProduct(async (base) => {
    const call = client(base);
    const officer = "officer-syn-002";
    const tender = "CASE-MISSING-ASSESSMENT";
    await call(officer, `${reviews(tender)}/open`, {});
    for (const [supplier, version, score] of [["supplier-syn-002-a", "offer-syn-002-a-v1", "4"], ["supplier-syn-002-b", "offer-syn-002-b-v1", "4"], ["supplier-syn-002-b", "offer-syn-002-b-v1", "3"]]) {
      const state = (await call(officer, reviews(tender))).json.suppliers.find((item) => item.supplier_organisation === supplier);
      let review = state.selected_review;
      if (!review) {
        const started = await call(officer, `${reviews(tender)}/start`, { supplier_organisation: supplier, offer_version: version });
        await call(officer, `${reviews(tender)}/${started.json.review_id}/complete`, { status: "completed" });
        review = started.json;
      }
      await call(officer, `${award(tender)}/assessment`, { supplier_organisation: supplier, offer_version: version, review_id: review.review_id,
        eligibility: "eligible", score, evidence_refs: review.evidence_refs.join(","), rationale: `Scores ${score}`,
        ...(score === "3" ? { correction_reason: "Evidence supports 3" } : {}) });
    }
    await call(officer, `${award(tender)}/comparison`, { comparison_reference: "comparison-ref-1" });
    await call(officer, `${award(tender)}/inspect`, { comparison_id: "comparison-ref-1" });
    await call(officer, `${award(tender)}/decision`, { comparison_id: "comparison-ref-1", supplier_organisation: "supplier-syn-002-a", reason: "Higher score", award_reference: "award-ref-1" });
    await call(officer, `${award(tender)}/sign`, { award_id: "award-ref-1" });

    const audit = (await call("auditor-award-syn-002", `/audit/awards/${tender}`)).json;
    assert.deepEqual(audit.awards.map((item) => [item.award_id, item.decided_by, item.decider_role, item.decision_status, item.comparison_inspected_by_decider, item.signature.signed_by]),
      [["award-ref-1", officer, "authorised-procurement-officer", "recorded", true, officer]]);
    assert.deepEqual(audit.recommendation_state, { status: "compared", recommendation: "supplier-syn-002-a", comparison_id: "comparison-ref-1" });
    assert.deepEqual(audit.comparisons[0].rubric_results.map((item) => [item.offer_version, item.c1, item.c2_score, item.explanation]),
      [["offer-syn-002-a-v1", "pass", 4, "Scores 4"], ["offer-syn-002-b-v1", "pass", 3, "Scores 3"]]);
    assert.deepEqual(audit.assessments.map((item) => [item.offer_version, item.score, item.correction_reason]),
      [["offer-syn-002-a-v1", 4, null], ["offer-syn-002-b-v1", 4, null], ["offer-syn-002-b-v1", 3, "Evidence supports 3"]]);
    // The officer's working view stays the record view; the derived state is the auditor's.
    const working = (await call(officer, award(tender))).json;
    assert.deepEqual(Object.keys(working), ["case_id", "assessments", "comparisons", "awards", "agent_advice", "inspections", "closure"]);
    // The demonstration tender has none of these records.
    assert.deepEqual((await call("auditor-award-001", "/audit/awards/SYN-REVIEW-001")).json.awards, []);
  });
});

test("a fixture tender with an open window takes offers through the gateway and can be opened only after its deadline", async () => {
  process.env.SYNTHETIC_SUBMISSION_WINDOW_SECONDS = "6";
  try {
    await withProduct(async (base) => {
      const call = client(base);
      const tender = "TENDER-SYN-001";
      const officer = "officer-syn-001";
      const submit = async (identity, member, fields, confirmation = "positive") => {
        const login = await fetch(`${base}/login?identity=${identity}`, { redirect: "manual" });
        const cookie = login.headers.get("set-cookie")?.split(";")[0] ?? "";
        const token = (await (await fetch(`${base}/mock/xroad-token?member=${member}`, { headers: { cookie } })).json()).token;
        const response = await fetch(`${base}/gateway/v1/cases/${tender}/offers`, { method: "POST", body: new URLSearchParams(fields),
          headers: { cookie, "x-mock-xroad-token": token, "content-type": "application/x-www-form-urlencoded", "x-synthetic-secondary-confirmation": confirmation } });
        return { status: response.status, json: await response.json() };
      };
      // Nothing is accepted before a supplier submits, and the tender cannot be opened while its window is open.
      const before = (await call("auditor-award-syn-001", `/audit/awards/${tender}`)).json;
      assert.deepEqual(before.current_submissions, []);
      const window = (await call(officer, `${reviews(tender)}/window`)).json;
      assert.equal(window.submission_window_closed, false);
      assert.equal((await call(officer, `${reviews(tender)}/open`, {})).status, 409);
      assert.equal((await call("supplier-agent-syn-a", `${reviews(tender)}/window`)).status, 403);

      for (const [admin, organisation, agent] of [["admin-syn-a", "supplier-syn-a", "supplier-agent-syn-a"], ["admin-syn-b", "supplier-syn-b", "supplier-agent-syn-b"]]) {
        for (const action of ["view-case", "submit-offer"]) {
          assert.equal((await call(admin, "/access/grants", { subject: agent, organisation, case: tender, action })).status, 303);
        }
      }
      const drafts = (await call("supplier-agent-syn-a", `/gateway/v1/cases/${tender}/offers`, null, "supplier-syn-a")).json.offers;
      assert.deepEqual(drafts.map((item) => [item.offer_version, item.status]), [["offer-a-v1", "draft"], ["offer-a-v2", "draft"]]);
      const offer = (version, evidence) => { const draft = drafts.find((item) => item.offer_version === version);
        return { offer_version: version, signed_version: version, amount_eur: String(draft.amount_eur), evidence_ids: evidence, confidential_content: draft.content }; };
      assert.equal((await submit("supplier-agent-syn-b", "supplier-syn-b", { action_id: "cross-1", ...offer("offer-a-v2", "evidence-c2-a-v1") })).json.status, "blocked",
        "another supplier cannot submit this supplier's version");
      assert.equal((await submit("supplier-agent-syn-a", "supplier-syn-a", { action_id: "a-1", ...offer("offer-a-v1", "evidence-c2-a-v0") })).json.status, "accepted");
      assert.equal((await submit("supplier-agent-syn-a", "supplier-syn-a", { action_id: "a-2", ...offer("offer-a-v2", "evidence-c2-a-v1") })).json.status, "accepted");

      // The audit export ties the accepted current submission to its exchange in the X-Road stub's message log.
      const during = (await call("auditor-award-syn-001", `/audit/awards/${tender}`)).json;
      assert.equal(during.current_submissions.length, 1);
      const [current] = during.current_submissions;
      assert.deepEqual([current.supplier_organisation, current.offer_version, current.action_id, current.submitted_by], ["supplier-syn-a", "offer-a-v2", "a-2", "supplier-agent-syn-a"]);
      assert.deepEqual({ ...current.exchange, occurred_at: null }, { message_log: "x-road-stub", xroad_member: "supplier-syn-a",
        gateway_route: `/gateway/v1/cases/${tender}/offers`, method: "POST", http_status: 201, authorization: "allowed", occurred_at: null });
      const log = (await call("gateway-log-auditor", "/gateway/message-log/supplier-agent-syn-a")).json;
      assert.equal(log.exchanges.filter((item) => item.method === "POST" && item.status === 201).length, 2, "the same exchanges are in the stub's own log");

      // After the deadline nothing more is accepted, and only then can the officer open.
      await new Promise((resolve) => setTimeout(resolve, Math.max(0, Date.parse(window.deadline_at) - Date.now()) + 300));
      assert.equal((await call(officer, `${reviews(tender)}/window`)).json.submission_window_closed, true);
      const drafted = (await call("supplier-agent-syn-b", `/gateway/v1/cases/${tender}/offers`, null, "supplier-syn-b")).json.offers[0];
      assert.equal((await submit("supplier-agent-syn-b", "supplier-syn-b", { action_id: "b-late", offer_version: "offer-b-v1", signed_version: "offer-b-v1",
        amount_eur: String(drafted.amount_eur), evidence_ids: "evidence-c2-b-v1", confidential_content: drafted.content })).json.status, "blocked");
      assert.equal((await call(officer, `${reviews(tender)}/open`, {})).status, 201);
      const opened = (await call(officer, reviews(tender))).json;
      assert.deepEqual(opened.suppliers.map((item) => [item.supplier_organisation, item.offer_version]), [["supplier-syn-a", "offer-a-v2"]], "only what was accepted in time is opened");
    });
  } finally { delete process.env.SYNTHETIC_SUBMISSION_WINDOW_SECONDS; }
});
