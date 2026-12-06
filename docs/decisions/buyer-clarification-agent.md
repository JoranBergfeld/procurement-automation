# Buyer clarification agent

**Status:** Partial synthetic implementation for
[#146](https://github.com/JoranBergfeld/procurement-automation/issues/146),
pending owner ratification. General disclosure policy, authorization
administration and agent qualification remain open. The earlier "negotiation
stays off" scope was replaced by the
[negotiation policy decision](negotiation-policy.md).

## Delegated interim decision for #146

Remove the fixed answer from the agent schema and the publication gate. An
assigned officer may explicitly record the exact common text they have
reviewed for one question and published case-limits version. The agent may
propose that text only; its proposal still requires an officer's approval of
the exact output hash. Publication checks the current case version, applicable
system policy, current case assignment and latest reviewed text again. A new
review supersedes the earlier text for that question and version. Manual
review can also be explicitly revoked without recording replacement text.
Manual publication requires the same reviewed text, and the publication
record links to the review record.

This is deliberately conservative: the model cannot publish arbitrary
model-written text, and a reviewed text is a human assertion, not an automated
confidentiality classifier, legal clearance or an independently approved
policy. The reviewer and the draft approver may be the same officer. The
[supporting assumptions](../assumptions/buyer-clarification-disclosure.md)
require validation before non-synthetic use. Synthetic case-role assignments
are loaded only under the explicit synthetic or test workspace profile.
Administrable institution-scoped assignments for real accounts remain
separate work under [#203](https://github.com/JoranBergfeld/procurement-automation/issues/203).
This change does not complete #146.

## Earlier context and decision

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
- At the time of this earlier decision, a fixed delivery-window disclosure
  constrained both the schema and the publication gate. The interim #146
  decision above replaces that fixture-specific gate with case-scoped reviewed
  text; it does not authorize an arbitrary model-written disclosure.
- #92 attempts use `qualificationAttemptFromRun`. An exported attempt records
  run evidence but does not assert independently evaluated correctness,
  independent completion, priced cost or qualification.

## Consequences and gaps

Questions other than the original delivery-window example now have the same
reviewed-text and human-approval path, provided the case is configured.
Whether that process and its grounding are sufficient for any production use
is unverified. It is not legal clearance or a production confidentiality
classifier.

The changed prompt and schema use `buyer-clarification@1.1.0`. A case already
pinned to an earlier version cannot draft with it until that version is
qualified and a named human moves the pin at an authorised checkpoint. There
is no officer-facing checkpoint route yet; pins must not be changed silently.
An assigned officer can still manually publish separately reviewed text.
[#192](https://github.com/JoranBergfeld/procurement-automation/issues/192)
tracks owner ratification and naming the human for the checkpoint; the
officer-facing route remains unimplemented. The delegated interim decision,
pending owner ratification, is to preserve existing pins and use the manual
reviewed-text path where authorized, rather than silently repin or invent an
approval. Qualification and the authorised human checkpoint remain
prerequisites. Under the coordinator's instruction this unresolved route
does not by itself hold the #146 code changes; it remains a blocker for
agent-assisted clarification on those pinned cases.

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
