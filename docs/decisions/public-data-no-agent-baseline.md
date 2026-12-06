# Public-data no-agent baseline

**Status:** Partial implementation under the owner's delegation; pending owner
ratification. The public records are candidates, not an established no-agent
cohort. Fabric publication and owner acceptance remain open; the current
synthetic-only data gate blocks external-baseline publication.

## Decision

Use published TED notices as the first external source. Record its reuse terms,
query and retrieval time with each snapshot; do not assume that the Estonian
register's conflicting licence versions have been resolved. The
[source assessment](../research/issue-149-comparator-sources.md) covers the
register, TED and the Single Market Scoreboard, including KPI definitions,
availability and restrictions.

The repeatable job queries Estonian standard contract and award notices with
TED's iteration API and fails if pagination is incomplete. It groups calls by
procedure identifier and uses the earliest **retrieved post-reform** call date,
not a verified original publication or initiation. Bid and SME-bid counts are
retained only when a single call and single later result link to the same
procedure and the XML confirms one matching lot and unambiguous statistics.
Inconsistent totals, other notice types, multiple-lot or ambiguous links, and
missing fields remain outside or unknown; they are not zero. Each search has
its own point-in-time iteration, so the two searches do not form one atomic
source snapshot.

Match a system case only to public records with the same known procedure type,
estimated-value band, supplies/services/works, buyer legal type and calendar
quarter. The estimated value must be in EUR and exclude VAT. The bands are
statistical intervals, not legal thresholds: below 50,000; 50,000–99,999.99;
100,000–149,999.99; 150,000–249,999.99; 250,000–499,999.99;
500,000–999,999.99; 1,000,000–4,999,999.99; and 5,000,000 or more. Unknown
dimensions do not match. Exclude a case's own referenced public record.
Records published before 1 November 2026, known to have started before that
date, or published after the snapshot cutoff do not enter the candidate set.
Publication after the reform does not itself prove a post-reform start.

TED does not identify agent use. Its observations therefore remain **external
candidates with no-agent status unverified**. A dimensional match is not a
causal comparator. Show source and system definitions, observed and eligible
counts, unknown applicability, and separate as-of times. Different endpoints
or units remain labelled as different; never infer missing bid counts, SME
status, review applications or human effort as zero. Public notice dates
without time precision do not become fabricated elapsed hours.

Candidates never populate the baseline column. Calculation version
`external-baseline-v2` reports the candidate mean and coverage in separate
`candidate_*` fields; these cover every matched public record, reviewed or not.
A `baseline_*` value for a KPI comes only from records that are **reviewed
no-agent comparators** for that KPI: sourced `agentUse: "none"`, a known
initiation date on or after 1 November 2026, and a `cohortReview` made under an
**agreed review method**. The review must name the method id and version,
confirm every criterion of that method (no-agent status, original start,
comparable measures), list the KPIs judged comparable, and be made no earlier
than the method's agreement and no later than the snapshot as-of.

No review method is agreed. `agreedCohortReviewMethods` in
`src/reporting/external-baseline.ts` is empty, so no record is admitted and
the baseline stays empty even when a review is present. Adding a method is an
owner decision: record it in `docs/decisions/` first and reference that record
from the method entry. A review is a recorded measurement input, not data-use,
legal or owner approval. TED ingestion never sets one. Residual confounding is
still reported.

`assessBaselineReportEvidence` (CLI:
`scripts/check-external-baseline-evidence.mjs`) checks an exporter evidence
file mechanically for the report criterion:

- the workspace and report are live and non-synthetic, with non-empty
  identifiers;
- external records are published and reconciled at the current calculation
  version;
- the published comparison rows were read back and reconciled;
- every reconciled row is either a real row (non-empty dataset and case ID) or,
  only when no system data exists, the `NO-SYSTEM-DATA` placeholder with no
  case ID. Malformed or duplicate identities, and placeholders beside real
  rows, fail the check;
- system cases exist and every KPI is accounted for: each row is compared,
  missing a baseline, missing a system value or missing both. A row at another
  version, with an unknown KPI, or with a baseline value lacking positive
  observed and admitted-comparator counts is invalid and fails the check;
- at least one row pairs a system value with a reviewed baseline value;
- both baseline visuals and the stored definition match;
- a rendered export exists.

Matched comparison evidence comes from the reconciled comparison rows, not
from the snapshot-wide count of reviewed records. Passing the check does not
settle the owner gates below.

The existing campaign and fixture KPIs remain synthetic. Supplemental matching
context is a declared input, not a product record; product procedure and buyer
categories are not automatically equated to public-source codes. The later
[#150 implementation](product-measurement-context.md) supplies product-backed
SME metrics where response confirmations exist, but does not approve real-user
operation. The dispute register belongs to
[#151](https://github.com/JoranBergfeld/procurement-automation/issues/151)
and the authoritative ledger to [#153](https://github.com/JoranBergfeld/procurement-automation/issues/153).

## Context and consequences

- [#13](https://github.com/JoranBergfeld/procurement-automation/issues/13)
  and [#54](https://github.com/JoranBergfeld/procurement-automation/issues/54)
  require a genuinely comparable post-reform no-agent case where feasible,
  with coverage and uncertainty explicit. Matching on available fields alone
  does not establish that requirement.
- TED's lot-level submission statistics and contract-conclusion dates are not
  automatically equivalent to distinct bidders per procedure or the last
  required contract signature. The register's dispute endpoint returned 401
  in the source assessment; that is not evidence of zero applications.
- Keep public source snapshots and their earlier versions outside this public
  repository. Export only the fields needed for aggregate measurement and
  public provenance, not supplier names, bids, audit records or free text.
  Fabric remains rebuildable analytics, not the authoritative event ledger.
- Exact band and quarter choices are provisional matching choices, not legal
  classifications or a claim that the resulting cases are representative.
  See the [assumptions](../assumptions/public-data-no-agent-baseline.md).

## Open questions

- Owner: product owner. Trigger: review this delegated decision and ratify or
  change the matching bands, quarter and source treatment.
- Owner: unknown. Trigger: before claiming a real no-agent comparison, agree
  and record a cohort review method (criteria, reviewer role, evidence retention
  outside this repository), add it to `agreedCohortReviewMethods`, then record
  named reviews that establish agent use, original publication/start and
  endpoint equivalence per KPI; evaluate residual confounding.
- Owner: data owner. Trigger: before reusing register data, reconcile the
  conflicting RHR licence statements and verify access and linkage.
- Owner: deployment owner. Trigger: publish and inspect the Fabric report only
  through the authorised promotion path; the current
  [`promote-environment.yml`](../../.github/workflows/promote-environment.yml)
  promotes the application image and does not run the Fabric exporter. An
  approved Fabric publication route is still needed. The
  [synthetic-only release decision](personal-data-release-gate.md) also blocks
  real procurement data; published aggregates are not automatically approved
  as synthetic. The exporter refuses an external baseline until that gate is
  resolved in code, rather than accepting an approval flag. Local fake-port
  checks are not a live Fabric result.

## Sources

- [Issue #149](https://github.com/JoranBergfeld/procurement-automation/issues/149)
- [KPI framework](https://github.com/JoranBergfeld/procurement-automation/issues/8)
- [Measurement event model](https://github.com/JoranBergfeld/procurement-automation/issues/15)
- [Fabric KPI reporting](fabric-kpi-reporting.md)
