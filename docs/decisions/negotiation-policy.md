# Negotiation policy

## 2026-12-06: candidate rules for #142

**Status:** Partial synthetic implementation under delegation, pending owner
ratification and qualified legal review. The existing operational policy below
is unchanged. This is not permission for real procurement.

The candidate rule set in
`procurement-system/src/officer-workspace/negotiation-rules.ts` records the
researched procedure classifications, source citations, conditions and period
information as versioned data. It evaluates ordinary supplies, services and
works against the recorded 2026 threshold bands, requires buyer and published
term restrictions, and models a multi-term envelope including price. Price
has no law-derived numeric cap in this model; each case supplies its own
commercial bounds. Amendments may remove terms or narrow bounds, not add terms,
widen bounds or change their meaning.

This is a candidate evaluator, **not the live negotiation gate**. It does not
change the policy versions or fixture bindings described below, and it cannot
yet control the routes, agent, stored records or published messages. The
existing synthetic gate still accepts only its fixture-specific delivery term
and does not check values, buyer rules or periods. Integrating the candidate
requires case facts and versioned buyer-policy records, migration of existing
records, and coordination with #146's fixture decoupling. #143 owns the
autonomy-level decision. No other procedure has been enabled.

The rules block all non-synthetic use, all unreviewed procedures, unknown
legal versions and missing facts. Framework and DPS call-off bargaining is
prohibited; an electronic auction is a separate, unimplemented mechanism.
The threshold data is restricted to the researched 1 November–31 December
2026 RHS edition. Social/special services, utilities, defence, concessions,
transitional procedures and later editions are not assessed by the threshold
calculator. The published period descriptions are not deadline calculations:
counting, holidays, exceptions and transitional treatment remain unresolved.
Term classification, published conditions and buyer rules require reliable
evidence; an officer's assertion alone is not legal verification.

Sources: [#142](https://github.com/JoranBergfeld/procurement-automation/issues/142),
[#11](https://github.com/JoranBergfeld/procurement-automation/issues/11),
[#56](https://github.com/JoranBergfeld/procurement-automation/issues/56), the
research and the official legal text cited below.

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
- Nothing here makes real negotiation lawful. Before any non-synthetic use a
  qualified lawyer must review the rules and the
  [assumptions](../assumptions/negotiation-policy.md).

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
