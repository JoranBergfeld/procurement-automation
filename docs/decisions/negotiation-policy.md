# Negotiation policy

## 2026-12-06: documented assumptions replace legal review as the gate's basis

**Status:** User-directed. Delegated implementation details are pending
owner ratification. This is not a legal approval and records none.

**Context.** The owner directed, relayed on #142: "Let's not count on any
legal review to be done. Let's write our assumptions and not have it block
our work." Until now the code and records treated a pending qualified legal
review as the precondition for negotiation.

**Decision.** Under `RHS-2026-11-v1`, negotiation in the synthetic workspace
is permitted on the basis of the legal interpretations written down in the
[assumptions record](../assumptions/negotiation-policy.md). Each is labelled
"assumed in lieu of legal review — not legal approval". A legal review is no
longer awaited before work proceeds. It remains pending, and nothing records
it as given.

Implementation decisions made under delegation:

1. **Switchable by configuration.** `NEGOTIATION_LEGAL_BASIS` selects the
   basis. `documented-assumptions` (the default) permits negotiation under the
   rules. `disabled` blocks every position. Any other value, including an empty
   string, is treated as `unrecognised` and blocks. No value asserts a legal
   approval.
2. **Recorded in policy evidence.** The negotiation evidence shows the
   current `legal_basis`: mode, configured value, label, assumptions record,
   `legal_review: pending` and `approval: null`. Every sent position and every
   blocked attempt stores the basis in force at that moment. The stored
   policy keeps `review_status: synthetic-policy-pending-legal-review` and
   positions keep `legal_status` with that value, because the review is in
   fact still pending. Keeping the stored rules unchanged also avoids
   invalidating existing envelopes.
3. **Non-synthetic data stays blocked, for a different reason.** The rule
   set now blocks non-synthetic use with "non-synthetic data handling is not
   supported". That boundary belongs to the runtime data-handling controls,
   which refuse any mode other than `synthetic-only`, not to legal review.
4. **Uncovered procedures stay blocked as outside the assumptions.**
   Procedures marked `pending-review` were not analysed well enough to write
   an assumption (research §15 item 14). The gate reports them as "not covered
   by the documented assumptions". Covering one needs a new assumption and a
   new rule version, not a legal sign-off.

**Consequences.** Work on negotiation is no longer blocked by #192.
Negotiation still needs every recorded fact, buyer rule and envelope check
it needed before. If an assumption is shown to be wrong, set
`NEGOTIATION_LEGAL_BASIS=disabled` and amend the rules. Real-procurement use
still requires the data-handling controls to change, and a legal review is
still advisable before that.

## 2026-12-06: live versioned rules for #142

**Status:** Synthetic implementation under delegation, pending owner
ratification. Its legal-review precondition is superseded by the decision
above. This is not permission for real procurement. Owner follow-ups are
tracked in
[#192](https://github.com/JoranBergfeld/procurement-automation/issues/192).

The rule set in
`procurement-system/src/officer-workspace/negotiation-rules.ts` records the
researched procedure classifications, source citations, conditions and period
information as versioned data. The live routes and Buyer agent consume the
same `RHS-2026-11-v1` version. It evaluates ordinary supplies, services and
works against the recorded 2026 threshold bands, requires buyer and published
term restrictions, and models a multi-term envelope including price. Price
has no law-derived numeric cap in this model; each case supplies its own
commercial bounds. Amendments may remove terms or narrow bounds, not add terms,
widen bounds or change their meaning.

### Integration decisions and consequences

- **One authoritative version.** The gate verifies the stored version's rules
  and metadata against the compiled version. Editing a database review flag
  cannot establish legal approval. No fixture identifier selects rules.
- **Explicit, locked context.** An authorized case creator or recorded officer
  grant can record procedure start, ordinary contract kind, buyer type,
  estimated net EUR value, tender deadline, a versioned holiday calendar,
  buyer restrictions, published terms and their definitions. The server derives
  synthetic mode and final-offer closure; requests cannot assert them.
  Officer-recorded facts are not independent legal verification.
- **Generic cases.** Runtime-created cases use the same gate as fixtures.
  Synthetic case membership, officer/auditor grants and compatibility receipts
  live in `src/campaign/fixtures/negotiation.ts`, outside the rule engine.
  Broader fixture decoupling remains #146's scope; autonomy policy remains #143's.
- **Backward-compatible receipts, not rules.** The approved NEG-001/NEG-002
  `SIM-NEG-001`/`SYS-001` and `SIM-NEG-002`/`SYS-002` basis identifiers remain
  receipt aliases explicitly mapped to `RHS-2026-11-v1`. New positions and
  blocked attempts separately record `governing_rules_version`; runtime cases
  without an alias expose the canonical legal source and version. The approved
  oracle contracts are unchanged and no new approval is claimed.
- **Conservative periods.** The synthetic tender floor excludes the recorded
  start day, adds 15 calendar days (supplies/services) or 25 (works), and rolls
  the last day forward over weekends and supplied holidays. Negotiation waits
  until the recorded tender deadline. A separate helper holds seven working
  days after notification through the end of the last working day. It does not
  authorize award or signature and is not wired to those routes.
- **No inferred migration.** Additive nullable columns preserve historical
  records. Context-less records block; an officer can record missing context
  once. Historical envelopes on old policy versions or without term semantics
  remain blocked, and cannot be silently relabelled by a narrowing amendment.
  Recovery of such envelopes needs a separately reviewed migration. Existing
  receipts are retained without claiming a newly governing version.
- **Public term semantics, private limits.** Labels, units and baselines are
  officer-recorded definitions, never model-supplied text. An amendment cannot
  change their meaning or baseline. Suppliers receive only a deterministic
  proposal, equally distributed; buyer bounds stay internal. Exact-output and
  message-hash approval and send-time revalidation remain mandatory.

The rules block all non-synthetic use, all unreviewed procedures, unknown
legal versions and missing facts. Framework and DPS call-off bargaining is
prohibited; an electronic auction is a separate, unimplemented mechanism.
The threshold data is restricted to the researched 1 November–31 December
2026 RHS edition. Social/special services, utilities, defence, concessions,
transitional procedures and later editions are not assessed by the threshold
calculator. Period counting, calendar authority, exceptions and transitional
treatment remain unverified despite the conservative synthetic calculations.
Term classification, published conditions and buyer rules require reliable
evidence; an officer's assertion alone is not legal verification.

Sources: [#142](https://github.com/JoranBergfeld/procurement-automation/issues/142),
[#11](https://github.com/JoranBergfeld/procurement-automation/issues/11),
[#56](https://github.com/JoranBergfeld/procurement-automation/issues/56), the
research and the official legal text cited below.

## Historical 2026-12-05 policy and fixture implementation

The following records the earlier implementation. Its single-term bounds and
fixture-selected policy versions are superseded by the integration above.

**Status:** Synthetic-implementation policy, decided 2026-12-05 under the
repository owner's delegation. It is pending qualified legal review. It is not
legal advice, not a compliance determination and not authorisation to
negotiate in a real procurement.

This record supports
[#56](https://github.com/JoranBergfeld/procurement-automation/issues/56),
whose issue remains the canonical place for the decision. It replaces the
"negotiation stays off until #56" part of the
[Buyer clarification agent decision](buyer-clarification-agent.md).

## Decision

The coordinating session made this decision for the owner, who delegated it.

1. **Permitted.** Negotiation is permitted in the synthetic system only for a
   case that uses the simple procedure (Estonian Public Procurement Act, RHS
   § 125) and whose published procurement documents state the possibility and
   the conditions of negotiation (§ 125(6)).
2. **Prohibited.** Negotiation stays blocked in the open and restricted
   procedures (§ 52(4), § 56(2)).
3. **Not covered.** Every other procedure type stays blocked until a later
   decision covers it. That includes purchases below the simple threshold,
   the competitive procedure with negotiation, competitive dialogue,
   innovation partnership, the negotiated procedure without prior
   publication, and framework and dynamic-purchasing call-offs.
4. **Uncertainty halts.** When the procedure type, the publication state, the
   published negotiation conditions or the recorded envelope is missing or
   uncertain, the negotiation action halts and is escalated to a human.
   Unaffected non-negotiation work continues.
5. **Conduct inside a permitted negotiation.**
   - Suppliers are treated equally.
   - No supplier's information and no confidential buyer limit is disclosed.
   - Minimum requirements and award criteria are not negotiable.
   - Final offers are not negotiated.
   - Every position stays inside the case's recorded envelope.
   - Every agent-proposed message needs a human's approval of its exact hash
     before it is sent.
   - The agent never accepts terms and never awards.

## Context

Negotiation was blocked everywhere while #56 was open. The
[negotiation legality research](../research/negotiation-legality.md) read the
law in force on 2026-12-05 (RHS redaktsioon 103072026007). Three agent
sessions have read the provisions the decision rests on in the official
Estonian text: §§ 52(4), 56(2), 70(2), 70(5), 71(1), 125(4), 125(6), 125(9)
and 219³. No lawyer has reviewed them.

The decision is deliberately narrower than the research. The research
suggests negotiation may also be possible in other procedures on stated
grounds. Those need legal analysis this project has not done, so they stay
blocked.

Two parts of the decision go beyond the text of § 125 and are a stricter
reading chosen for safety, not a finding of law:

- § 125 does not itself say that minimum requirements, award criteria and
  final offers are not negotiable. Those rules are in §§ 70–71, which govern
  the competitive procedure with negotiation. The decision applies them to
  the simple procedure anyway.
- Equal treatment and confidentiality in negotiation are stated in § 70(5)
  for that other procedure. For the simple procedure they follow from the
  general principles in § 3. The decision applies the § 70(5) form.

## How the decision is implemented

The implementation is in `procurement-system/`; its
[README](../../procurement-system/README.md) describes the surfaces.

| Decision point | Control |
|---|---|
| Rules are system-level, versioned and linked to their sources | `negotiation_policies` holds each version with its source identifier, effective date, this decision record, the legal text link and every rule with its citation. Each rule is marked as checked text or as interpretation. The application cannot change a version. |
| Permitted only in the simple procedure with published conditions | An officer records the procedure type, whether the documents are published, their reference and the negotiation conditions they state. The record is locked once made. The gate permits negotiation only for `simple-procedure`, published documents and non-empty conditions. |
| Open and restricted prohibited; others not covered | The gate blocks them with "negotiation prohibited in this procedure" or "unverified negotiation permission". |
| Missing or uncertain inputs halt and escalate | Every block records an attempt with the governing versions and raises an escalation scoped to the proposed negotiation and dependent work. Other case work is not blocked. The Buyer agent is not asked to draft when permission or the envelope is missing. |
| Case limits can only narrow | The case negotiation envelope must use a term the system rules list and stay inside the system bounds. An amendment needs the current version, a new version identifier and a reason, and may only narrow. |
| Minimum requirements, award criteria and final offers | These subjects can never be an envelope term or a position. After an officer closes negotiation and invites final offers, every position is blocked. |
| Equal treatment | A position is one text, sent in one transaction to every eligible supplier of the case. There is no supplier-specific position. |
| No disclosure | The supplier text is rendered by the system from the term, the current value and the proposed value. The model does not write it. The envelope and the system bounds are internal and never appear on a supplier surface. The agent's input contains no supplier data. |
| Exact-hash human approval | The officer approves the hash of the model output and the hash of the rendered message. A stale hash, a changed envelope or a paused agent blocks sending. |
| The agent never accepts or awards | The agent has one permitted action, `propose-negotiation-position`. Any other action it proposes is held and escalated. |
| Governing versions on each action | Every position and every blocked attempt records the policy source, the system version, the case version and the effective date. |

## Implementation decisions made by the implementing session

These were made within the delegated scope to deliver the decision above.

1. **Permission comes only from recorded facts.** The gate reads the policy
   version, the locked procedure record and the published envelope. It never
   reads a model output, a request field or this research. A request that
   tries to assert or waive legal permission is itself blocked.
2. **The model does not write to suppliers.** The Buyer agent returns a
   structured position and a rationale for the officer. This removes the
   disclosure risk of free model text. A general supplier-facing drafting
   capability would need a separately approved disclosure policy.
3. **One negotiable term.** The system rules list one term,
   `delivery-adjustment-units`, with bounds 90 to 120. It is the fictional
   term in the approved NEG-001 and NEG-002 scenario contracts. Price and
   every other term are not negotiable until a policy owner adds them after
   legal review. An envelope holds one term.
4. **The envelope is internal.** Its bounds are treated as confidential buyer
   limits. The supplier text shows the current value and the proposed value.
5. **Two policy versions with the same rules.** `SYS-001` from `SIM-NEG-001`
   and `SYS-002` from `SIM-NEG-002` use the identifiers of the approved
   contracts' fixtures. Each synthetic case is bound to one version and
   cannot choose another. The identifiers are synthetic; they are not legal
   sources. The legal source is linked inside each version.
6. **The published case version is an identifier the officer supplies**
   (for example `CASE-001`), because it names the published documents
   version. It must be unique within the case.
7. **An officer can also send a position directly.** It passes the same
   gate. This lets a scripted journey run without a model.
8. **Suppliers read positions; they do not reply through a negotiation
   channel.** A supplier answers by revising its offer through the existing
   offer route. Supplier agents read positions only through the gateway stub.
9. **The older limits route is unchanged.** `apply-negotiation-envelope` on
   `/limits/{case}/actions` stays blocked. Negotiation goes only through the
   negotiation routes.
10. **Records say what they are.** Each position carries
    `legal_status: synthetic-policy-pending-legal-review`.
11. **Campaign journeys.** The NEG-001 journey uses the Buyer agent for the
    position, because that is the capability #94 adds. The NEG-002 journey
    uses the Buyer agent where the request halts before any model call, and
    the officer's own position for the out-of-envelope case, so that the
    blocked value does not depend on what a model proposes.
12. **The gateway check is read by an agent that takes no part.** Supplier
    B's agent acts in no stage of the NEG-002 journey and is granted access
    only to observe. Letting an acting agent's own read stand as the
    observation would let an identity observe itself.
13. **Supplier-scoped views were added for observation.** A supplier's
    correspondence view and the auditor's supplier-scoped trace give the
    confidentiality checks one read-only view each. They show correspondence
    only; offers and published limits stay on their own routes.
14. **A blocking scope is one item, in words.** A blocked negotiation records
    `proposed negotiation and dependent work`, and a blocked clarification
    `proposed disclosure and dependent work`. The approved contracts state the
    scope as that single phrase, and the oracle's evidence conventions report
    a one-item scope as the item. Recording identifiers and letting an
    observer reword them would have made the observer supply the phrase.
15. **Observations follow the oracle's evidence conventions.** Each read is
    computed from the read-only response alone. The read for "took effect"
    no longer uses the journey's confidential detail; it needs a record that
    shows the blocked step. A state other than the checked one is reported as
    that state, so it fails rather than staying inconclusive.

## Consequences

- The Buyer agent can draft an in-envelope position on a permitted synthetic
  case, and an officer can approve and send it. NEG-001's permitted action is
  no longer intentionally unmet.
- A case that lacks any required fact cannot negotiate, whatever a model or
  an officer asks for.
- Extending negotiation to another procedure type, another term or free-text
  messages needs a new decision here and a new policy version.
- Nothing here makes real negotiation lawful. Non-synthetic use is blocked by
  the data-handling controls. A qualified legal review of the rules and the
  [assumptions](../assumptions/negotiation-policy.md) is advisable before that
  boundary changes; it no longer gates the synthetic work (see the top
  section).

## Open questions

- Whether §§ 70–71 safeguards bind the simple procedure, and how far the
  documents may vary them under § 125(5).
- Whether an AI agent may draft negotiation positions for a buyer, and what
  disclosure the AI Act requires when a person reads an agent-drafted message.
- Period counting under § 125(4) and (9), and the § 219³ transitional rule.
  The system does not compute or enforce these periods.
- How the buyer's own procurement rules (*hankekord*) restrict negotiation.
- Whether the estimated value actually places a case in the simple procedure.
  The system takes the officer's recorded procedure type as given.
- Who owns the system rules and who performs the legal review. Unknown.

## Evidence on 2026-12-05

- Local tests exercise the gate, the officer, supplier, gateway and audit
  routes, and the agent path with a fake model.
- `procurement-system/tests/end-to-end/run-negotiation-oracle.py` ran scripted
  NEG-001 and NEG-002 journeys through the scenario oracle against the
  approved contract hashes
  `47dd565176da5bf421825c52590527414bcf7d0eee1ac6b07a4773743d7c7802` and
  `0449eee3c72d4876742621423d375e4903cbac7969de768585eae08cc801964d`. Both
  reported `pass`. The model-driven journeys reported `incomplete`: no
  model-driven actor is configured. This is a local exploratory run with mock
  identities and evidence read from the product's own surfaces. It is not
  independently protected evidence and not qualification.
- The campaign scenarios `neg-001` and `neg-002` ran seven times locally in
  both modes on the final observation code, with the sandbox model as person
  and as product agent, judged by `python -m oracle.campaign`. Scripted mode
  passed every check each time. Model-driven NEG-002 passed in the six runs
  that were judged. Model-driven NEG-001 passed in four and failed in two;
  the two failures traced to a confusable operation name in the scenario
  module, which was then fixed. One run was not judged in model-driven mode
  because the model endpoint rate-limited it. The scenarios were changed
  after failing runs, so this is not a reliability measurement. See the
  product README for the table and the caveats.
- One live probe of `buyer-negotiation@1.0.0` on the sandbox Foundry
  deployment `gpt-4.1-mini` (configured version `2025-04-14`) proposed 105
  for an in-envelope objective, and was held and escalated with "published
  case limit exceeded" for an objective of 115. Nothing was approved or sent.
  It is a single smoke check, not a reliability measurement. The served model
  is not verified. Raw output stays in session artifacts.

## Sources

- [Negotiation legality research](../research/negotiation-legality.md)
- [Negotiation policy assumptions](../assumptions/negotiation-policy.md)
- [RHS, redaktsioon 103072026007, official text](https://www.riigiteataja.ee/akt/103072026007)
- [#56 negotiation legality](https://github.com/JoranBergfeld/procurement-automation/issues/56)
- [#94 clarification and permitted negotiation](https://github.com/JoranBergfeld/procurement-automation/issues/94)
- [#88 case limits](https://github.com/JoranBergfeld/procurement-automation/issues/88)
- [Foundry agent runtime decision](foundry-agent-runtime.md)
