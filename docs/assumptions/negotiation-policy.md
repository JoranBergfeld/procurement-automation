# Negotiation policy

**Status:** Unverified assumptions behind a synthetic-implementation policy.
None has had a qualified legal review. None is a fact, an approval or a
compliance determination.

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
| 8 | Every synthetic case started on or after 1 November 2026. The system does not record a start date or apply § 219³. | The rules reflect the text in force from that date. | A case started earlier would be judged under the wrong text. |
| 9 | The case's estimated value places it in the simple procedure. The system does not check value bands or thresholds. | Procedure eligibility depends on value. | Negotiation could be permitted in a case that must use another procedure. |
| 10 | "Days" in § 125(4) means calendar days, and no rule moves a period that ends on a weekend or public holiday. | It affects any deadline calculation. | Deadlines would be miscounted. The system computes no deadline from this, so the present impact is on documents only. |
| 11 | The buyer's own procurement rules and conflict-of-interest measures do not further restrict the negotiation. The system does not model them. | They can restrict or forbid negotiation. | A negotiation could breach the buyer's own rules. |
| 12 | A supplier message drafted from an agent proposal and approved by an officer needs no AI disclosure. | AI Act Article 50(1) applies to AI systems interacting directly with natural persons. | The message would need a disclosure statement. |
| 13 | Results obtained on the stand-in sandbox model say nothing about another model. See [Foundry inference](foundry-inference.md). | One live probe was run. | None beyond the limits already stated there. |

Assumptions 1 to 3 and 12 are legal questions. Assumptions 4 to 11 are also
limits of the synthetic system: it does not check them.

## Validation

### Candidate rule model for #142

**Status: conditional, unverified.** The 2026 ordinary public-sector threshold
bands and simple-procedure safeguards recorded in the candidate rule set are
an operational interpretation of the research, not a qualified legal review.
The owner stated in #142 that the law sets no particular price limit and the
buyer sets commercial limits; that is a project input, not a legal opinion.
The candidate relies on authoritative classification of each commercial term,
the estimated value net of VAT, the buyer type and the published and buyer
rules. It does not establish those facts, assess aggregation or splitting,
compute deadlines, or verify a notice. Misclassification could allow an
impermissible term or wrong procedure; the candidate is therefore not
connected to the live gate. Legal review and a reliable fact-recording and
evidence model are required before integration can support non-synthetic use.

**Validation owner:** Unknown; a qualified procurement lawyer and responsible
policy owner are needed. **Trigger:** before non-synthetic use, before
enabling a newly covered procedure or a later legal version, and whenever the
governing law or applicable buyer rules change. Evidence and sources are the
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
