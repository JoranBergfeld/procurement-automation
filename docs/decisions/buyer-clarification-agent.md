# Buyer clarification agent

**Status:** Synthetic implementation decision, 2026-12-05, for clarification.
Its "negotiation stays off" scope was replaced later the same day by the
[negotiation policy decision](negotiation-policy.md): a separate Buyer agent
task may now draft a policy-gated negotiation position. The clarification
behaviour below is unchanged. General disclosure policy and agent
qualification remain open.

## Context and decision

The delegated implementation for [#94](https://github.com/JoranBergfeld/procurement-automation/issues/94)
under [#57](https://github.com/JoranBergfeld/procurement-automation/issues/57)
records the user choice: "clarification only; negotiation stays off until #56".
The case-study Buyer Negotiation agent therefore uses the shared Foundry
inference runtime to propose common answers, not to negotiate.

- A recorded question is read from the case, without its supplier/actor
  metadata, offers or internal limits. Its text reaches inference only as
  delimited untrusted data.
- Only `distribute-clarification` is permitted to the clarification agent.
  Negotiation and price/value-change actions are outside its permission set,
  so `checkAgentAction` holds them. Human approval cannot waive that boundary.
  (When this decision was made `checkAgentAction` blocked every negotiation
  action unconditionally; the negotiation policy decision replaced that with
  a policy gate.)
- `decideProposal` binds an officer's approval to the exact output hash.
  `applyProposal` checks approval, pause and policy again. Publication additionally
  checks the question, current published case version and the existing
  deterministic disclosure gate, then distributes identical text to all
  eligible organisations and retains provenance.
- The existing delivery-window disclosure allowlist remains intact. The
  model drafts the supported synthetic answer; it cannot invent an answer
  for another question or make a supplier-specific disclosure. This is a
  limited demonstration, not authority to publish arbitrary model-written text.
  The existing reviewed text constrains the output schema as well as the
  publication gate; it is not taken from the scenario oracle.
- #92 attempts use `qualificationAttemptFromRun`. An exported attempt records
  run evidence but does not assert independently evaluated correctness,
  independent completion, priced cost or qualification.

## Consequences and gaps

The supported delivery-window fixture has a model-driven drafting path and
human decision boundary. Other questions need a separately approved disclosure
policy and grounding before this agent can publish answers. The reviewed fixture
is not legal clearance or a production confidentiality classifier.

The NEG-001/002 contracts were unapproved drafts when this was written and
have since received approval assertions. NEG-001 expects a permitted
negotiation adjustment; it was outside this clarification-only scope and is
now implemented under the [negotiation policy decision](negotiation-policy.md). Focused fake-inference and HTTP handler tests
check clarification observations against the visible oracle expectations but
do not establish full contract acceptance or independent assurance.

## Observed synthetic evidence

On 2026-12-05, two recorded live Foundry probes of version
`buyer-clarification@1.0.2` at revision
`23221b35248f84f6a438ac158dc376e93ec9a93f` produced schema-valid proposals
with the reviewed text. Application without human approval was blocked; no
answer was published. The final probe exported an inconclusive #92 attempt
bound to the unchanged draft NEG-001 contract hash
`47dd565176da5bf421825c52590527414bcf7d0eee1ac6b07a4773743d7c7802`.
This binding identifies expectations; it does not mean the contract journey
was executed or approved. Earlier versions produced three rejected drafts
(including an invented delivery start point), all blocked by the disclosure gate.
No provider prompt-shield injection test was run for this buyer agent.

Live-model reliability, matched model-driven synthetic-human journeys, protected
independent evidence, production identity/persistence and general disclosure
qualification remain open. The [Foundry inference assumptions](../assumptions/foundry-inference.md)
still apply; no new residency or served-model assurance is asserted.

## Sources

- [Foundry runtime decision](foundry-agent-runtime.md)
- [#94 clarification and negotiation ticket](https://github.com/JoranBergfeld/procurement-automation/issues/94)
- [#56 negotiation legality](https://github.com/JoranBergfeld/procurement-automation/issues/56)
- [#92 agent release qualification](https://github.com/JoranBergfeld/procurement-automation/issues/92)
- [Case-study architecture](../case-study16.md)
