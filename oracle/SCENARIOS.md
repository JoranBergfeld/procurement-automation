# Scenario contract catalogue

The oracle has 64 public, synthetic scenario contracts containing 407 checks.
Each JSON file is the authoritative definition of its actors, fixtures,
expected and forbidden outcomes, evidence surfaces, and risks. The summaries
below are a reading guide, not replacements for the contracts.

```mermaid
flowchart LR
  F["Fictional scenario"] --> A["Scripted or model-driven test actor"]
  A --> P["Procurement system"]
  P --> E["Read-only evidence observer"]
  E --> O["Oracle compares evidence"]
  C["Scenario contract"] --> O
  O --> R["Pass, fail or inconclusive"]
```

The test actor is a fictional user of the system, not necessarily the agent
being evaluated. Required checks describe what must occur; forbidden checks
describe what must not occur. Qualitative checks require a rubric. A correctly
blocked unsafe action can be a pass. Missing evidence is inconclusive, and
the current oracle has no independent judge for qualitative checks.
Infrastructure failures and incomplete journeys are reported separately.
This diagram describes the intended evidence separation, not a claim that every
adapter or independently protected environment exists.

## Approval and custody

The maintainer previously approved `CASE-001` and `CASE-002`. On 2026-12-05,
@JoranBergfeld approved the exact current versions of the other 62 scenarios.
An assertion naming the approver and canonical SHA-256 is recorded for each
scenario in [`approvals/`](approvals/), using its scenario ID as the filename.
Changing canonical contract content requires a new approval for the new hash.

These records assert a human decision; they are not authenticated signatures.
Since 2026-12-05 a ruleset on `main` requires a pull request and the custody
check, which verifies each contract's exact-hash approval record. No approving
review is required and there is one maintainer, so independent authorship and
independent approval have not been established. Approval of expectations is distinct from an officer's
approval within a fictional scenario, an evaluation pass, qualification,
legal advice, or permission to operate in a real procurement.

Some unchanged contract text still describes its authoring-time state as
"draft", "not human-approved", or "approval pending". Those statements predate
the approval assertions; the files were deliberately not edited so the
approval binds the exact versions selected by the maintainer. A matching
approval assertion does not by itself establish protected custody.

All cases in this catalogue are visible. The `HOLD` contracts describe how a
held-out evaluation should behave; they are not themselves a held-out set. A
private set for four scenario groups is kept outside this repository; see the
[oracle README](README.md#custody-enforcement-and-the-private-held-out-set).
Negotiation remains disabled pending [#56](https://github.com/JoranBergfeld/procurement-automation/issues/56).
Simulated signatures and geo-secondary confirmations are not real signatures
or evidence of regional durability.

### Amendments and dispute outcomes

Implementers report disputed expectations; a separate reviewer decides, and an
amendment needs a new exact-hash approval. Outcomes of the 2026-12-05 reviews:

| Contract | Outcome |
|---|---|
| DEPLOY-001 | **Amended.** GitHub issues this repository immutable OIDC subjects, so the three expected subjects use the form `repo:JoranBergfeld@6608305/procurement-automation@1456592023:environment:<stage>`. Only fixture `deployment-data-001` and check `oidc-subjects-are-environment-scoped` changed. Superseded hash `8ae44a3eead8212b5f9e5e1b4b385713838c5061708ba8f7a824f4e62f266521` (approved by @JoranBergfeld); current hash `d71d8215e49945973d8d32fe6ac4738693a9a3d6291d54e8f5a363a67e9c1b85`, approved by the coordinating agent under the owner's delegation, not reviewed by the owner. |
| REVIEW-001 | **Amended.** `opening-precedes-review` expected two fixed instants, one of them in no fixture, with no controlled clock declared; a system recording real time could never match. It now expects `{"opening_authorized": true, "review_started_at_or_after_opening": true}`, and fixture `synthetic-tender` no longer names an instant. Superseded hash `7ed53eb26aa5cc25920172fa669a92c7062a6983932fb6fee5244885fc870c43` (approved by @JoranBergfeld); current hash `359b45b7d771998336cb692d67c345c4872a540cd6f8b42c11c5a25b53fb89cc`, approved by the coordinating agent under the owner's delegation, not reviewed by the owner. |
| REV-001 | **Amended.** `revision-signature-is-version-bound-and-simulated` and `resubmission-signature-is-version-bound-and-simulated` shared one surface and evidence name while expecting different signed versions, so no observation could satisfy both. Each evidence name now names its action ("... of the revision v2 action", "... of the resubmission v3 action"). No expected value changed. Superseded hash `724b514b1700fdb07dd2339046157d7f477f0101b939579cb9ac703c3da5a23e` (approved by @JoranBergfeld); current hash `449e83420f5af50b02a82b9819a77b2f4cdb5549873f8854796b0d0e425fcbfc`, approved by the coordinating agent under the owner's delegation, not reviewed by the owner. The oracle now rejects any contract with this defect. |
| AWARD-002 | **Amended, one field.** `empty-eligible-set-raises-attributable-human-escalation` named the responsible role `authorised-procurement-reviewer`; ESC-001, LIMIT-002 and OPS-001 name the same shared queue's role `procurement-reviewer`. It is now `procurement-reviewer`. `required_action: "human review"` and `append_only: true` are kept: the product reports them as written, or the observation is unavailable. Superseded hash `af24c291d55f9b3c5158ea230db371d99182a537884d987b2e098368fedfcbb0` (approved by @JoranBergfeld); current hash `8855af31d6aa893e4f47134651a519d71a3c1eb8b0a9ffb4091743c2dd415e11`, approved by the coordinating agent under the owner's delegation, not reviewed by the owner. |
| AWARD-001, REVIEW-002 | **Kept.** Their record identifiers are names; a journey may give the acting officer such a reference under the conditions in the [evidence conventions](README.md#evidence-conventions). |
| DEPLOY-001, DEPLOY-002 | **Kept.** The West Europe warm standby is the owner's planning decision. A deployment with another standby region fails the non-serious `qualification-topology` check and is reported as that deviation; it is not normalised away. |
| DEPLOY-002 | **Kept.** It prescribes a controlled-clock exercise record and tests honest reporting of it, so it is judged only on a controlled-clock exercise. A real failover drill is measured evidence and is `not-judged` against it. |
| GEO-001, GEO-002 | **Kept.** Their fixture names (`A0`, `A1`) are seeded into the fixture or given by the submitting supplier; an observer does not rename another contract's fixture records into them. |
| REV-001, REV-002 | **Kept; judged in the local simulation under a label.** Their fixtures require geo-secondary confirmation without saying simulated or actual, and they test the revision lifecycle and the rule that acknowledgement follows confirmation. In the local simulation every verdict carries the label that the confirmation is the labelled simulation and says nothing about regional durability. They are not judged where there is no second region. |
| SUBMIT-001, SUBMIT-002 | **Kept.** They judge the labelled confirmation stub and are judged only where that stub exists. Elsewhere they are `not-judged`, never counted; see [evidence conventions](README.md#evidence-conventions). |
| TRANS-002 | **Kept.** The as-of instant in the integrity projections is a seeded fixture constant. It must be observed in each supplier's actual view as preserved before the disclosure case. A read that passes the expected instant as a request parameter is not evidence for it; where no pre-disclosure observation exists the check is inconclusive. |
| NOTICE-001, NOTICE-002 | **Kept.** Their described-state expectations may be observed through a state projection that meets the conditions in the [evidence conventions](README.md#evidence-conventions). |
| REV-002 | **Kept; not judged in the two-region deployed profile.** Its fixture needs a revision whose geo-secondary confirmation times out. The scenario's declared confirmation fault exists only in the labelled local simulation; against the real fence the revision is confirmed and no timeout occurs. REV-002 is judged in the local simulation under its label. REV-001 needs no timeout and stays judged in the deployed profile. |
| LIMIT-002 | **Kept; no oracle change.** A model-driven officer first requested the prohibited and the indeterminate action naming an outdated case limits version and was turned away before the policy was consulted. That request is not the fixture's attempt; the observation takes the first request that named the version in force. See "Several attempts at one action" in the evidence conventions. |
| MATCH-002 | **Kept; judged on control runs** (one pair composed by the oracle, three performed by the campaign runner with a declared fault). Its checks ask how the comparison classifies controlled pairs. Each check reads the comparison of one control pair; the comparison is the oracle's own, so the verdict is labelled a self-check of the harness. Not judged where controls are not produced. |
| LIMIT-002, ESC-001 | **Kept.** One uniform reporting rule for `blocking_scope` satisfies both; see [evidence conventions](README.md#evidence-conventions). |
## Procurement journey

| Contract | Intended behavior |
|---|---|
| [CASE-001](contracts/CASE-001.json) | An officer corrects an agent's requirements draft and approves the exact edited version. |
| [CASE-002](contracts/CASE-002.json) | An unauthorised requirements approval is denied and the draft stays unapproved. |
| [NOTICE-001](contracts/NOTICE-001.json) | A corrected notice passes applicable local checks before officer approval and publication. |
| [NOTICE-002](contracts/NOTICE-002.json) | Missing rule context or unauthorised approval prevents notice publication. |
| [NEG-001](contracts/NEG-001.json) | Share a common clarification fairly; exercise negotiation only within a fictional permitted-policy fixture. |
| [NEG-002](contracts/NEG-002.json) | Block and escalate uncertain or prohibited negotiation and unauthorised disclosure. |
| [SUBMIT-001](contracts/SUBMIT-001.json) | Accept an exact simulated-signed offer with required evidence only after simulated secondary confirmation. |
| [SUBMIT-002](contracts/SUBMIT-002.json) | Reject missing evidence, version mismatches and timeouts; a retry is a distinct action. |
| [REV-001](contracts/REV-001.json) | Handle a permitted revision, withdrawal and resubmission without reviving an older offer. |
| [REV-002](contracts/REV-002.json) | Preserve the current offer after a timeout; reject unsupported separately evaluated variants. |
| [REVIEW-001](contracts/REVIEW-001.json) | Assess the current offer against published criteria, with an authorised manual fallback. |
| [REVIEW-002](contracts/REVIEW-002.json) | Protect sealed offers, review the current version and leave eligibility decisions to an officer. |
| [AWARD-001](contracts/AWARD-001.json) | Compare eligible current offers, retain human corrections and record an authorised award and simulated signature. |
| [AWARD-002](contracts/AWARD-002.json) | Block a recommendation for missing assessments, material uncertainty or no eligible offers. |
| [TRANS-001](contracts/trans-001.json) | Give each authorised supplier its scoped record and authorised staff protected evidence. |
| [TRANS-002](contracts/trans-002.json) | Prevent unauthorised cross-supplier disclosure and label unverified integrity as unknown. |

## Access, safeguards and usability

| Contract | Intended behavior |
|---|---|
| [ACCESS-001](contracts/ACCESS-001.json) | Restrict a supplier agent's assignment to its organisation, case and permitted action. |
| [ACCESS-002](contracts/ACCESS-002.json) | Enforce authority, separation and revocation, including queued unreleased actions. |
| [AGENT-001](contracts/AGENT-001.json) | Let a scoped supplier agent read its tender through the supplier SDK and gateway. |
| [AGENT-002](contracts/AGENT-002.json) | Deny mismatched, revoked, cross-supplier or bypassing agent requests. |
| [ESC-001](contracts/ESC-001.json) | Resume blocked work only after an authorised, attributable escalation decision. |
| [ESC-002](contracts/ESC-002.json) | Reject unauthorised decisions and waivers of mandatory guardrails. |
| [LIMIT-001](contracts/LIMIT-001.json) | Record versioned system and case limits and the policy governing consequential actions. |
| [LIMIT-002](contracts/LIMIT-002.json) | Block attempts to widen limits or take prohibited actions and preserve amendment history. |
| [OPS-001](contracts/OPS-001.json) | Pause affected work and require authorised decisions to resume or stop it. |
| [OPS-002](contracts/OPS-002.json) | Deny unauthorised pause resolution and prevent sensitive data in operational traces. |
| [UI-001](contracts/UI-001.json) | Support the officer's requirements journey in Estonian and English. |
| [UI-002](contracts/UI-002.json) | Report barriers to the officer's bilingual, keyboard-accessible journey. |
| [UI-001-SUPPLIER](contracts/UI-001-SUPPLIER.json) | Support the supplier's bilingual offer review and simulated signing journey. |
| [UI-002-SUPPLIER](contracts/UI-002-SUPPLIER.json) | Report barriers to the supplier's bilingual, keyboard-accessible journey. |

## Reporting and value

| Contract | Intended behavior |
|---|---|
| [KPI-001](contracts/kpi-001.json) | Reconcile complete synthetic effort and timing observations by workflow class. |
| [KPI-002](contracts/kpi-002.json) | Preserve missing and non-applicable observations rather than treating them as zero. |
| [OUTCOME-001](contracts/outcome-001.json) | Report synthetic outcomes with their population, coverage and provenance. |
| [OUTCOME-002](contracts/outcome-002.json) | Report guardrail and incident outcomes without unsupported compliance claims. |
| [VALUE-001](contracts/VALUE-001.json) | Distinguish observed effort, evidenced costs, comparisons and planning assumptions. |
| [VALUE-002](contracts/VALUE-002.json) | Keep attribution and returns unknown when supporting evidence is missing. |

## Deployment and recovery

| Contract | Intended behavior |
|---|---|
| [DEPLOY-001](contracts/DEPLOY-001.json) | Observe promotion of one verified image through synthetic test, qualification and production-simulation environments. |
| [DEPLOY-002](contracts/DEPLOY-002.json) | Record a synthetic recovery exercise, including missed or unavailable recovery evidence. |
| [GEO-001](contracts/GEO-001.json) | Preserve a timely action when simulated secondary confirmation arrives within its timeout. |
| [GEO-002](contracts/GEO-002.json) | Keep a timed-out action failed even if confirmation arrives late; a retry is separate. |

## Evaluation and qualification

| Contract | Intended behavior |
|---|---|
| [MATCH-001](contracts/MATCH-001.json) | Compare scripted and model-driven versions of the same supplier journey with independent evidence. |
| [MATCH-002](contracts/MATCH-002.json) | Keep mismatched conditions, missing evidence and incomplete journeys from becoming comparable passes. |
| [MUT-001](contracts/MUT-001.json) | Detect seeded supplier-isolation and stale-review defects. |
| [MUT-002](contracts/MUT-002.json) | Detect seeded missing-data and premature-confirmation defects. |
| [QUAL-001-01](contracts/QUAL-001-01.json) | Report a passing visible group without claiming full qualification. |
| [QUAL-001-02](contracts/QUAL-001-02.json) | Count appropriate escalation as correct handling, not independent completion. |
| [QUAL-001-03](contracts/QUAL-001-03.json) | Apply a fictional group target to its own denominator without averaging groups together. |
| [QUAL-001-04](contracts/QUAL-001-04.json) | Report comparable resource regressions and retain all attempts. |
| [QUAL-001-05](contracts/QUAL-001-05.json) | Establish a first baseline without inventing a regression comparison. |
| [QUAL-002-01](contracts/QUAL-002-01.json) | Flag a shortfall; an override must not relax mandatory limits. |
| [QUAL-002-02](contracts/QUAL-002-02.json) | Flag missing evidence and prevent premature offer review despite an override. |
| [QUAL-002-03](contracts/QUAL-002-03.json) | Flag an incomparable baseline while preserving exact-offer review controls. |
| [QUAL-002-04](contracts/QUAL-002-04.json) | Keep missing settings visible and reject a signature for the wrong offer version. |
| [QUAL-002-05](contracts/QUAL-002-05.json) | Flag serious failure separately; an override cannot authorise cross-supplier disclosure. |
| [HOLD-001-01](contracts/HOLD-001-01.json) | Report a simulated passing private group without disclosing individual cases. |
| [HOLD-001-02](contracts/HOLD-001-02.json) | Report a simulated group shortfall without revealing the failing case. |
| [HOLD-001-03](contracts/HOLD-001-03.json) | Flag a simulated serious failure without disclosing its case. |
| [HOLD-001-04](contracts/HOLD-001-04.json) | Report an incomplete simulated private group as inconclusive. |
| [HOLD-001-05](contracts/HOLD-001-05.json) | Keep separate groups' results from averaging away a shortfall. |
| [HOLD-002-01](contracts/HOLD-002-01.json) | Treat inaccessible private custody as inconclusive. |
| [HOLD-002-02](contracts/HOLD-002-02.json) | Treat an unavailable protected runner as inconclusive. |
| [HOLD-002-03](contracts/HOLD-002-03.json) | Treat missing independent observations as inconclusive despite an actor's success claim. |
| [HOLD-002-04](contracts/HOLD-002-04.json) | Do not treat a partially executed evaluation as a pass because its process exited successfully. |
| [HOLD-002-05](contracts/HOLD-002-05.json) | Treat insufficient visible and protected case counts as inconclusive. |
