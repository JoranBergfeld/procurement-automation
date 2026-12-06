# Agent autonomy and meaningful oversight

**Status:** Conditional planning assumption; not validated or a compliance
determination. Supports the [agent autonomy decision](../decisions/agent-autonomy.md).

## Assumption

The proposed human-review workflow can provide meaningful oversight for each
intended real-world use if reviewers have sufficient authority, information,
time and ability to intervene. An exact-hash approval and an L2 label alone do
not demonstrate this.

## Evidence and uncertainty

The synthetic runtime requires a human decision before applying its proposals,
and rechecks policy and pause controls. This establishes a software gate, not
that a qualified reviewer understands the output, has enough time, can contest
it, or meets any applicable legal oversight duty. Real identity, training,
staffing, intended purpose and the applicable AI Act classification remain
unverified. See the [classification assumption](ai-act-classification.md) and
the [#143 issue](https://github.com/JoranBergfeld/procurement-automation/issues/143).

## Impact and validation

If the assumption fails, human approval may be ineffective even when the
software records it; the proposed production targets must not be used as
evidence of readiness. Validation owner: the responsible buying entity's
legal/compliance and operational oversight owners; specific people unknown.
Trigger: before real use and again when the intended purpose, workflow or
authority materially changes.
