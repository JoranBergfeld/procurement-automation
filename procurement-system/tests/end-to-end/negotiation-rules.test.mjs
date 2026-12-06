import { test } from "node:test";
import assert from "node:assert/strict";
import {
  evaluateNegotiation, evaluatePosition, negotiationRules, validateEnvelope, valueBand,
} from "../../src/officer-workspace/negotiation-rules.ts";

const facts = {
  procedureStart: "2026-12-05", contractKind: "supplies", buyerType: "central", estimatedValueEur: 85_000,
  procedure: "simple-procedure", documentsPublished: true, negotiationAnnounced: true,
  conditions: "Price and delivery are negotiable in writing with eligible tenderers.",
  buyerRules: { version: "buyer-v1", permitsNegotiation: true, allowedTerms: ["price", "delivery"] },
  publishedTerms: ["price", "delivery"], finalOffersInvited: false, synthetic: true,
};
const envelope = {
  price: { kind: "price", unit: "eur-cents", baseline: 1_000_000, minimum: 800_000, maximum: 950_000 },
  delivery: { kind: "commercial", unit: "days", baseline: 20, minimum: 10, maximum: 18 },
};

test("the versioned rule set classifies each procedure without authorising unreviewed routes", () => {
  for (const [procedure, rule] of Object.entries(negotiationRules.procedures)) {
    for (const field of ["source", "eligibility", "advanceDisclosure", "terms", "participants", "rounds",
      "finalOffers", "equalTreatmentAndConfidentiality", "periods", "reason"]) assert.ok(rule[field], `${procedure}: ${field}`);
    const outcome = evaluateNegotiation({ ...facts, procedure });
    assert.equal(outcome.allowed, rule.disposition === "synthetic-conditional", procedure);
    if (!outcome.allowed) assert.equal(outcome.reason, rule.reason, procedure);
  }
  for (const procedure of ["invented", "toString", "__proto__"]) {
    assert.equal(evaluateNegotiation({ ...facts, procedure }).allowed, false);
  }
  assert.match(negotiationRules.procedures["framework-call-off"].rounds, /one sealed written round/i);
  assert.match(negotiationRules.procedures["dynamic-purchasing-call-off"].participants, /all admitted/i);
});

test("threshold boundaries distinguish works, central and subcentral buyers and reject uncertain versions", () => {
  const bands = [
    ["supplies", "central", 49_999, "below-simple"], ["services", "central", 50_000, "simple"],
    ["services", "central", 139_999, "simple"], ["services", "central", 140_000, "international"],
    ["supplies", "subcentral", 215_999, "simple"], ["supplies", "subcentral", 216_000, "international"],
    ["works", "central", 99_999, "below-simple"], ["works", "central", 100_000, "simple"],
    ["works", "central", 5_403_999, "simple"], ["works", "central", 5_404_000, "international"],
  ];
  for (const [contractKind, buyerType, estimatedValueEur, expected] of bands) {
    assert.equal(valueBand({ ...facts, contractKind, buyerType, estimatedValueEur }), expected);
  }
  for (const change of [
    { procedureStart: "2026-10-31" }, { procedureStart: "2027-01-01" }, { procedureStart: "2026-02-31" },
    { contractKind: "social-services" }, { buyerType: "unknown" }, { estimatedValueEur: -1 },
    { estimatedValueEur: 1.5 }, { estimatedValueEur: NaN },
  ]) assert.equal(valueBand({ ...facts, ...change }), undefined);
  for (const estimatedValueEur of [49_999, 140_000]) {
    assert.equal(evaluateNegotiation({ ...facts, estimatedValueEur }).allowed, false);
  }
});

test("synthetic simple negotiation fails closed on missing conditions, buyer rules, final offers and legal review", () => {
  assert.equal(evaluateNegotiation(facts).allowed, true);
  for (const change of [
    { synthetic: false }, { documentsPublished: false }, { negotiationAnnounced: false }, { conditions: " " },
    { buyerRules: undefined }, { buyerRules: { ...facts.buyerRules, version: "" } },
    { buyerRules: { ...facts.buyerRules, permitsNegotiation: false } }, { publishedTerms: undefined },
    { finalOffersInvited: true }, { finalOffersInvited: undefined }, { procedureStart: "2027-01-01" },
  ]) assert.equal(evaluateNegotiation({ ...facts, ...change }).allowed, false, JSON.stringify(change));
});

test("buyer and published rules narrow multi-term price and commercial envelopes", () => {
  assert.equal(validateEnvelope(facts, envelope).allowed, true);
  assert.equal(evaluatePosition(facts, envelope, "price", 900_000).allowed, true);
  assert.equal(evaluatePosition(facts, envelope, "delivery", 11).allowed, true);
  for (const [term, value] of [["price", 799_999], ["price", 950_001], ["delivery", 10.1], ["unknown", 1]]) {
    assert.equal(evaluatePosition(facts, envelope, term, value).allowed, false);
  }
  assert.equal(validateEnvelope({ ...facts, buyerRules: { ...facts.buyerRules, allowedTerms: ["delivery"] } }, envelope).allowed, false);
  assert.equal(validateEnvelope({ ...facts, publishedTerms: ["price"] }, envelope).allowed, false);
  for (const kind of ["minimum-requirement", "award-criterion", "final-offer"]) {
    assert.equal(validateEnvelope(facts, { price: { ...envelope.price, kind } }).allowed, false);
  }
  assert.equal(validateEnvelope(facts, {}).allowed, false);
  assert.equal(validateEnvelope(facts, { price: { ...envelope.price, maximum: Infinity } }).allowed, false);
});

test("amendments can remove terms or narrow bounds but cannot widen, add or reclassify them", () => {
  const narrowed = { price: { ...envelope.price, minimum: 810_000, maximum: 940_000 } };
  assert.equal(validateEnvelope(facts, narrowed, envelope).allowed, true);
  for (const term of [
    { ...envelope.price, minimum: 799_999 }, { ...envelope.price, maximum: 950_001 },
    { ...envelope.price, baseline: 999_999 }, { ...envelope.price, unit: "euros" },
    { ...envelope.price, kind: "commercial" },
  ]) assert.equal(validateEnvelope(facts, { price: term }, envelope).allowed, false);
  assert.equal(validateEnvelope(facts, envelope, narrowed).allowed, false);
});
