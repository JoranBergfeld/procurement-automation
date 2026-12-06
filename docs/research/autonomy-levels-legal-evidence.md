# Legal evidence for autonomy levels

Research date: 6 December 2026. **Not legally reviewed.** This is evidence for
[#143](https://github.com/JoranBergfeld/procurement-automation/issues/143), not
legal advice, a system classification, an approval or a compliance finding.
The [existing AI classification assumption](../assumptions/ai-act-classification.md)
remains unverified.

## EU AI Act: enacted dates

The [Digital Omnibus on AI, Regulation (EU) 2026/1744][omnibus], is **enacted**,
not merely proposed: it entered into force on 27 July 2026. The dates below
come from the amended [AI Act][ai], Articles 111 and 113.

- The AI Act generally applies from **2 August 2026**, including Article 50.
- Chapter III, Sections 1–3, except Article 6(5), apply from **2 December
  2027** for Article 6(2)/Annex III high-risk systems and **2 August 2028**
  for Article 6(1)/Annex I high-risk systems. These enacted dates replace the
  original timetable.
- Article 111(2) provides a transition for certain existing high-risk systems
  tied to significant design changes and a **2 August 2030** deadline for
  high-risk systems intended for public authorities. Its applicability is
  unassessed. Article 111(4) gave providers of qualifying generative systems
  placed on the market before 2 August 2026 until **2 December 2026** to meet
  Article 50(2). AI Act dates do not themselves defer other applicable laws.

## Classification, oversight and AI transparency

- **Classification is purpose-specific.** Article 6(1), refined by
  paragraphs (1a)–(1c), covers an Annex I AI product or safety component
  subject to the specified third-party conformity assessment. Article 6(2)
  covers listed Annex III uses, such as certain essential-public-benefit
  assessments. Procurement is not a standalone listed category; its use
  alone establishes neither high-risk status nor an exemption. Assess each
  system's intended purpose and the provider/deployer roles ([AI Act][ai],
  Articles 3(3)–(4), 6 and Annex III).
- **Annex III exception is conditional.** Article 6(3) requires no significant
  risk of harm to natural persons' health, safety or fundamental rights,
  including by not materially influencing a decision's outcome, **and** at
  least one listed condition: a narrow procedural task; improving completed
  human work; detecting patterns without replacing or influencing a completed
  human assessment without proper review; or a task preparatory to an
  assessment for a listed use. An Annex III system profiling natural persons
  remains high-risk. A provider claiming the exception must document its
  assessment and register under Article 6(4); human involvement alone does
  not establish the exception.
- **High-risk oversight.** Article 13 requires transparency and instructions
  for deployers; Article 14 requires effective oversight proportionate to
  risk, autonomy and context, including, as appropriate, monitoring,
  interpretation, override and safe interruption. Article 26(1)–(2), (5)
  requires instruction-following, human overseers with competence, training,
  authority and support, monitoring and, for specified risks, notification
  and suspension. These provisions do not define L1–L5, universally require
  prior approval of every output or authorise a particular disclosure.
- **Other AI transparency duties.** Article 50(1) requires providers to
  inform natural persons of direct AI interaction unless obvious, subject to
  exceptions. Article 50(2) requires providers of specified synthetic-content
  systems to mark outputs as AI-generated or manipulated in machine-readable,
  detectable form, with exceptions including standard editing or no substantial
  alteration of input data or its semantics. Article 50(4) requires deployer
  disclosure for AI-generated or manipulated text **published to inform the
  public on matters of public interest**; the relevant exception requires human
  review or editorial control **and** a natural or legal person holding
  editorial responsibility.
  Article 50(5) requires clear, distinguishable, accessible information by
  first interaction or exposure. **Inference:** an internal summary is not
  necessarily public-interest publication; a click may not satisfy the
  exception.
- For high-risk Annex III systems making or assisting decisions about natural
  persons, Article 26(11) requires notice to those persons. Article 86 provides
  a conditional explanation right for decisions based on Annex III outputs,
  excluding point 2, with legal or similarly significant effects that the
  affected person considers adverse to health, safety or fundamental rights.
  It is subject to exceptions and applies only where the right is not
  otherwise provided by EU law. Whether either provision applies to a
  particular bidder or decision is unresolved.

## Procurement disclosure and confidentiality

The [EU procurement Directive][directive] applies within its scope, including
relevant thresholds, exclusions and national implementation:

- Articles 18(1) and 21 require transparency and equal treatment while
  protecting information designated confidential, subject to national law
  and the disclosure duties in Articles 50 and 55.
- Article 50(1) requires an award notice sent for publication within 30 days
  **after conclusion** of a contract or framework agreement, subject to
  Article 50(2)–(3) exceptions and grouping. Article 50(4) permits withholding
  specified information for law-enforcement, public-interest,
  commercial-interest or fair-competition reasons.
- Article 55(1) requires prompt notice of decisions to candidates and
  tenderers. Under Article 55(2)(c)–(d), an admissible tenderer can request the
  successful tenderer's name, its tender's characteristics and relative
  advantages, and information on the conduct and progress of negotiations or
  dialogue; the authority must respond within 15 days. Article 55(3) permits
  withholding specified information on the stated grounds. These provisions
  do not establish an unconditional right to every negotiation log.

The current [Estonian Public Procurement Act][rhs], in Estonian, is the text
in force from 1 November through 31 December 2026:

- Section 113(2) makes tenderer names and identifiers public in the electronic
  system at opening, and gives participating economic operators names and
  identifiers, tender values and specified evaluated numerical indicators.
  Section 113(2¹) excepts negotiated procedure without prior publication.
  Sections 47(1), (4) and (5) provide decision notices, including the
  successful tenderer's name and comparative advantages for qualifying
  tenderers, subject to specified withholding grounds; § 47(1) specifies
  three working days from the decision. Section 46(1)–(2) separately governs
  clarification availability and late-request conditions.
- A tender is confidential until the award decision, with disclosure only in
  cases and to the extent provided by the Act (§ 110(5)). Tenderers identify
  and justify trade secrets; § 46¹ protects marked tender content but excludes
  tender prices and specified evaluated indicators from being marked secret.
  In a review, the authority's written response must include documents
  requested by the Review Committee within three working days of receiving
  the application copy; parties' access to filed documents takes account of
  tender confidentiality (§ 194(5), (10)).
- The official [English translation][rhs-en] available for comparison covers
  **1–31 October 2026**, not the current text: for example, current § 47(4)
  adds point 4. The Estonian wording and the relevant procedure, timing,
  recipients and information must be checked before reliance.

## What this does and does not settle for #42

[#42](https://github.com/JoranBergfeld/procurement-automation/issues/42)
permits automatic **required** disclosures under an approved, unambiguous
policy; uncertainty escalates and the basis is recorded. It keeps external
reviewers and courts out of the tenant; authorised staff deliver required
evidence. These project boundaries do not prove a policy is approved or
legally sufficient. Applicable notices may identify another bidder despite
the default confidentiality rule. This note does not choose or approve
autonomous-publication targets or audiences.

The current law, each agent's purpose and roles, disclosure recipients and
exceptions, and any authority to automate release remain unverified for this
system. Work proceeds on the recorded
[classification](../assumptions/ai-act-classification.md) and
[oversight](../assumptions/agent-autonomy.md) assumptions without depending on
legal or operational review. These assumptions are not approval or a legal
determination; a validation owner and trigger are recorded with each one.
Court procedure, data protection and other procurement regimes were not
researched. No later proposal is assumed to be law. The EU consolidations
are documentation aids; the authentic sources include the [original AI
Act][ai-original], [amendment][omnibus] and [original Directive][directive-original].

[ai]: https://eur-lex.europa.eu/eli/reg/2024/1689/2026-07-27/eng
[ai-original]: https://eur-lex.europa.eu/eli/reg/2024/1689/oj
[omnibus]: https://eur-lex.europa.eu/legal-content/EN/TXT/HTML/?uri=CELEX%3A32026R1744
[directive]: https://eur-lex.europa.eu/eli/dir/2014/24/2026-01-01/eng
[directive-original]: https://eur-lex.europa.eu/eli/dir/2014/24/oj
[rhs]: https://www.riigiteataja.ee/public-api/api/v1/akt/103072026007/blob-html
[rhs-en]: https://www.riigiteataja.ee/public-api/api/v1/en/akt/520072026004/blob-html
