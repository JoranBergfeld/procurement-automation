# Qualification report: protected oracle results

Assumptions behind accepting the oracle's held-out report in the advisory qualification report. Decision record: [Qualification report: protected oracle results](../decisions/qualification-protected-results.md).

## 1. The submitted document is the one the held-out workflow published

- **Status:** conditional; not verified by the system.
- **Assumption:** the `held-out-report/v1` document posted by the assurance owner is the unmodified artifact of a held-out workflow run on `main`.
- **Evidence:** the workflow uploads the report as an artifact and requests a build-provenance attestation for it.
- **Uncertainty:** the endpoint checks the document's shape only. Identities are mock cookies, and the attestation is not checked.
- **Impact if false:** a report could show outcomes that no protected run produced. The report labels the provenance as unverified for that reason.
- **Validation owner:** repository owner. **Trigger:** before any report is used outside the synthetic first iteration.

## 2. Group-level results are enough for the product owner's decision

- **Status:** planning assumption.
- **Assumption:** counts, outcomes and reasons per scenario group, without case detail, let a product owner decide whether to accept, reject or investigate.
- **Evidence:** the approved HOLD-001 contracts require aggregate-only disclosure; the qualification decision in issue [#27](https://github.com/JoranBergfeld/procurement-automation/issues/27) treats results as advisory.
- **Impact if false:** the owner needs access to protected evidence in the private registry, which requires a deliberate role assignment.
- **Validation owner:** repository owner. **Trigger:** the first flagged or inconclusive result the owner reviews.

## 3. A missing cost measurement should flag rather than pass

- **Status:** planning assumption.
- **Assumption:** reporting an unmeasured cost as a flag for review is preferable to treating it as zero or ignoring it.
- **Evidence:** issue #27 says missing evidence is flagged, and the QUAL contracts say a missing measurement is missing, never zero.
- **Impact if false:** every otherwise passing group carries a flag that the owner has to dismiss each time.
- **Validation owner:** Unknown. **Trigger:** when approved agent-specific time and cost limits exist.
