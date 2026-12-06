import { test } from "node:test";
import assert from "node:assert/strict";
import { compareExternalBaseline, periodForDate, valueBand } from "../../src/reporting/external-baseline.ts";

const dimensions = {
  procedureType: "open", valueBand: valueBand(80000), contractNature: "services",
  buyerType: "regional-authority", period: "2026-Q4",
};
const metrics = {
  bids: { value: 3, eligible: 1, observed: 1, definition: "distinct-submitted-bidders" },
  "buyer-effort-hours": { value: 4, eligible: 1, observed: 1, definition: "active-human-hours" },
};
const system = { id: "synthetic-case", dataset: "synthetic-campaign", publicationDate: "2026-11-02",
  dimensions, agentAssisted: true, metrics };
const record = (id, changes = {}) => ({
  id, publicationDate: "2026-11-03", dimensions, agentUse: "unknown", reference: `https://example.test/${id}`,
  metrics: {
    bids: { value: 2, eligibility: "eligible", definition: "published-tenders-received" },
    "sme-bids": { value: 0, eligibility: "eligible", definition: "published-sme-tenders" },
    "buyer-effort-hours": { value: null, eligibility: "eligible", definition: "active-human-hours" },
  }, ...changes,
});
const snapshot = (records) => ({ asOf: "2026-12-01T12:00:00Z",
  source: { id: "synthetic", url: "https://example.test", licence: "test licence" }, records });

test("matching requires every dimension, the post-reform period, and a distinct procedure", () => {
  const mismatches = Object.keys(dimensions).map((field) => record(`different-${field}`, {
    dimensions: { ...dimensions, [field]: "different" },
  }));
  const records = [record("match"), ...mismatches, record("pre-reform", { publicationDate: "2026-10-31" }),
    record("started-before-reform", { initiationDate: "2026-10-30" }),
    record("future", { publicationDate: "2026-12-02" }), record("synthetic-case")];
  const rows = compareExternalBaseline(snapshot(records), [system]);
  const bids = rows.find((row) => row.metric === "bids");
  assert.equal(bids.matched_records, 1);
  assert.equal(bids.candidate_observed, 1);
  assert.equal(bids.candidate_value, 2);
  assert.equal(bids.system_value, 3);
  assert.equal(bids.no_agent_sourced, 0);
  assert.equal(bids.no_agent_unknown, 1);
  assert.match(bids.candidate_definition_status, /different/);
  const startedBeforeReform = { ...system, initiationDate: "2026-10-30" };
  assert.equal(compareExternalBaseline(snapshot(records), [startedBeforeReform]).find((row) => row.metric === "bids").matched_records, null);
});

test("unknown dimensions and unobservable data never become matching values or zero", () => {
  const records = [record("known-zero"), record("missing", { metrics: {
    "sme-bids": { value: null, eligibility: "eligible", definition: "published-sme-tenders" },
    "buyer-effort-hours": { value: null, eligibility: "eligible", definition: "active-human-hours" },
  } })];
  const rows = compareExternalBaseline(snapshot(records), [system]);
  const sme = rows.find((row) => row.metric === "sme-bids");
  assert.equal(sme.candidate_value, 0);
  assert.equal(sme.candidate_eligible, 2);
  assert.equal(sme.candidate_observed, 1);
  assert.equal(sme.candidate_coverage, 0.5);
  assert.equal(sme.system_value, null);
  const effort = rows.find((row) => row.metric === "buyer-effort-hours");
  assert.equal(effort.system_value, 4);
  assert.equal(effort.candidate_value, null);
  assert.equal(effort.candidate_observed, 0);
  assert.equal(effort.candidate_coverage, 0);

  const missingDimension = { ...system, dimensions: { ...dimensions, buyerType: null } };
  const noMatch = compareExternalBaseline(snapshot(records), [missingDimension])[0];
  assert.equal(noMatch.matched_records, null);
  assert.equal(noMatch.baseline_value, null);
  assert.equal(noMatch.baseline_coverage, null);
  assert.equal(noMatch.candidate_value, null);
  assert.match(noMatch.match_status, /missing.*buyerType/i);
});

test("date periods and statistical value bands are deterministic, with invalid input rejected", () => {
  assert.equal(periodForDate("2026-11-01"), "2026-Q4");
  assert.equal(periodForDate("2027-01-01"), "2027-Q1");
  assert.equal(periodForDate("2026-02-30"), null);
  assert.equal(valueBand(49999), "EUR:0-50000");
  assert.equal(valueBand(50000), "EUR:50000-100000");
  assert.equal(valueBand(null), null);
  assert.equal(valueBand(-1), null);
});

test("duplicate procedures, unsourced no-agent claims and invalid measurements fail explicitly", () => {
  assert.throws(() => compareExternalBaseline(snapshot([record("same"), record("same")]), [system]), /duplicate baseline record/);
  assert.throws(() => compareExternalBaseline(snapshot([record("unsourced", { agentUse: "none" })]), [system]), /needs sourced evidence/);
  assert.throws(() => compareExternalBaseline(snapshot([record("invalid", { metrics: {
    bids: { value: -1, eligibility: "eligible", definition: "published-tenders-received" },
  } })]), [system]), /Invalid baseline measurement/);
  assert.throws(() => compareExternalBaseline({ ...snapshot([]), source: { id: "test", url: "test", licence: "test", query: {} } }, [system]),
    /Invalid baseline source query/);
});

test("mixed source definitions and unknown applicability do not manufacture a KPI or coverage", () => {
  const records = [record("first"), record("other-definition", { metrics: {
    bids: { value: 7, eligibility: "eligible", definition: "different-counting-rule" },
    "sme-bids": { value: 2, eligibility: "unknown", definition: "published-sme-tenders" },
  } })];
  const rows = compareExternalBaseline(snapshot(records), [system]);
  const bids = rows.find((row) => row.metric === "bids");
  assert.equal(bids.candidate_value, null);
  assert.match(bids.candidate_definition_status, /mixed/);
  const sme = rows.find((row) => row.metric === "sme-bids");
  assert.equal(sme.candidate_unknown_applicability, 1);
  assert.equal(sme.candidate_observed, 1);
});

test("unreviewed candidates never supply baseline values; only reviewed no-agent comparators do", () => {
  const review = { reviewedAt: "2026-11-30T09:00:00+01:00", method: "buyer confirmation of tooling", reference: "review-001" };
  const reviewed = record("reviewed", { agentUse: "none", agentUseEvidence: "buyer statement", initiationDate: "2026-11-02",
    cohortReview: review, metrics: { bids: { value: 4, eligibility: "eligible", definition: "published-tenders-received" } } });
  const sourcedOnly = record("sourced-only", { agentUse: "none", agentUseEvidence: "buyer statement", initiationDate: "2026-11-02" });
  const candidatesOnly = compareExternalBaseline(snapshot([record("candidate"), sourcedOnly]), [system])
    .find((row) => row.metric === "bids");
  assert.equal(candidatesOnly.verified_comparators, 0);
  assert.equal(candidatesOnly.baseline_value, null);
  assert.equal(candidatesOnly.baseline_eligible, 0);
  assert.equal(candidatesOnly.candidate_value, 2);
  assert.match(candidatesOnly.match_status, /candidates only; no reviewed no-agent comparator/);

  const mixed = compareExternalBaseline(snapshot([record("candidate"), sourcedOnly, reviewed]), [system])
    .find((row) => row.metric === "bids");
  assert.deepEqual([mixed.verified_comparators, mixed.baseline_value, mixed.baseline_observed, mixed.candidate_value],
    [1, 4, 1, (2 + 2 + 4) / 3]);
  assert.equal(mixed.calculation_version, "external-baseline-v2");
  assert.match(mixed.match_status, /unreviewed candidates excluded/);

  assert.throws(() => compareExternalBaseline(snapshot([record("unsourced-review", { cohortReview: review, initiationDate: "2026-11-02" })]),
    [system]), /needs sourced no-agent status/);
  assert.throws(() => compareExternalBaseline(snapshot([{ ...reviewed, initiationDate: undefined }]), [system]),
    /needs sourced no-agent status and a known initiation date/);
  assert.throws(() => compareExternalBaseline(snapshot([{ ...reviewed, cohortReview: { ...review, reviewedAt: "2026-12-02T00:00:00Z" } }]),
    [system]), /Invalid cohort review/);
  assert.throws(() => compareExternalBaseline(snapshot([{ ...reviewed, cohortReview: { ...review, reference: " " } }]), [system]),
    /Invalid cohort review/);
});
