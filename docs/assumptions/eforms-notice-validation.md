# eForms notice validation assumptions

Supporting record for [#83](https://github.com/JoranBergfeld/procurement-automation/issues/83). The decision is in [Local eForms notice validation](../decisions/eforms-notice-validation.md); the Wayfinder resolutions [#31](https://github.com/JoranBergfeld/procurement-automation/issues/31) and [#49](https://github.com/JoranBergfeld/procurement-automation/issues/49) remain canonical. Evidence comes from [the eForms publication research](../research/eforms-publication.md) and from tests in `procurement-system/tests/eforms/`. None of these assumptions is a legal or compliance determination.

## 1. SDK 1.16.1 is an acceptable version to validate against

- **Status:** Conditional; unverified.
- **Assumption:** The latest stable patch of the 1.16 line is a version TED accepts and is close enough to what the Estonian register uses.
- **Why it matters:** Rules differ between SDK versions, so a pass against the wrong version predicts nothing.
- **Evidence:** The research lists 1.16.0 as the latest stable release on 2026-12-02; 1.16.1 was published on 2026-12-04. **Inference:** that TED accepts it and that the register's version is compatible.
- **Impact if false:** Local results diverge from TED and register validation; the pin and the generated `CustomizationID` must change and the conformance test must be rerun.
- **Validation owner:** Unknown (TED helpdesk and RTK are the sources, research §8). **Trigger:** before any notice is sent to the register or TED.

## 2. Notice subtype 16 is the right form for the complete synthetic context

- **Status:** Planning assumption.
- **Assumption:** A synthetic above-threshold open procedure for supplies by a local authority uses eForms subtype 16.
- **Evidence:** Subtype 16 is the SDK's contract notice for Directive 2014/24/EU, standard regime; the SDK's `cn_24_*` examples use it. **Inference:** that the register maps this Estonian procedure to the same subtype.
- **Impact if false:** The executed rules are not the applicable ones and results for the fixture context are meaningless.
- **Validation owner:** Unknown (RTK). **Trigger:** receipt of the register's form mapping.

## 3. The applicable subtype for below-threshold simple procurement is unknown

- **Status:** Open; treated as missing applicable rules.
- **Assumption:** None is made. The `simple-unresolved` context validates as inconclusive.
- **Evidence:** Research §7.5 records the question as unresolved.
- **Impact if a subtype is assumed wrongly:** A notice would pass rules that do not apply to it.
- **Validation owner:** Unknown (RTK and the Ministry of Finance). **Trigger:** their answer.

## 4. The encoded RHS figures are correct

- **Status:** Conditional; no legal review.
- **Assumption:** The working translations in research §2.1 state RHS §§ 45(6), 93 and 125 correctly: an explicit threshold or voluntary-transmission marking; open-procedure minimums of 30, 35 or 45 days (15 or 25 with a prior information notice or urgency) from dispatch; simple-procurement minimums of 15 days (supplies, services) or 25 days (works) from submission to the register.
- **Evidence:** The research cites the consolidated text RT I, 03.07.2026, 7. The translations are the researcher's own and the Estonian text is authoritative.
- **Impact if false:** A check passes or fails wrongly. Each check names its provision so it can be corrected in one place.
- **Validation owner:** Unknown (legal review). **Trigger:** before the checks are relied on outside synthetic tests.

## 5. Deciding RHS § 93 only where every listed minimum agrees is sound

- **Status:** Planning assumption.
- **Assumption:** A deadline shorter than every listed minimum breaches § 93 and one at least as long as every listed minimum satisfies it, whatever the contract category; everything between is inconclusive.
- **Why it matters:** The category-to-minimum mapping is not in the research, so encoding one would be invention.
- **Impact if false:** If § 93 contains a minimum outside the listed set, the pass and fail boundaries are wrong.
- **Validation owner:** Unknown (legal review). **Trigger:** as for assumption 4.

## 6. A pass may be reported while the Estonian field matrix is unknown

- **Status:** Conditional; follows the approved NOTICE-001 fixture description.
- **Assumption:** "All required checks" means all encoded, sourced checks of a declared versioned context. The unresolved Estonian field matrix is reported with every result as not checked and does not turn every result inconclusive.
- **Evidence:** `oracle/contracts/NOTICE-001.json` describes the fixture context as "a pinned eForms ruleset and only sourced, explicitly encoded applicable Estonian procedure checks" and says it "does not assert that the unresolved Estonian field matrix is complete".
- **Impact if false:** Every local result should be inconclusive until the matrix is obtained, and no notice could be published on the platform.
- **Validation owner:** Repository owner. **Trigger:** review of this record; receipt of the matrix from RTK or the Ministry of Finance.

## 7. The prepared engine behaves like the SDK's reference toolchain

- **Status:** Partly validated.
- **Evidence:** For the twelve subtype-16 example notices shipped with SDK 1.16.1 the engine reports exactly the failed rule identifiers in the SDK's published reports. **Inference:** that it agrees on other notices, and that TED's Central Validation Service agrees with the SDK reports.
- **Impact if false:** A locally passing notice is rejected by TED, or the reverse.
- **Validation owner:** Unknown. **Trigger:** first comparison with TED's validation service, which this project does not call.

## 8. Maven Central carries the official SDK

- **Status:** Planning assumption.
- **Assumption:** `eu.europa.ted.eforms:eforms-sdk:1.16.1` on Maven Central is the Publications Office's release.
- **Evidence:** The archive's `VERSION` file is checked against the pin and its SHA-256 is locked. During implementation the archive showed the same top-level directories as the GitHub tag archive, and its subtype-16 example reports agree with the engine. The publisher's signature was not verified.
- **Impact if false:** The rules executed are not the official ones.
- **Validation owner:** Unknown. **Trigger:** any change of the pin.

## 9. Build and runtime environment

- **Status:** Planning assumption; partly validated locally.
- **Assumption:** The image build can reach `repo1.maven.org`, and the officer container (0.5 vCPU, 1 GiB) can keep one validation worker of about 345 MB loaded next to the server.
- **Evidence:** The image was built locally and a full notice journey was run inside it with Docker limits of 1 GiB and 0.5 vCPU (server about 100 MB, worker about 345 MB, first validation about 10 seconds). It was not built by the release workflow and not run in Azure Container Apps.
- **Impact if false:** The image build fails, or validation is killed and reports inconclusive (it never reports a pass in that case).
- **Validation owner:** Coordinator of the deployment. **Trigger:** first build and first notice validation in a deployed environment.

## 11. Two successive drafts of one case stand for the two notices of NOTICE-002

- **Status:** Planning assumption.
- **Assumption:** The contract's "separate synthetic unpublished draft" may be a later draft of the same case's notice rather than a notice of another case.
- **Evidence:** The scripted journey already merged for NOTICE-002 does the same. **Inference:** that the contract author accepts this reading.
- **Impact if false:** The unauthorised-approval observations are valid, but the supplier observation covers one case's notice list rather than two separate notices.
- **Validation owner:** Repository owner. **Trigger:** review of the campaign evidence for NOTICE-002.

## 10. Dates generated at validation time are adequate for the synthetic journeys

- **Status:** Planning assumption.
- **Assumption:** Using the validation day as the dispatch date and a deadline 45 days later, in UTC, is acceptable because the platform does not submit the notice anywhere and does not show these dates to suppliers.
- **Impact if false:** A notice published days after validation would carry dates that were not revalidated.
- **Validation owner:** Repository owner. **Trigger:** when deadlines become officer-editable or the notice is sent to a register.
