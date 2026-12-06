# Agent autonomy and meaningful oversight

**Status:** assumed in lieu of legal/operational review — not approval.
Unvalidated; supports the [agent autonomy decision](../decisions/agent-autonomy.md).

## Assumption

For planning and continued synthetic implementation, assume an authorised
person's review of the exact L2 proposal provides meaningful oversight when
that person has sufficient context, competence, authority and time to
understand, challenge, reject or correct the proposal and interrupt the
workflow. This assumes those capabilities will be available in the intended
use; it does not establish that they are available today or that any legal
oversight requirement is met. An exact-hash approval and an L2 label alone do
not demonstrate meaningful oversight.

## Evidence and uncertainty

The synthetic runtime requires a human decision before applying its proposals,
and rechecks policy and pause controls. This establishes a software gate, not
that a qualified reviewer understands the output, has enough time, can contest
it, or meets any applicable legal oversight duty. Real identity, training,
staffing, intended purpose and the applicable AI Act classification remain
unverified. See the [classification assumption](ai-act-classification.md) and
the [#143 issue](https://github.com/JoranBergfeld/procurement-automation/issues/143).
The owner's direction is to proceed on explicit assumptions without counting
on legal review.

## Impact and validation

Continue implementation and synthetic testing on this assumption without
waiting for legal or operational review. It does not change the L2 approval
boundary, the synthetic-only restrictions or authority for real procurement.
If the assumption fails, recorded approval may be ineffective; the proposed
production targets are not evidence of readiness or compliance.

Validation owner: unknown. Trigger: observed reviewer use, new relevant
evidence, or a material change to the intended purpose, workflow or authority.
A review, if one becomes available, may change the assumption; it is not
assumed to occur.
