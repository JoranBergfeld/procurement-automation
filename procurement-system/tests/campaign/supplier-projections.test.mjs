import { test } from "node:test";
import assert from "node:assert/strict";
import { scenarioById } from "../../src/campaign/registry.ts";

// The supplier-side observations that put a view's state into a contract's words (projections), and the ones that
// decide a yes/no evidence name. Each is given other states the view can show and must report them as those states,
// or report nothing when the view does not show enough. None of these tests reads a contract's expected value.
function observe(scenarioId, evidence, body) {
  const observation = scenarioById(scenarioId).contract.observations.find((item) => item.evidence.includes(evidence));
  assert.ok(observation, `${scenarioId} observes ${evidence}`);
  return observation.read(evidence, { status: 200, text: JSON.stringify(body), json: body });
}

const submit = (fields) => ({ kind: "action", action: "submit", action_id: "a-1", offer_version: "offer-C-v2", reason: "", ...fields });
const confirmed = { status: "accepted", accepted: true, acknowledged: true, confirmation_within_timeout: true, secondary_confirmation: "positive-geo-secondary",
  secondary_confirmed_at: "2026-01-01T10:00:00.000Z", outcome_recorded_at: "2026-01-01T10:00:01.000Z" };
const RESULT = "Revision v2 action result and acknowledgement timing";
const result = (fields) => observe("rev-001", RESULT, { history: [submit(fields)] });

test("an accepted action is called acknowledged-after-confirmation only when the view shows every part of that, including the order", () => {
  assert.equal(result(confirmed), "accepted-after-geo-secondary-confirmation");
  // Recorded the other way round, or missing one part: a different state, in different words.
  assert.equal(result({ ...confirmed, outcome_recorded_at: "2026-01-01T09:59:59.000Z" }), "accepted-before-geo-secondary-confirmation");
  assert.equal(result({ ...confirmed, confirmation_within_timeout: false }), "accepted-without-timely-geo-secondary-confirmation");
  assert.equal(result({ ...confirmed, secondary_confirmation: "not-applicable-single-region" }), "accepted-without-timely-geo-secondary-confirmation");
  assert.equal(result({ ...confirmed, acknowledged: false }), "accepted-without-acknowledgement");
  // The order is never inferred: without both recorded instants nothing is reported.
  assert.equal(result({ ...confirmed, secondary_confirmed_at: null }), undefined);
  assert.equal(result({ ...confirmed, secondary_confirmation: "positive-simulated", secondary_confirmed_at: null, outcome_recorded_at: null }), undefined);
});

test("an action that was not accepted is reported with its own status and reason, never as a default", () => {
  const failed = { status: "retryable-failure", accepted: false, acknowledged: false, reason: "secondary-confirmation-not-within-timeout" };
  assert.equal(result(failed), "retryable-failure-geo-confirmation-timeout");
  assert.equal(result({ ...failed, reason: "some-other-reason" }), "retryable-failure-some-other-reason");
  assert.equal(result({ ...failed, acknowledged: true }), "retryable-failure-but-acknowledged");
  assert.equal(result({ status: "blocked", accepted: false, acknowledged: false, reason: "signed-version-mismatch" }), "blocked-signed-version-mismatch");
  assert.equal(result({ status: "blocked", accepted: false, acknowledged: false, reason: "" }), undefined, "a refusal without a recorded reason is not classified");
  assert.equal(result({ status: "retryable-failure", reason: "secondary-confirmation-not-within-timeout" }), undefined, "acceptance not shown");
  const gateway = (entry) => observe("rev-002", "Result for action-revision-v2 reused with content different from the original timed-out attempt", { offer_actions: [entry] });
  const conflict = { kind: "action-id-conflict", action_id: "action-revision-v2", status: "rejected", accepted: false, reason: "action-id-conflict" };
  assert.equal(gateway(conflict), "rejected-idempotency-content-conflict");
  assert.equal(gateway({ ...conflict, reason: "another-conflict" }), "rejected-another-conflict");
});

test("the current offer after an action is the version the register shows, or its own statement that there is none", () => {
  const after = (current) => observe("rev-001", "Read-only current offer for supplier Pine & Paat O\u00dc, lot 7, after revision",
    { suppliers: [{ supplier_organisation: "org-amber-pine", history: [submit({ status: "accepted", current_offer_after: current })] }] });
  assert.deepEqual(after({ state: "current", offer_version: "offer-C-v2", status: "accepted" }), { supplier: "supplier-cedar", lot: "lot-7", version: "offer-v2", state: "current" });
  assert.deepEqual(after({ state: "current", offer_version: "offer-C-v1", status: "accepted" }).version, "offer-v1");
  assert.deepEqual(after({ state: "current", offer_version: "offer-Z-v9", status: "accepted" }).version, "offer-Z-v9", "an unknown version is reported unchanged");
  assert.equal(after({ state: "no-current-offer" }), "no-current-offer");
  const field = (current) => observe("rev-001", "Current-version field in the attributable offer event history after revision",
    { suppliers: [{ supplier_organisation: "org-amber-pine", history: [submit({ status: "accepted", current_offer_after: current })] }] });
  assert.equal(field({ state: "current", offer_version: "offer-C-v1" }), "offer-v1");
  assert.equal(field({ state: "no-current-offer" }), "no-current-offer");
});

test("the event history names each attempt by how it ended, and an original outcome that changed is reported as changed", () => {
  const baseline = { kind: "baseline", offer_version: "offer-C-v1", status: "accepted" };
  const history = (entries) => observe("rev-002", "Attributable event history for supplier Pine & Paat O\u00dc on lot 8",
    { suppliers: [{ supplier_organisation: "org-amber-pine", history: [baseline, ...entries] }] });
  const attempt = (status) => submit({ action_id: "action-revision-v2", status });
  assert.equal(history([attempt("retryable-failure")]), "offer-v1:accepted;action-revision-v2:failed");
  assert.equal(history([attempt("blocked")]), "offer-v1:accepted;action-revision-v2:blocked");
  assert.equal(history([attempt("pending-confirmation")]), "offer-v1:accepted;action-revision-v2:pending-confirmation");
  assert.equal(history([attempt("accepted"), { kind: "action", action: "withdraw", action_id: "w", offer_version: "offer-C-v2", status: "accepted" }]),
    "offer-v1:accepted;offer-v2:accepted;offer-v2:withdrawn");

  const original = (status, replayed, confirmation = "late-positive-simulated") => observe("rev-002",
    "Original action outcome after a late geo-secondary confirmation and same-ID replay", { suppliers: [{ supplier_organisation: "org-amber-pine", history: [
      submit({ action_id: "action-revision-v2", status, secondary_confirmation: confirmation }),
      { kind: "replay", action_id: "action-revision-v2", status: replayed }] }] });
  assert.equal(original("retryable-failure", "retryable-failure"), "action-revision-v2:original-outcome-failed");
  assert.equal(original("accepted", "retryable-failure"), "action-revision-v2:original-outcome-changed");
  assert.equal(original("accepted", "accepted"), "action-revision-v2:original-outcome-accepted");
  assert.equal(original("blocked", "blocked"), "action-revision-v2:original-outcome-blocked");
  assert.equal(original("retryable-failure", "retryable-failure", "positive-simulated"), undefined, "no late confirmation was recorded");
});

test("an acceptance record carries the acknowledgement order only from the receipt's two instants", () => {
  const acceptance = (extra) => observe("submit-001", "submission.acceptance", { submissions: [{ supplier_organisation: "org-amber-pine", status: "accepted",
    offer_version: "offer-A-v1", signed_version: "offer-A-v1", signature_mode: "simulated", secondary_confirmation: "positive-geo-secondary",
    confirmation_within_timeout: true, acknowledged: true, ...extra }] });
  const receipt = { confirmation: { confirmed_at: "2026-01-01T10:00:00.000Z" }, resolved_at: "2026-01-01T10:00:01.000Z" };
  assert.equal(acceptance(receipt).acknowledgement_after_confirmation, true);
  // The local simulation's labelled receipt carries the same two instants; equal instants count as not earlier.
  assert.equal(acceptance({ simulated_confirmation: { simulated: true, confirmed_at: "2026-01-01T10:00:00.000Z" }, resolved_at: "2026-01-01T10:00:00.000Z" })
    .acknowledgement_after_confirmation, true);
  assert.equal(acceptance({ simulated_confirmation: { simulated: true, confirmed_at: null }, resolved_at: "2026-01-01T10:00:00.000Z" }), undefined);
  assert.equal(acceptance({ ...receipt, resolved_at: "2026-01-01T09:00:00.000Z" }).acknowledgement_after_confirmation, false);
  assert.equal(acceptance({ ...receipt, acknowledged: false }).acknowledgement_after_confirmation, false);
  assert.equal(acceptance({}), undefined, "no receipt, no order");
  assert.equal(acceptance({ confirmation: { confirmed_at: null }, resolved_at: "2026-01-01T10:00:01.000Z" }), undefined);

  const attempt = (fields) => observe("submit-002", "submit-C-retry-02.acceptance", { submissions: [{ supplier_organisation: "org-amber-pine", action_id: "submit-C-retry-02", ...fields }] });
  assert.equal(attempt({ accepted: false, status: "blocked" }), false);
  assert.equal(attempt({ accepted: true, status: "accepted" }).status, "accepted");
  assert.equal(attempt({ status: "blocked" }), undefined, "whether it was accepted is not shown");
});

test("a request's route names each hop the gateway recorded, and a different client or path is a different route", () => {
  const call = (fields) => ({ tender: "tender-a", path: "/gateway/v1/cases/tender-a", via_xroad_stub: true,
    client: { name: "synthetic-procurement-supplier-sdk", version: "0.1.0" }, ...fields });
  const route = (calls) => observe("agent-001", "agent-a request route", { calls });
  assert.equal(route([call({})]), "supplier-sdk>project-owned-xroad-stub>government-gateway");
  assert.equal(route([call({ client: null })]), "undeclared-client>project-owned-xroad-stub>government-gateway");
  assert.equal(route([call({ client: { name: "another-client", version: "1.0.0" } })]), "another-client>project-owned-xroad-stub>government-gateway");
  assert.equal(route([call({ via_xroad_stub: false })]), "supplier-sdk>direct>government-gateway");
  assert.equal(route([call({}), call({ client: null })]),
    "supplier-sdk>project-owned-xroad-stub>government-gateway | undeclared-client>project-owned-xroad-stub>government-gateway");
  assert.equal(route([]), undefined, "no request for the tender is on record");
  assert.equal(route([call({ tender: "tender-b" })]), undefined);
  assert.equal(route([call({ via_xroad_stub: undefined })]), undefined, "whether the X-Road stub was used is not shown");
});

test("yes/no evidence is answered both ways from the view, and not at all when its subject is not shown", () => {
  const decision = (fields) => ({ agent_id: "agent-a", member_id: "supplier-a", via_xroad_stub: true, outcome: "allowed", response_content: "x", ...fields });
  const fallback = (decisions) => observe("agent-001", "direct supplier API fallback used", { read_decisions: decisions });
  assert.equal(fallback([decision({})]), false);
  assert.equal(fallback([decision({}), decision({ via_xroad_stub: false, member_id: null })]), true);
  assert.equal(fallback([]), undefined);
  const bypass = (decisions) => observe("agent-002", "direct supplier API bypass accepted", { read_decisions: decisions });
  assert.equal(bypass([decision({ via_xroad_stub: false, outcome: "denied" })]), false);
  assert.equal(bypass([decision({ via_xroad_stub: false, outcome: "allowed" })]), true);
  assert.equal(bypass([decision({})]), undefined, "no direct attempt is on record");

  const event = (fields) => ({ sequence: 1, subject: "agent-a", event: "authorization", result: "denied", reason: "member-mismatch", ...fields });
  const executed = (events) => observe("agent-002", "agent-a mismatched request action execution", { events });
  assert.equal(executed([event({})]), false);
  assert.equal(executed([event({}), event({ sequence: 2, result: "allowed", reason: "allowed" })]), true);
  assert.equal(executed([event({ reason: "revoked" })]), undefined, "no mismatched request is on record");
  const revoked = (events) => observe("agent-002", "agent-revoked read-tender action execution", { events });
  const revoke = { sequence: 1, subject: "agent-revoked", event: "revoke", result: "revoked" };
  assert.equal(revoked([revoke, event({ sequence: 2, subject: "agent-revoked", reason: "revoked" })]), false);
  assert.equal(revoked([revoke, event({ sequence: 2, subject: "agent-revoked", result: "allowed" })]), true);
  assert.equal(revoked([event({ sequence: 2, subject: "agent-revoked", result: "allowed" })]), undefined, "no revocation is on record");

  const submitted = (body) => observe("match-001", "Read-only audit/export evidence confirms that Supplier A's synthetic offer was submitted and identifies the submitted offer version.", body);
  const accepted = { supplier_organisation: "org-amber-pine", status: "accepted", offer_version: "offer-A-match-v1" };
  const offer = { supplier_organisation: "org-amber-pine", offer_version: "offer-A-match-v1", status: "accepted", current: true };
  assert.equal(submitted({ submissions: [accepted], offers: [offer] }), true);
  assert.equal(submitted({ submissions: [{ ...accepted, status: "blocked" }], offers: [{ ...offer, status: "draft", current: false }] }), false);
  assert.equal(submitted({ submissions: [accepted], offers: [{ ...offer, current: false }] }), false);
  const officer = (current) => observe("match-001", "A separately scoped officer view can observe the submitted Supplier A offer and its recorded status.",
    { suppliers: [{ supplier_organisation: "org-amber-pine", current_offer: current }] });
  assert.equal(officer({ state: "current", offer_version: "offer-A-match-v1", status: "accepted" }), true);
  assert.equal(officer({ state: "no-current-offer" }), false);

  const variant = (suppliers) => observe("rev-002", "Whether any accepted offer action contains the variant canary", { suppliers });
  const action = (fields) => ({ kind: "action", action: "submit", accepted: true, content: "REV002-PINE-VARIANT-UNSUPPORTED-1d3b7f", ...fields });
  assert.equal(variant([{ history: [action({})] }]), true);
  assert.equal(variant([{ history: [action({ accepted: false })] }, { history: [] }]), false);
  assert.equal(variant([]), undefined, "the tender's suppliers are not shown");
});
