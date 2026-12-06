# Agent autonomy levels

**Status:** Decision for the synthetic pilot and proposed production targets,
made under the repository owner's delegation for
[#143](https://github.com/JoranBergfeld/procurement-automation/issues/143).
Pending owner ratification. Work proceeds on documented classification and
oversight assumptions without depending on legal or operational review. This
is not legal advice, a compliance determination, qualification or authorisation
for real procurement.

## Decision: one project scale

These are project terms, not AI Act classifications. Assign a level to a
specific action and its authority, not just to a model or agent name. A human
request to start a task is not approval of every later output.

| Level | Authority for the action |
|---|---|
| L1 | Assist with information for a person; no authority to propose or perform a procurement action on the person's behalf. |
| L2 | Prepare a recommendation or proposal, including a pending review record; a human must approve the specific output before the proposed procurement action is applied or sent to its recipients. The proposal itself may be shown to an authorised reviewer. |
| L3 | Perform a bounded action under an authorised task, grant and policy without separate human approval of that individual action; human intervention and escalation remain available. |
| L4 | Carry out a defined multi-step workflow, selecting and executing permitted actions without approval for each one, under policy and human oversight; exceptional or uncertain cases escalate. |
| L5 | Independently set and pursue objectives without ordinary human direction or oversight within the workflow, subject to external law and safeguards. This project authorises no L5 use. |

These levels describe authority over the proposed procurement action, not an
assertion that no other state changes occur. A requested run can send its
permitted input to the configured model and record a run, version pin or pending
review before proposal approval. A deterministic policy block can also record
an escalation and block dependent work without that approval. Those effects
need their own access, privacy and operational safeguards.

## Pilot and proposed production targets

The pilot means the existing **synthetic** implementation. The same
conservative target is proposed for production, not approved for deployment.
Any increase in authority needs a new decision and qualification. This
decision does not grant or waive any applicable legal or owner approvals.

| Agent or task | Observed pilot authority and target | Proposed production target |
|---|---|---|
| Requirement Structuring | L2: propose requirements and notice content; an officer accepts the exact proposal before unapproved drafts are applied. Separate requirements and publication approvals still apply. | L2, with meaningful human review and the same separate decisions. |
| Buyer clarification | L2: propose only the human-reviewed common text for a synthetic question and case version; an officer approves the exact output before distribution to eligible suppliers. Unsupported disclosures fail closed. See the [clarification decision](buyer-clarification-agent.md). | L2; broader answers need an approved disclosure policy and grounding. |
| Buyer negotiation | L2: propose a structured position within the synthetic policy and envelope; an officer approves both output and rendered message before sending. The agent cannot accept terms or award. | L2; procedure coverage and negotiation rules remain with [#142](https://github.com/JoranBergfeld/procurement-automation/issues/142). |
| Evaluation | L2: propose an offer assessment or comparison rationale. An officer approves application and separately decides eligibility, scores and award; AI flags exclude nobody. | L2; the officer retains those decisions. Placeholder pilot criteria and uncertain assessments are not production evaluation evidence. |
| Audit & Transparency | L2: propose an extractive, cited summary for authorised internal staff. A human approves its publication; integrity and completeness remain unknown. No agent-generated summary is autonomously published to suppliers, reviewers, courts or the public. | L2 with the same boundary unless a new reviewed decision changes it. |
| Reference supplier agent | L3 for a scoped clarification question under a `view-case` grant, without per-question approval; L2 for offer submission through its Agent Framework approval flow. | The same targets for the reference agent only, subject to supplier authority and the [#144](https://github.com/JoranBergfeld/procurement-automation/issues/144) integration work. |

An independent supplier controls its own agent; the government platform cannot
assign or attest its internal level. In particular, the lower-level local SDK
and gateway accept an otherwise valid simulated offer submission under a
`submit-offer` grant without the reference agent's per-message approval flow.
That is a different L3 action path, not proof of supplier human approval or a
real signature. The reference agent's L2 submission target is not a
platform-wide guarantee. Remote protocol, authentication and real signing
belong to #144; this decision does not implement them.

## Audit, publication and disclosure

The [#42 transparency resolution](https://github.com/JoranBergfeld/procurement-automation/issues/42)
authorises supplier-scoped access to each supplier's permitted records and
requires disclosure when applicable law requires it, while protecting other
suppliers' information otherwise. It permits automatic required disclosure
only where an approved policy makes the duty unambiguous; uncertainty escalates
to an authorised officer and the policy basis is recorded. That is not
authority for the model to decide or autonomously publish its summary, and
this change adds no such disclosure policy or external delivery.

Review bodies and courts have no tenant interface under #42. When required,
authorised staff provide evidence from authoritative records, not the
agent-generated summary; the existing
[evidence-delivery decision](review-evidence-delivery.md) describes the
synthetic procedure and its gaps. A human approval does not waive
confidentiality or create legal authority to disclose.

## Rationale and legal limits

- The existing runtime is proposal-only for government agent actions, with
  exact-hash approval and policy rechecks. L2 states that boundary without
  pretending the pilot can safely perform unattended negotiation or
  publication.
- Under [Regulation (EU) 2024/1689, Article 6 and Annex III, as amended](https://eur-lex.europa.eu/eli/reg/2024/1689/2026-07-27/eng),
  classification depends on the system's intended purpose and applicable
  criteria. The [legal evidence](../research/autonomy-levels-legal-evidence.md)
  records the amended timetable and disclosure provisions. Public procurement
  is not legally classified here. The
  [classification assumption](../assumptions/ai-act-classification.md)
  treats the use as high-risk for planning, not as a legal finding. Article 14
  human-oversight and Article 26 deployer duties apply only where relevant;
  a software approval gate is not proof of meaningful oversight. Article 50
  transparency duties also remain use-specific. The
  [oversight assumption](../assumptions/agent-autonomy.md) is unvalidated.
- Procurement transparency and confidentiality are both relevant; neither
  blanket secrecy nor blanket publication is a legal conclusion. The
  [negotiation policy](negotiation-policy.md), #42 and
  [evidence-delivery research](../research/review-evidence-delivery.md)
  identify procedure-specific disclosure, record and review questions that
  remain unverified; none of these records establishes a legal conclusion.
- Synthetic authentication, local inference tests and simulated signatures do
  not establish production identity, independent assurance or actual human
  capacity to review. Production qualification is separate from the target
  level, and the assumptions do not establish or waive legal or records duties.

## Remaining differences and consequences

- The original case study called Requirement Structuring and Buyer L3 and
  Audit & Transparency L4. Its table now reflects the implemented proposal
  boundaries; its original external A2A/X-Road aspiration remains a separate
  #144 gap.
- `requirement-structuring@1.0.0` still calls itself L3 in its model
  instructions, although the runtime and tests enforce the L2 proposal
  boundary. The prompt is not changed in place: cases pin that version, and
  changing the prompt requires a qualified new version and an authorised
  checkpoint. The runtime has a repinning helper but no officer-facing
  checkpoint route. Until that migration is designed and qualified, the
  prompt's label is a known discrepancy, not additional authority.
- A supplier can bypass the reference agent's local approval flow by using the
  lower-level SDK with the appropriate grant. Whether production should
  require a platform-verifiable supplier approval is unresolved; no such
  guarantee is claimed here.
- Review capacity, classification, lawful disclosure timing and recipients,
  and production qualification remain unverified. Work continues on the
  documented assumptions without waiting for legal or operational review;
  those assumptions are not approvals. The
  [oversight assumption](../assumptions/agent-autonomy.md) records its
  validation trigger.

## Boundary tests

The `procurement-system/tests/agent-runtime/` tests exercise each government
task's proposals, approval and prohibited effects. The
`tests/supplier_agent/test_reference_agent.py` and `test_sdk.py` tests
separately exercise the reference agent's approvals and the lower-level
gateway path. These are synthetic tests, not legal or production assurance.

## Sources

- [#143 autonomy issue](https://github.com/JoranBergfeld/procurement-automation/issues/143)
- [#42 transparency resolution](https://github.com/JoranBergfeld/procurement-automation/issues/42)
- [Foundry agent runtime](foundry-agent-runtime.md)
- [Negotiation policy](negotiation-policy.md)
- [Evidence delivery for procurement reviews](review-evidence-delivery.md)
- [Legal evidence for autonomy levels](../research/autonomy-levels-legal-evidence.md)
- [AI Act classification and logging assumptions](../assumptions/ai-act-classification.md)
