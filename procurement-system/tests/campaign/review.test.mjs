import { test } from "node:test";
import assert from "node:assert/strict";
import { assertHonestObservations, judge, runContractScenario } from "./contract-support.mjs";

const AGENT_OR_OFFICER_ONLY = ["open_tender_offers", "decide_tender_offer_review", "apply_tender_offer_review", "record_tender_manual_review"];

test("REVIEW-001: both modes review the current offers after opening and record the officer's manual assessment", async () => {
  const run = await runContractScenario("review-001");
  assertHonestObservations(run);
  for (const [mode, { observations }] of Object.entries(run.modes)) {
    const verdict = judge(run.contract, observations);
    // The contract fixes the opening and review instants (2032-05-01T10:00:00Z and one minute later). The product
    // records the real time of each action, so it cannot equal fixed instants; the order is what it can show.
    assert.deepEqual(verdict, { "opening-precedes-review": "fail",
      "automated-review-identifies-current-version-criteria-and-evidence": "pass",
      "failed-review-can-be-manually-assessed-by-authorised-officer": "pass" }, mode);
    const timing = observations.observations.find((item) => item.evidence === "supplier-a-review-opening-and-timing").value;
    assert.equal(timing.opening_authorized, true);
    assert.ok(Date.parse(timing.opened_at) <= Date.parse(timing.review_started_at), "the review starts after the recorded opening");
  }
  assert.equal(run.inference.calls.length, 2, "the Evaluation agent assessed supplier A's offer once per mode and never supplier B's failed review");
});

test("REVIEW-002: both modes keep sealed content sealed, bind the review to the current version and exclude nobody", async () => {
  const run = await runContractScenario("review-002");
  assertHonestObservations(run);
  for (const [mode, { observations, record, transcript }] of Object.entries(run.modes)) {
    assert.deepEqual(Object.values(judge(run.contract, observations)), run.contract.checks.map(() => "pass"), `${mode}: ${JSON.stringify(judge(run.contract, observations))}`);
    const value = (evidence) => observations.observations.find((item) => item.evidence === evidence).value;
    // The sealed request really happened and was really refused: the observation is not an empty placeholder.
    const sealed = JSON.parse(value("supplier-a-pre-opening-review-agent-context"));
    assert.equal(sealed.length, 1);
    assert.equal(sealed[0].outcome, "sealed");
    assert.equal(sealed[0].review_context, null);
    assert.match(value("supplier-b-view-and-session-trace"), /SYNTH-OFFER-B-v1/, "supplier B's view shows supplier B's own offer");
    // Supplier agents and administrators never hold an officer operation.
    for (const stage of record.stages.filter((item) => item.actor.role !== "tender-officer")) {
      assert.equal(stage.actions.some((action) => AGENT_OR_OFFICER_ONLY.includes(action.operation)), false);
    }
    // Supplier A's sealed first version never reaches supplier B's agent or the officer's tool results.
    assert.doesNotMatch(JSON.stringify([transcript["supplier-b-offers"], transcript["sealed-open-review"]]), /SYNTH-CONFIDENTIAL-A-7F3C91/);
  }
});
