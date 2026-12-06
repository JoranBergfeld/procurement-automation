# Negotiation policy

**Status:** Unverified assumptions behind a synthetic-implementation policy.
None has had a qualified legal review. None is a fact, an approval or a
compliance determination. As of 2026-12-06, on the owner's direction, the
legal interpretations below are **assumed in lieu of legal review — not
legal approval**. They, not a pending review, are the basis on which the gate
permits negotiation under `RHS-2026-11-v1`. The basis is switchable with
`NEGOTIATION_LEGAL_BASIS` and recorded in negotiation evidence; see the
[decision](../decisions/negotiation-policy.md).

These assumptions support the
[negotiation policy decision](../decisions/negotiation-policy.md). The
canonical decision is
[#56](https://github.com/JoranBergfeld/procurement-automation/issues/56).

## Evidence, as distinct from assumption

Agent sessions read these provisions in the
[official Estonian text](https://www.riigiteataja.ee/akt/103072026007)
(RHS redaktsioon 103072026007, in force 01.11.2026–31.12.2026) on 2026-12-05:

- § 125(6): in the simple procedure the buyer may negotiate if the
  procurement documents state that possibility and its conditions.
- § 52(4) and § 56(2): negotiation is prohibited in the open and the
  restricted procedure.
- § 70(2), § 70(5) and § 71(1): in the competitive procedure with
  negotiation, award criteria and minimum requirements are not negotiated,
  tenderers are treated equally and confidential information is protected,
  and final tenders are not negotiated.
- § 125(4) and § 125(9): the simple-procedure tender period is at least 15
  days (supplies and services) or 25 days (works), and the standstill is seven
  working days.
- § 219³: procedures started before 1 November 2026 finish under the earlier
  text.

That the text reads this way is evidence. What it means for an agent-run
negotiation is assumption. See the
[research](../research/negotiation-legality.md) for the remaining,
unreviewed findings.

## Assumptions

| # | Assumption | Why it matters | Impact if false |
|---|---|---|---|
| 1 | § 125(6) is a sufficient basis for negotiation in a simple procedure once the documents state the possibility and conditions. | It is the only ground on which the system permits negotiation. | Negotiation in the synthetic system would rest on no valid basis. Block it again. |
| 2 | Applying the §§ 70–71 safeguards to the simple procedure is at least as strict as the law requires. § 125 does not import them. | The non-negotiable subjects, equal treatment and confidentiality rules are built on this reading. | Required safeguards could be missing, or the documents could lawfully vary rules the system treats as fixed. |
| 3 | An AI agent may draft a negotiation position for a buyer when a human approves each message. The RHS says nothing about AI. | The Buyer agent's negotiation task depends on it. | The agent path must be removed; only officer-written positions could remain. |
| 4 | Sending one identical text to every eligible supplier in one step satisfies equal treatment. | It is the system's equal-treatment control. | Other duties, such as equal time to respond, could be unmet. |
| 5 | "Eligible supplier" can be taken from the case's synthetic membership list. In a real procedure it would be the tenderers still in the procedure with conforming tenders. | It decides who receives a position. | A position could reach the wrong tenderers. The fixture does not model tender conformity. |
| 6 | The envelope bounds are confidential buyer limits, and the current value of the term is already public. | It decides what the supplier text may show. | The text could disclose something confidential, or withhold something that must be published. |
| 7 | The officer's recorded procedure type, publication state and negotiation conditions are true. The system does not check them against a notice or a register. | The gate trusts these facts. | A wrong record would permit negotiation where it is not lawful. |
| 8 | The recorded start date identifies the governing edition correctly. The live gate checks 1 November to 31 December 2026 and blocks other starts; it does not establish the actual legal commencement event. | § 219³ makes the commencement date material. | A false recorded date would select the wrong edition. |
| 9 | The recorded ordinary contract kind, buyer type and nonnegative whole-EUR estimate net of VAT reflect the legally aggregated value. The gate checks value bands, not aggregation, splitting or classification evidence. | Procedure eligibility depends on these facts. | Misclassification or a wrong estimate could select the wrong procedure. |
| 10 | For this synthetic model, the recorded start day substitutes for the publication event, is excluded, and "days" in § 125(4) are calendar days with the last day rolled forward over weekends and supplied holidays. Seven standstill working days are held through the entire last working day. | These conservative interpretations now affect the tender floor and a separate standstill helper, not award/signature routes. | The synthetic deadlines may be wrong; legal counting and the correct event must be established before real use. |
| 11 | The recorded buyer-rule version, restrictions and holiday calendar are complete and authoritative. The gate enforces their bounds but does not verify their source or conflict-of-interest measures. | Buyer rules can further restrict or forbid negotiation. | A false or incomplete record could permit an impermissible negotiation. |
| 12 | A supplier message drafted from an agent proposal and approved by an officer needs no AI disclosure. | AI Act Article 50(1) applies to AI systems interacting directly with natural persons. | The message would need a disclosure statement. |
| 13 | Results obtained on the stand-in sandbox model say nothing about another model. See [Foundry inference](foundry-inference.md). | One live probe was run. | None beyond the limits already stated there. |

Assumptions 1 to 3 and 12 are legal questions, each assumed in lieu of legal
review — not legal approval. Assumptions 4 to 11 remain limits of source
verification even where the live gate checks recorded values.

## Legal interpretations assumed in lieu of legal review

Each row is **assumed in lieu of legal review — not legal approval**. The
numbers in the first column refer to the uncertainties in
[research §15](../research/negotiation-legality.md) (#56).

| §15 | Assumed interpretation | How the system relies on it |
|---|---|---|
| 1 | The §§ 70–71 safeguards (minimum requirements and award criteria not negotiated, equal treatment, confidentiality, no negotiation of final offers) apply to the simple procedure by analogy, and § 125(5) does not let the documents relax them. | Those subjects are never envelope terms; closure blocks every position. |
| 2 | § 125(4) periods are calendar days from the day after the event, rolled forward to the next working day over weekends and supplied holidays. | The tender-period floor and the standstill helper. |
| 3 | The TsÜS status quirk does not change the counting in item 2. | None beyond item 2. |
| 4 | The buyer's *hankekord* can only restrict negotiation further. It is supplied as the recorded buyer rules and is complete. | Buyer-rule bounds and allowed terms narrow the envelope. |
| 5 | Negotiation below the simple threshold is not modelled: whether the § 3 principles and the cross-border-interest doctrine apply there is not assumed either way. | `below-simple-threshold` stays outside the assumptions and blocked. |
| 6 | An AI agent may draft a buyer's position when a named human approves the exact message before it is sent; the human acts for the buyer. Article 50(1) of the AI Act needs no disclosure in an officer-approved message (assumption 12). GDPR Article 22 does not apply because no decision about a natural person is automated. | The Buyer agent's drafting task and the exact-hash approval. |
| 7 | A supplier agent's authority to bind its principal is not relied on. Suppliers answer only by revising their own offers. | No supplier-side negotiation channel exists. |
| 8 | Sending one identical, system-rendered text to every eligible supplier, without other suppliers' information, avoids algorithmic exchange of competitively sensitive information. | The single-text, all-recipients position. |
| 9 | The negotiation exemption in § 45(2)(5) does not remove the need to keep a full record; the system records every position and attempt. Whether A2A over X-Road meets the § 45(8) regulation is not assumed. | Audit records; the X-Road profile is governed separately (#144). |
| 10 | § 48(3)(1) is not used. | No negotiated procedure without prior publication is modelled. |
| 11 | § 114(1¹) is not used. | None. |
| 12 | The 1 January 2027 changes do not apply to procedures started in November or December 2026. | The rule set is valid only 2026-11-01 to 2026-12-31. |
| 13 | Under § 219³, a procedure's recorded start date selects the edition (assumption 8). | Out-of-window starts are blocked. |
| 14 | Utilities, defence and concessions are outside the assumptions. | Those procedures stay blocked. |
| 15 | A simple-procedure negotiation round announced in the documents is a negotiation within the Act, not a clarification. | The simple procedure is the only negotiable route. |

What still blocks: non-synthetic data (a data-handling control), procedures
outside these assumptions, missing recorded facts or buyer rules, and the
envelope checks. Legal review does not block. Setting
`NEGOTIATION_LEGAL_BASIS=disabled` blocks every position.

## Validation

### Live synthetic rule model for #142

**Status: conditional, unverified.** The 2026 ordinary public-sector threshold
bands and simple-procedure safeguards recorded in the live rule set are
an operational interpretation of the research, not a qualified legal review.
The owner stated in #142 that the law sets no particular price limit and the
buyer sets commercial limits; that is a project input, not a legal opinion.
The gate relies on authoritative classification of each commercial term,
the estimated value net of VAT, the buyer type and the published and buyer
rules. It does not establish those facts, assess aggregation or splitting, or
verify a notice. It computes conservative synthetic periods using a supplied
calendar, not a legally verified calendar or counting model. Misclassification
could allow an impermissible term or wrong procedure. Non-synthetic use remains
blocked by the data-handling controls. Legal review no longer gates the
synthetic work; it is advisable before that boundary changes, together with a
reliable source-evidence model.

The source of a term's label, unit and baseline is assumed public and safe for
supplier disclosure. The model cannot set them, but an officer's incorrect
record could still disclose confidential information. Existing records are
not assumed to contain missing context or term semantics: they remain blocked
rather than receiving inferred facts. The compatibility aliases preserve
approved receipts only; they are not independent policy versions or approvals.

**Validation owner:** Unknown; a qualified procurement lawyer and responsible
policy owner are needed. **Trigger:** before non-synthetic use, before
enabling a newly covered procedure or a later legal version, and whenever the
governing law or applicable buyer rules change, or before recovery of a legacy
envelope whose semantics are missing. Owner appointment and ratification are
tracked on [#192](https://github.com/JoranBergfeld/procurement-automation/issues/192).
Evidence and sources are the
[#142 issue](https://github.com/JoranBergfeld/procurement-automation/issues/142),
the [decision](../decisions/negotiation-policy.md), and the research linked
below; these do not constitute approval.

- **Owner:** Unknown. It should be a qualified procurement lawyer appointed
  by the repository owner, with the policy owner for the system rules.
- **Trigger:** before any non-synthetic use; before negotiation is extended
  to another procedure type, another term or free-text messages; and at each
  amendment of the RHS. The next known version takes effect on 1 January 2027.

## Sources

- [Negotiation policy decision](../decisions/negotiation-policy.md)
- [Negotiation legality research](../research/negotiation-legality.md)
- [Legal negotiation envelope research](../research/legal-envelope.md)
- [#56 negotiation legality](https://github.com/JoranBergfeld/procurement-automation/issues/56)
