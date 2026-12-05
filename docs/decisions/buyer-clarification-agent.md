# Buyer clarification agent

**Status:** Synthetic implementation decision, 2026-12-05. Clarification only;
negotiation legality, general disclosure policy and agent qualification remain open.

## Context and decision

The delegated implementation for [#94](https://github.com/JoranBergfeld/procurement-automation/issues/94)
under [#57](https://github.com/JoranBergfeld/procurement-automation/issues/57)
records the user choice: "clarification only; negotiation stays off until #56".
The case-study Buyer Negotiation agent therefore uses the shared Foundry
inference runtime to propose common answers, not to negotiate.

- A recorded question is read from the case, without its supplier/actor
  metadata, offers or internal limits. Its text reaches inference only as
  delimited untrusted data.
- Only `distribute-clarification` is permitted. Negotiation remains blocked
  unconditionally by `checkAgentAction`; price/value-change actions are outside
  this agent's permission set. Human approval cannot waive either boundary.
- `decideProposal` binds an officer's approval to the exact output hash.
  `applyProposal` checks approval, pause and policy again. Publication additionally
  checks the question, current published case version and the existing
  deterministic disclosure gate, then distributes identical text to all
  eligible organisations and retains provenance.
- The existing delivery-window disclosure allowlist remains intact. The
  model drafts the supported synthetic answer; it cannot invent an answer
  for another question or make a supplier-specific disclosure. This is a
  limited demonstration, not authority to publish arbitrary model-written text.
- #92 attempts use `qualificationAttemptFromRun`. An exported attempt records
  run evidence but does not assert independently evaluated correctness,
  independent completion, priced cost or qualification.

## Consequences and gaps

The supported delivery-window fixture has a model-driven drafting path and
human decision boundary. Other questions need a separately approved disclosure
policy and grounding before this agent can publish answers. The reviewed fixture
is not legal clearance or a production confidentiality classifier.

The unchanged NEG-001/002 contracts are unapproved drafts. NEG-001 expects a
permitted negotiation adjustment; that conflicts with the clarification-only
scope and stays unimplemented. Focused fake-inference and HTTP handler tests
check clarification observations against the visible oracle expectations but
do not establish full contract acceptance or independent assurance.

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
