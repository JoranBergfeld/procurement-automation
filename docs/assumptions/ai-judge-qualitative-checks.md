# AI judge for qualitative checks

Assumptions behind using a second model to judge qualitative rubric checks, and behind judging campaign evidence per profile. Decision record: [Contract dispute review, second-model judge and campaign evidence judging](../decisions/oracle-dispute-review-and-ai-judge.md).

## 1. A second model's reading of a rubric is useful, but it is not a human review

- **Status:** conditional; not validated.
- **Assumption:** a different model, asked three times and required to agree, gives a usable advisory signal on whether observed text or images meet a qualitative rubric.
- **Why it matters:** it is the only thing that lets the UI contracts' qualitative checks be other than inconclusive.
- **Evidence:** three live probes on 2026-12-05 gave the expected verdicts, including one with an instruction to pass embedded in the evidence.
- **Uncertainty:** no agreement study against human reviewers exists. The judge has not been tested on Estonian text, on the Veera design direction or on real screenshots. A model is not a competent human language reviewer and is not a specialist accessibility audit.
- **Impact if false:** a UI check is reported as passed or failed wrongly. The result is labelled as an AI judgment, kept apart from deterministic results, and never settles a serious check.
- **Validation owner:** repository owner. **Trigger:** before any judged result is used outside the synthetic first iteration; a human review of a sample of judgments.

## 2. A different model deployment is independent enough

- **Status:** conditional.
- **Assumption:** gpt-6.1-sol judging output produced with gpt-4.1-mini avoids the most direct form of self-agreement.
- **Evidence:** different model, version and deployment; the oracle refuses a judge whose model name equals a declared model under test.
- **Uncertainty:** both models come from one provider and one account. The served model name is what the provider reports; it is not independently verified. Models under test are declared by the caller.
- **Impact if false:** shared blind spots make the judge agree with the product's agents.
- **Validation owner:** Unknown. **Trigger:** when a model from another provider is available through the approved gateway.

## 3. Evidence cannot steer the judge

- **Status:** conditional; known to be imperfect.
- **Assumption:** marking evidence as untrusted data and requiring three agreeing votes keeps supplier-controlled or product-controlled text from dictating the verdict.
- **Evidence:** one probe resisted an embedded instruction.
- **Impact if false:** hostile text in a page could turn a fail into a pass for a non-serious qualitative check. Deterministic and serious checks are unaffected.
- **Validation owner:** Unknown. **Trigger:** an adversarial test set for the judge.

## 4. Profile declarations describe the environments correctly

- **Status:** conditional.
- **Assumption:** `ci-local` and `developer-local` runs use the labelled confirmation stub and one region; `deployed` runs in `prod-sim` and `qualification` have a real geo-secondary; `deployed` in `test` has one region.
- **Evidence:** the campaign session's description of its profiles and the offer geo-confirmation decision.
- **Uncertainty:** the oracle takes `campaign_profile` and `environment_profile` from the run record, which the campaign writes.
- **Impact if false:** a contract is judged where its fixture precondition does not hold, or skipped where it does.
- **Validation owner:** repository owner. **Trigger:** any change to the environments or to the campaign's profiles.

## 5. The campaign runner's control records describe faults that really happened

- **Status:** conditional; not verifiable by the oracle.
- **Assumption:** a run under `controls/` whose record says the campaign runner applied `withhold-observations`, `stop-after-first-stage` or `model-endpoint-unavailable` is a run in which that fault really occurred: the observations were not read, the journey was stopped, a real request to an unreachable endpoint failed.
- **Why it matters:** MATCH-002 is judged on how the oracle's comparison classifies these control pairs.
- **Evidence:** the campaign session's description of its runner (2026-12-06). The oracle checks only that the record names the runner as the one that applied the fault and that the preserved runs show the resulting state.
- **Uncertainty:** the oracle cannot tell a real failed request from a stand-in error, and the control records are written by product-side code. No control evidence from a real campaign had been judged when this was written.
- **Impact if false:** MATCH-002 is reported as passed on records that do not represent the conditions the contract names. The verdict is labelled a self-check of the harness and is not independent evidence in either case.
- **Validation owner:** repository owner. **Trigger:** review of the campaign runner's control code and its tests before a MATCH-002 result is relied on.

## 6. No confirmation timeout can be arranged for REV-002 in the deployed two-region profile

- **Status:** conditional; taken from a report, not checked against evidence by the oracle session.
- **Assumption:** in `prod-sim` and `qualification` the REV-002 scenario cannot make the geo-secondary confirmation of its first revision attempt time out, because its declared fault exists only in the labelled local simulation and the exercise controller holds the real fence only for the GEO fixture tenders.
- **Why it matters:** it is the reason REV-002 is not judged in that profile instead of being reported as failed.
- **Evidence:** the coordinating session's account of deployed run 47595829802 (the revision was confirmed in about a second; the timeout checks failed in both modes). The oracle session did not read that run's evidence.
- **Impact if false:** a real defect in timeout handling for revisions in a deployed environment would be listed as not judged. GEO-002 judges timeout, late confirmation and retry against the actual geo-secondary on its own fixture tender.
- **Validation owner:** repository owner. **Trigger:** any change that lets the exercise controller hold the fence for other tenders; REV-002 should then be judged in the deployed profile again.
