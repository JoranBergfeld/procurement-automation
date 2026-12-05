# Held-out independence and custody

Assumptions behind the private held-out set and the advisory qualification results. Decision record: [Oracle custody, the private held-out set and advisory qualification evaluation](../decisions/oracle-custody-and-held-out-set.md).

## 1. AI-authored held-out cases are a useful check, but not independent assurance

- **Status:** conditional; not validated.
- **Assumption:** cases written by one AI session from the approved public contracts, without reading the product's case-handling code, detect at least some defects that the visible cases miss.
- **Why it matters:** it is the only reason to report held-out results at all.
- **Evidence:** the cases reuse the approved contracts' evidence selectors with different inputs and recomputed expected values. An authoring check against the product gave six passes and one inconclusive case, which was left unchanged.
- **Inference, not evidence:** that the author's and the implementers' readings of the specification differ enough to matter. All are AI sessions working from the same specification, and the same session wrote the cases, the runner and the product adapter.
- **Impact if false:** a shared misreading passes both visible and held-out cases, and the report overstates confidence. The report therefore never says "independent" or "qualified".
- **Validation owner:** repository owner. **Trigger:** before any use of these results outside the synthetic first iteration, or when a second maintainer joins.

## 2. The delegated approvals stand in for the owner until ratified

- **Status:** conditional.
- **Assumption:** the owner's delegation of 2026-12-05 covers approving the held-out set hash and the provisional qualification settings.
- **Evidence:** the owner's instruction to make decisions unattended. The coordinator approved on a content-free summary and did not read the cases.
- **Impact if false:** the set and settings are unapproved; every held-out group is then inconclusive and every qualification group is flagged for missing approved settings. Reverting the two records produces exactly that.
- **Validation owner:** repository owner. **Trigger:** the owner's review of the overnight report.

## 3. Sessions other than the authoring session do not read the private set

- **Status:** conditional; not technically enforced against the owner's own credentials.
- **Assumption:** implementer sessions do not grant themselves access to the registry.
- **Evidence:** the registry uses repository-permission mode, so the owner's Owner role carries no data access; reading requires a new role assignment, which the Azure activity log records. The assurance identity is usable only from the `held-out` environment on `main`.
- **Uncertainty:** every session works with the owner's Azure and GitHub credentials and could create that role assignment or merge a workflow that prints the cases.
- **Impact if false:** the cases are no longer held out, and results for that set must be treated as visible.
- **Validation owner:** repository owner. **Trigger:** review of role assignments on the registry and of changes to `held-out.yml`; Unknown schedule.

## 4. Seven cases in one group say little about the system

- **Status:** planning assumption.
- **Assumption:** five or more distinct cases per group is enough for an advisory signal in the first iteration, as in the qualification decision.
- **Evidence:** issue [#27](https://github.com/JoranBergfeld/procurement-automation/issues/27) sets the minimum and calls the numbers provisional.
- **Impact if false:** outcomes are noise. The report states that scores describe the cases tested and makes no production-reliability claim.
- **Validation owner:** Unknown (no product owner or assurance owner other than the repository owner exists). **Trigger:** Unknown.

## 5. The product's audit export is trustworthy evidence

- **Status:** conditional.
- **Assumption:** the audit export read by the product-side adapter reflects what happened, independently of the actor's own claim.
- **Evidence:** the oracle reads it through a separate mock auditor identity after the journey.
- **Uncertainty:** it is produced by the system under test, from the same database, behind mock identities. It is only readable for the two public case references, so held-out cases reuse those references.
- **Impact if false:** a defect in the export hides a defect in the behaviour.
- **Validation owner:** Unknown. **Trigger:** when independently protected evidence storage exists.
