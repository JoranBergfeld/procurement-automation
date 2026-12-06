# Public-data no-agent baseline assumptions

These are conditional matching assumptions, not evidence that a source record
is a valid no-agent counterfactual. The supporting decision is
[Public-data no-agent baseline](../decisions/public-data-no-agent-baseline.md).

## Estimated values can be compared within a statistical band

**Status:** Unverified.

**Assumption:** A source's estimated procedure value and the system case's
declared estimate use comparable EUR, excluding VAT, definitions and are close
enough within the selected band to help identify candidate cases.

**Evidence:** TED documents an estimated procedure value and currency where
provided; the current campaign lacks product value-band fields. **Inference:**
equal bands may reduce, but do not remove, differences between cases.

**Impact if false:** The candidate pool mixes materially different purchases.
Missing or incompatible values must remain unmatched, not imputed.

**Validation:** Owner unknown; trigger: review estimated-value semantics and
band sensitivity before using a real comparison.

## Calendar quarter is a useful initial period constraint

**Status:** Unverified.

**Assumption:** Cases with an observed publication in the same calendar quarter
are a more useful initial candidate pool than cases from unrelated periods.

**Evidence:** [#54](https://github.com/JoranBergfeld/procurement-automation/issues/54)
requires comparable post-reform periods but does not choose a window.
**Inference:** a quarter is a practical starting window; it does not control
for reform effects, seasonality or other confounding by itself.

**Impact if false:** Comparable cases may be excluded, or cases with different
market conditions may be grouped.

**Validation:** Product owner; trigger: ratification of the matching decision
and review of the first real comparison population.

## Post-reform publication is a candidate filter, not proof of post-reform start

**Status:** Unverified proxy.

**Assumption:** A source record with a retrieved notice published on or after
1 November 2026 may represent a procurement started under the reform. The
earliest retrieved notice is not necessarily the original publication.

**Evidence:** Public notice publication and buyer initiation are different
events, and the assessed sources do not establish agent use. **Inference:**
some candidates may have started before the reform or used agents.

**Impact if false:** The proposed external comparison includes pre-reform or
agent-assisted cases. The reports label those uncertainties; they do not
assert a verified no-agent cohort or an agent-attributable effect.

**Validation:** Owner unknown; trigger: establish original notice/start and
agent-use evidence for cases before treating them as a no-agent comparator.

## Source-level TED reuse terms cover the extracted aggregates

**Status:** Unverified for individual notices.

**Assumption:** The TED legal notice's permission to reuse procurement notices
also covers the retained public references and aggregate fields, subject to
notice-specific exceptions and third-party or personal-data rights.

**Evidence:** The [TED legal notice](https://ted.europa.eu/en/legal-notice)
states that procurement notices may be reused unless otherwise noted. The job
does not determine whether an individual notice has an exception.
**Inference:** the general source terms may be sufficient for the selected
fields; they are not legal approval.

**Impact if false:** A snapshot or report may need restrictions or removal.
Keep snapshots outside this repository and do not treat source availability as
permission to publish every derived field.

**Validation:** Legal or data-rights owner unknown; trigger: before publishing
or operationally reusing the baseline, check applicable notice-specific
exceptions and privacy requirements.

## The agreed-review-method gate is sufficient to admit a comparator

**Status:** Unverified; no review method is agreed, so no record is admitted.

**Assumption:** Once an owner records an agreed method, a record with sourced
no-agent status, a known post-reform initiation date and a review under that
method is comparable enough to contribute to the baseline. The review must
confirm every criterion of the method and name the KPIs judged comparable.

**Evidence:** The code requires the method id and version to match an entry in
`agreedCohortReviewMethods`, which is empty and must cite a `docs/decisions/`
record. It also requires the review to follow the method's agreement and to
confirm each criterion, and it admits a record only for the KPIs it lists.
Tests cover the empty default, partial confirmation, a pre-agreement review, a
version mismatch and a per-KPI exclusion. **Inference:** the baseline's quality
still depends on the method's content and the reviewers' judgement, which the
code cannot verify. The three criteria are a provisional minimum, not an
agreed method.

**Impact if false:** Reviewed records could still include agent-assisted,
pre-reform or non-equivalent cases. The report keeps the residual-confounding
label and source definitions visible.

**Validation:** Owner unknown; trigger: before adding the first method, agree
its criteria, reviewer role and evidence retention outside this repository,
and record the decision.

## Sources

- [Source assessment](../research/issue-149-comparator-sources.md)
- [Estonian evidence strategy](https://github.com/JoranBergfeld/procurement-automation/issues/13)
- [KPI measurement plan](https://github.com/JoranBergfeld/procurement-automation/issues/54)
