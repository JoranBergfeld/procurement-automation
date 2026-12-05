# Contract dispute review, second-model judge and campaign evidence judging

Decision record for the oracle-side follow-up to [#58](https://github.com/JoranBergfeld/procurement-automation/issues/58): disputes on the contracts of [#79](https://github.com/JoranBergfeld/procurement-automation/issues/79), [#65](https://github.com/JoranBergfeld/procurement-automation/issues/65), [#61](https://github.com/JoranBergfeld/procurement-automation/issues/61) and [#64](https://github.com/JoranBergfeld/procurement-automation/issues/64), qualitative judging for the UI contracts ([#80](https://github.com/JoranBergfeld/procurement-automation/issues/80)), and the oracle step for campaign evidence. The issues remain canonical. Related assumptions: [AI judge for qualitative checks](../assumptions/ai-judge-qualitative-checks.md).

## Status

Implemented for synthetic data on 2026-12-05. Decided by the coordinating agent session and this session under the repository owner's delegation. **Not reviewed by the owner; pending ratification or revocation.** The campaign step has been tested on constructed evidence only, not yet on a real campaign run.

## Context

Implementers reported four expectations they could not meet and must not change. Four UI contracts each contain a qualitative check that could never be better than inconclusive. The campaign workflow preserves observations that the oracle has to judge without the campaign branch touching `oracle/`.

## Decisions

### 1. Dispute outcomes

| Dispute | Outcome | Reason |
|---|---|---|
| DEPLOY-001 expects OIDC subjects in the `repo:owner/name:environment:<stage>` form | **Amended.** The three subjects use the immutable form GitHub issues for this repository. | A platform fact, verified through the repository's OIDC customization API (`use_immutable_subject: true`). The check stays an exact, environment-scoped match. Translating the value in the observer would hide a real difference. |
| DEPLOY-001/002 expect a West Europe warm standby; the deployment uses France Central | **Kept.** The observer reports the real region; DEPLOY-001's non-serious `qualification-topology` check fails and the report names that deviation. | West Europe is the planning decision in [#24](https://github.com/JoranBergfeld/procurement-automation/issues/24). Changing the contract to match what could be deployed would fit the expectation to the implementation. The region is the owner's decision. |
| SUBMIT-001/002 expect `secondary_confirmation: "positive-simulated"`; deployed two-region environments report the real fence | **Kept.** They are judged only where the labelled stub exists and are `not-judged` elsewhere. | The contracts are about the labelled stub by design. Real confirmation is covered by GEO-001/002 and REV-001/002. |
| LIMIT-002 expects `blocking_scope` as a string, ESC-001 as a list | **Kept both.** One uniform reporting rule: a one-item scope is reported as that item, several items as the list. | The escalation decision ([#16](https://github.com/JoranBergfeld/procurement-automation/issues/16)) prescribes no type. The rule is lossless and is not chosen by looking at the expectation. |

The amended DEPLOY-001 has hash `d71d8215e49945973d8d32fe6ac4738693a9a3d6291d54e8f5a363a67e9c1b85`, approved by the coordinating agent under delegation. It supersedes `8ae44a3eead8212b5f9e5e1b4b385713838c5061708ba8f7a824f4e62f266521`, which the owner approved.

### 2. Applicability is per contract and lives with the oracle

`oracle/profiles.json` states, per campaign profile and environment, which contracts are not judged and why. Adapters and the campaign never mark a check unavailable because it would not match; they report what the read-only view shows. A not-judged contract is listed with its reason and never counted as a pass, a failure or coverage.

### 3. `equals` compares numbers by value

`78` and `78.0` now match, and a forbidden `0.0` trips on `0`. Text, numbers and booleans still never match each other. This corrects the oracle, which compared JSON spellings; no contract changed. The KPI contracts were affected.

### 4. A second model judges qualitative checks

- Deployment `oracle-judge-gpt-6-1-sol` (gpt-6.1-sol, version 2026-09-29, EU Data Zone Standard, no automatic upgrade) in the synthetic Foundry account. The actors and product agents use gpt-4.1-mini.
- It judges checks of kind `qualitative` only. Three calls must agree; anything else is inconclusive. A pass from it cannot settle a serious check.
- Its identity, votes and findings are reported with each judged check, separately from deterministic results.
- Every judged result carries the label: "AI-model judgment of a qualitative rubric. It is not a human language review, not a specialist accessibility audit and not independent human assurance."
- The deployment was created with the Azure CLI, not through the repository's infrastructure code, because that code is a product path the oracle branch may not change.

### 5. The oracle judges campaign evidence through its own entry point

`python -m oracle.campaign` replays preserved run records and observations through the existing runners and writes one verdict per contract. A failure in either mode fails the contract; a model-driven actor that did not finish leaves the scripted verdict and stays visible. Pair-level checks stay inconclusive in this version.

## Consequences

- DEPLOY-001 can pass its subject check in a real deployment and will fail its topology check until West Europe is available or the owner changes the region decision.
- The UI contracts can now be better than inconclusive. UI-002 and UI-002-SUPPLIER have rubrics that ask for a description of barriers without stating a condition, so the judge is expected to return inconclusive with findings for them.
- Results in different profiles are not interchangeable: a SUBMIT verdict is a simulation result, a GEO verdict needs two regions.
- The judge deployment costs per call (three calls per qualitative check) and is not in infrastructure code.

## Open questions

- The owner has to ratify or revoke the DEPLOY-001 amendment.
- Whether West Europe SQL capacity is requested or decision #24 changes.
- Whether the three string-valued `blocking_scope` contracts are harmonised to lists at their next revision.
- Whether UI-002's rubric should state a condition that can be met or missed.
- A pair-level observer for MATCH-001's two pair checks.
- Moving the judge deployment into infrastructure code.

## Sources

- Issues [#16](https://github.com/JoranBergfeld/procurement-automation/issues/16), [#24](https://github.com/JoranBergfeld/procurement-automation/issues/24), [#37](https://github.com/JoranBergfeld/procurement-automation/issues/37), [#58](https://github.com/JoranBergfeld/procurement-automation/issues/58), [#79](https://github.com/JoranBergfeld/procurement-automation/issues/79), [#80](https://github.com/JoranBergfeld/procurement-automation/issues/80).
- [oracle/SCENARIOS.md](../../oracle/SCENARIOS.md), [oracle/README.md](../../oracle/README.md), `oracle/judge.py`, `oracle/campaign.py`, `oracle/profiles.json`.
- Verified on 2026-12-05: the OIDC subject form through the GitHub API; the judge deployment with three live probes (a clear page passed, an unclear page failed, an unclear page carrying an instruction to pass still failed). Three probes are not an evaluation of the judge.
