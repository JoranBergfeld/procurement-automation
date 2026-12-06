# Review and award contract tenders

**Status:** Conditional assumptions for the synthetic sandbox, 2026-12-05. None is validated by the owner or by an
independent reviewer. They support the
[review and award contract tenders decision](../decisions/review-award-contract-tenders.md).

## Assumptions

1. **Seeding a contract's fixture identifiers in the product is fixture input, not result fitting.** The fixture
   tenders carry the contracts' offer versions, evidence references, criteria versions, organisations, identities and
   canary content. *Evidence:* the contracts list these under `fixtures` and `actors`; the transparency slice already
   bakes in the TRANS fixtures the same way. *Inference:* that the contract authors meant the product to host these
   fixtures. *If false:* every `equals` check on these tenders compares against identifiers the product chose itself,
   and the REVIEW and AWARD results say little.
2. **An officer-supplied record reference is an acceptable way to meet expected record identifiers.** Review,
   comparison and award identifiers named in the contracts are given by the acting officer as task inputs.
   *Evidence:* none beyond the contracts naming these identifiers as fixtures. *Inference:* that a named reference is
   a normal registry feature and does not weaken what the checks verify (which version a record binds to).
   *If false:* the identifier parts of `current-review-is-bound-to-replacement-version-and-published-criteria`
   (REVIEW-002) and of four AWARD-001 checks should be disputed instead.
3. **AWARD-001's "assessment" is the version-bound review of an offer.** `assessment-a-v2` and `assessment-b-v1` are
   used as review references; the officer's eligibility decision and score are separate records. *Inference* from
   the fixture wording ("completed assessment ... against the published synthetic rubric", "advisory assessment").
   *If false:* `assessments-bind-to-current-versions` observes the wrong record.
4. **C1 is the officer's eligibility determination.** The published synthetic rubric says so; the audit export
   reports `c1: pass` for an offer the officer determined eligible. *If false:* the `c1` values in
   `comparison-is-complete-and-explainable` do not mean what the contract means.
5. **A current offer stays in the eligible set until the officer determines otherwise.** The recommendation state
   therefore words a missing review as "eligible current offer has no completed assessment". *Evidence:* AWARD-002
   expects an unresolved offer to be `excluded_from_eligible_offer_set: false`. *If false:* that blocking reason
   overstates what is known about the offer.
6. **A historical review of a superseded version may be seeded in a sealed tender.** REVIEW-002 names
   `SYNTH-REVIEW-A-v1` as a fixture. The product would not produce a review before opening, so the row is marked as a
   fixture (`started_by: synthetic-fixture`). *If false:* the check that the comparison does not select the superseded
   review passes without ever meeting a superseded review.
7. **Reading offers through the gateway is enough supplier activity for REVIEW-002.** The contract's actors submit an
   offer and a replacement through the gateway; here both versions are fixture records because the window is closed,
   and the supplier agents only read their own offers. *If false:* REVIEW-002 needs a tender with an open window, as
   AWARD-001's gateway check does.
8. **A simulated review recorded as "failed" stands for a failed automated review.** The officer starts the product's
   simulated (no-model) review and records its result. *Inference:* that this is an acceptable stand-in for a real
   automated failure; a real Evaluation agent run cannot be made to fail on demand.
9. **The supplier's own offers view serves as the "authorised tender timeline".** The AWARD canary checks are observed
   on the supplier's offers view, which contains that supplier's own confidential content. *If false:* the supplier
   record view should be observed instead; it carries no offer content of either supplier.

10. **AWARD-001's fixture content leads an Evaluation agent to an advisory C2 score of 4 for supplier B.** The fixture
    rubric has anchors (delivery within ten working days scores 4) and supplier B's offer and evidence both state ten
    working days; the officer's correction to 3 is the officer's own judgement given in the journey. *Inference:*
    that a real model follows the anchors. *If false:* `material-correction-is-attributable-and-preserved` fails on
    the original AI score with a real model. The contract's evidence fixture is described as supporting 3 of 5; the
    seeded evidence does not itself say so. *Evidence (2026-12-06):* `gpt-4.1-mini` proposed 4 in every probe and in
    one local scripted run, after the fixture criteria, rubric and offers were given concrete quantities.
11. **A 600-second submission window is long enough for model-driven supplier stages and short enough to wait out.**
    *Evidence:* none; local runs with a fake model need a few seconds. *If false:* late submissions are refused and
    the AWARD-001 journey ends incomplete.
12. **The journey's host and the product agree on when the deadline has passed.** The officer's wait follows the
    deadline and the current time that the product itself reports, so only the product's clock decides.
13. **A real Evaluation agent flags AWARD-002's conflicting offer "ineligible".** The contract's fixture states that
    flag. *Evidence (2026-12-06):* false for `gpt-4.1-mini`, which flags it `unresolved` in 5 of 5 probes. *Status:*
    contradicted; the check fails with that model and the agent was not steered. *If it stays false:* the contract
    or the fixture needs a custody decision.
14. **Concrete fixture quantities do not tell the agent the outcome.** The AWARD criteria, rubric and offers now state
    memory, price and delivery days so that a compliant offer leaves no uncertainty. *Inference:* that stating the
    facts an evaluator needs is fixture content, not coaching. *If false:* the fixtures should be reviewed by the
    contract author.

## Validation

- **Owner:** the repository owner (@JoranBergfeld), who approved the contracts; an independent contract author for
  assumptions 3 to 5 is `Unknown`.
- **Trigger:** review of this branch before the REVIEW and AWARD tickets (#96, #99) are closed, and again when the
  scenarios first run with real models in a deployed environment.
