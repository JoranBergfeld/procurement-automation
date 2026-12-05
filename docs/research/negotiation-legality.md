# Negotiation legality for buyer and supplier agents in Estonian public procurement (#56), with corrections to #11

Ticket: [#56](https://github.com/JoranBergfeld/procurement-automation/issues/56) · Map: [#1](https://github.com/JoranBergfeld/procurement-automation/issues/1) · Revisits: [#11](https://github.com/JoranBergfeld/procurement-automation/issues/11) · Researched: 2026-12-05

> **How to read this file.** It is the research input to the
> [negotiation policy decision](../decisions/negotiation-policy.md), committed
> with its caveats intact. It is not legal advice and it approves nothing. The
> decision is narrower than what this research suggests may be possible: only
> the simple procedure is covered, and only as a synthetic-implementation
> policy pending qualified legal review.
>
> **What was checked, and by whom.** The research agent read the sources and
> wrote the findings. The coordinating agent then independently checked the
> text of the provisions listed under "Review scope" below. On 2026-12-05 the
> implementing agent re-read RHS §§ 52(4), 56(2), 70(2), 70(5), 71(1), 125(4),
> 125(6), 125(9) and 219³ in the
> [official Estonian text](https://www.riigiteataja.ee/public-api/api/v1/akt/103072026007/blob-html)
> and found them as quoted here. Three agent readings are not a legal review:
> no qualified lawyer has reviewed any part of this file, and every other
> finding below is the research agent's alone.
>
> **Corrections to #11.** Section 13 lists them. The line numbers there refer
> to the earlier research branch; the file is now
> [legal-envelope.md](legal-envelope.md), where correction 1 and the missing
> items in correction 11 have been applied and the rest are listed.

**Research date:** 2026-12-05. **Status:** research input, not legal advice, not an approval. **Posture:** negotiation stays fail-closed.

**Review scope:** The coordinating agent independently checked the text of
RHS §§ 52(4), 56(2), 70(2)–(5), 71(1), 125(4), 125(6), 125(9), and 219³,
and Directive 2014/24/EU Article 29(3) and (5). The other findings below are
the research agent's findings and have not received a separate legal review.
Rules differ by procedure; no blanket authorisation or universal set of
negotiable terms should be inferred.

**Labels:**
- **[LAW]**: the text of a primary source I read.
- **[INTERP]**: my reading or inference; needs legal review.
- **[UNVERIFIED]**: not checked against a primary source.

**Issues:** #56 (https://github.com/JoranBergfeld/procurement-automation/issues/56), #11 (https://github.com/JoranBergfeld/procurement-automation/issues/11).

**Glossary:**
- RHS = Riigihangete seadus (Public Procurement Act).
- *hankija* = buyer.
- *hankekord* = the buyer's own procurement rules.
- CPN = competitive procedure with negotiation.
- NPWP = negotiated procedure without prior publication.
- DPS = dynamic purchasing system.

## 1. Summary

1. **Legality for agents is conditional, not established.** The research did not identify an express AI-agent provision in the RHS [search-based finding, see §17]. The buyer's responsibility and an agent's authority require legal review; an agent must not be assumed to have broader authority than the buyer [INTERP].
2. **Open and restricted procedures prohibit negotiation** (RHS § 52(4), § 56(2)). Among the ordinary public-sector procedures examined at or above the EU threshold, negotiation may be possible in:
   - CPN or competitive dialogue, on § 48(3)(2)–(6) grounds;
   - innovation partnership; and
   - NPWP, on narrow §§ 49–50 grounds. Wrongful NPWP can void the contract (§ 121(1)(1)).
3. **In the simple procedure** (from the simple threshold up to the EU threshold), negotiation is allowed only if the procurement documents set out the possibility and its conditions in advance (§ 125(6)). Section 125 does not itself contain § 70's express minimum-requirements prohibition; applicable obligations and safeguards need legal review.
4. **Below the simple threshold** the research did not identify a prescribed RHS procedure. Buyer rules, conflict-of-interest measures, and any applicable statutory or Treaty principles still require verification.
5. **Framework and DPS call-offs:** the research found no express negotiation round in the identified call-off provisions (§ 30(9), § 35). The meaning and limits of tender supplementation (§ 30(3)) and e-auctions (§§ 36–38) need case-specific review.
6. **For the competitive procedure with negotiation (§§ 70–71):**
   - Minimum requirements, award criteria and final tenders are not negotiable.
   - Equal treatment applies.
   - Confidential information must not leak between tenderers.
   - A written, reproducible record is kept.
   - Decisions are reasoned and in writing.
7. **Corrections to #11** (details in §13):
   - (a) § 125(4) specifies 15/25 *days*, not expressly working days; counting and transitional rules need legal review.
   - (b) The non-compliant-tender rule is right but omits the § 48(3)(2)/§ 70(3)–(4) exception and several nuances.
   - (c) It misses the express open/restricted prohibitions.
   - (d) It misses the § 219^3 transitional rule.
8. **Version basis:** RHS redaktsioon 103072026007 (in force 01.11.2026–31.12.2026) applies on 2026-12-05. The 01.01.2027 version differs only in § 9(8) and was not relied on.
9. **Default:** anything unknown, missing or unverified resolves to BLOCK. Nothing here is legal approval.

## 2. Law applicable on 2026-12-05 (temporal basis)

| Source | Version / date | Status on 2026-12-05 and notes |
|---|---|---|
| RHS, Riigi Teataja redaktsioon **103072026007** (RT I, 03.07.2026, 7) | in force 01.11.2026–31.12.2026 | **Applies.** Basis for every § citation below. |
| Amending act RT I, 03.07.2026, 3 (adopted 16.06.2026) | main part in force 01.11.2026; its § 9(8) change in force 01.01.2027 | Applies from 01.11.2026. Repeals § 22, § 15(7)–(8), § 14(2) and Chapter 10 (§§ 213–218). Adds § 152^1 (simplified utilities procedure) and § 119^1 (knowingly false data leads to damages). |
| RHS redaktsioon 103072026008 | from 01.01.2027 | **Not in force.** A programmatic diff of all 1,913 text units against 007 shows one change: § 9(8). The annual plan is published "in the register" instead of "on the buyer's own website". Not relied on. |
| RHS § 219^3 (transitional) | — | Procedures started before 01.11.2026 finish under the text in force until 31.10.2026. A procedure starts with the notice (§ 73(1)); NPWP starts with the invitation to negotiate. Old values: simple tender period 10/15 days, standstill 5 working days, simple thresholds €30k/€60k/€300k. Scope not fully analysed. |
| RHS English translation (RT 511092025003) | stops at 01.09.2025 | Outdated and not authoritative. I used the Estonian text. |
| Directive 2014/24/EU | OJ text; consolidated version in force 01.01.2026 | I compared Arts 18, 21, 26–35, 47 and 72 with the consolidated text: identical. Only Art 4 differs (new thresholds). EUR-Lex labels consolidated texts "no legal effect". |
| Delegated Regulation (EU) 2025/2152 (22.10.2025) | applies from 01.01.2026 (thresholds for 2026–2027) | Applies. I did not check the next revision. |
| AI Act, Regulation (EU) 2024/1689 | general application 02.08.2026 | Applies. |
| Digital Omnibus on AI, Regulation (EU) 2026/1744 | OJ 24.07.2026; in force about 27.07.2026 (inferred from new Art 113 wording) | Annex III high-risk obligations (Chapter III Sections 1–3) apply from **02.12.2027**, so **not yet applicable**. Art 50(1) is unchanged and applies now. Annex III is not amended. |
| GDPR 2016/679; TFEU Art 101 | in force | Apply. |
| Competition Act (KonkS), redaktsioon 111072026141 | 21.07.2026–31.12.2026 | Applies. § 4(1) read verbatim. |
| TsÜS (General Part of the Civil Code Act), 105052022035 | — | Applies. The API labels the group "MITTEJOUS" with no current version although the last amendment took effect 01.02.2023. This is probably a stale label; confirm. |
| HMS (Administrative Procedure Act), 106072023031 | 01.01.2024–31.12.2026 | § 2(2) excludes RHS procurement. A 2027 version (109072026076) exists and was not read. |

## 3. Value thresholds [LAW]

| Band | Supplies and services | Works | Source |
|---|---|---|---|
| Below simple threshold | < €50,000 | < €100,000 | RHS § 14(1) |
| Simple procedure | €50,000 up to the international threshold | €100,000 up to the international threshold | § 14(1), § 15(1) |
| At or above international threshold | ≥ €140,000 (central government) or ≥ €216,000 (sub-central) | ≥ €5,404,000 | § 14(3), § 15(2); Directive Art 4(a)–(c) as set by Reg. 2025/2152 |
| Social and special services | simple threshold €500,000 (social, Annex XIV §§ 1–5) or €100,000 (special, §§ 6–15); EU threshold €750,000 | — | § 14(1), § 15(3), § 126; Art 4(d), unchanged |

**Notes:**
- Values are net of VAT (§ 23). A framework or DPS is valued at its maximum total expected value (§ 23(4)). The valuation method may not be used to evade the rules (§ 23(8)).
- Splitting to evade the rules is prohibited (§ 28(2)).
- The RHS has no central/sub-central split. It points to the Commission's value in § 14(3). The split comes from Art 4 [INTERP].
- Defence and utilities have different simple thresholds in § 14(1). They were not analysed.
- The Ministry of Finance page (fin.ee) confirms the EU values as official secondary guidance.

## 4. Decision matrix: procedure and value band

Default for every row: **BLOCK unless all listed preconditions are evidenced.** Meeting them is not legal approval.

| Band / procedure | Negotiation under the RHS [LAW] | Preconditions | Agent default |
|---|---|---|---|
| **A. Below simple threshold** | The research did not identify a prescribed RHS procedure for this band. The buyer needs a public *hankekord* if yearly planned purchases exceed €80,000 (supplies/services) or €500,000 (works). It must cover below-threshold purchasing and conflict-of-interest measures (§ 9(1), (4)(3), (4)(6), (6)–(7)). Every buyer needs conflict-of-interest measures (§ 9(5)). Voluntary use of statutory procedures is allowed (§ 15(11)). Once started in the register without a duty, the RHS procedure binds (§ 15(12)). | The buyer's current *hankekord* names negotiation for this category and value. The purchase is not registered as an RHS procedure. [UNVERIFIED]: whether § 3 or Treaty principles bind it. | BLOCK unless the clause is identified and logged |
| **B. Simple procedure** (*lihthankemenetlus*, § 125) | § 125(6): "Hankija võib lihthankemenetluse korraldada järjestikuste etappidena või pidada lihthankemenetluses läbirääkimisi, sätestades sellise võimaluse ja tingimused riigihanke alusdokumentides." No list of negotiable terms. No minimum-requirements rule. | The documents state the possibility and conditions. Periods are respected (§ 125(4), (9)). [INTERP] § 70(2), (5), (6^1) and § 71 safeguards are mirrored. | BLOCK without an explicit documents clause |
| **C. Open procedure** (≥ EU threshold) | "Hankijal on avatud hankemenetluses keelatud pidada läbirääkimisi." (§ 52(4)) | — | **PROHIBITED** |
| **D. Restricted procedure** | "Hankijal on keelatud pidada piiratud hankemenetluses läbirääkimisi." (§ 56(2)) | — | **PROHIBITED** |
| **E. CPN** (§§ 67–71, 77) | Allowed on § 48(3) grounds. At or above the EU threshold only (2)–(6): prior tenders all unacceptable; specifications not fixable; nature or complexity; design or innovative solutions; market solutions need adapting. (1) is "value below the international threshold". The buyer may negotiate conforming initial tenders and all further tenders, in stages (§ 70(2)). It may not negotiate award criteria or minimum requirements (§ 70(2), (6^1)). After the end-of-negotiation notice, final tenders are not negotiated (§ 71(1)). | Ground documented (§ 48(3); reportable on request, § 84(1)(7)). Negotiation procedure, stages and minimum requirements set in the documents (§ 77(4)(7)–(8), (5)). Equal treatment (§ 70(5)). Periods respected (§ 94). | BLOCK unless all met |
| **F. Competitive dialogue** (§§ 63–66) | Same § 48(3) grounds. A dialogue "in the form of negotiations" to find solutions (§ 63(1), § 65). Afterwards the buyer may negotiate with the successful tenderer **only to clarify** terms, with no substantial change and no risk of distortion or unequal treatment (§ 66(4); Directive Art 30(6)). | Ground documented. Dialogue rules in the documents. | BLOCK; clarification only after selection |
| **G. Innovation partnership** (§§ 57–62) | § 48(2): the innovative need cannot be met by market products (not value-gated). Negotiation of conforming and further tenders (§ 60(2)). No negotiation of award criteria or minimum requirements. Equal treatment (§ 60(3)); staged (§ 60(4)). "Lõplike pakkumuste üle läbi ei räägita" (§ 61(1)). | § 48(2) ground documented. | BLOCK unless all met |
| **H. NPWP** (§§ 49, 50, 72) | Exceptional. Grounds: no or unsuitable tenders with initial terms not substantially changed (§ 49(1)(1)); sole supplier for technical, exclusive-rights or artistic reasons (§ 49(1)(2)); extreme urgency from unforeseeable events (§ 49(1)(3)); further grounds (§ 49(3)–(6), § 50). The buyer negotiates the contract terms (§ 72(6)). Unlawful use can void the contract (§ 121(1)(1)). Directive Arts 26(6), 32. | A specific ground is documented and reportable (§ 84(1)(7)). | BLOCK; human legal decision first |
| **I. Framework call-off** (§§ 29–31) | The terms "läbirääkim-" do not occur in §§ 29–35 [LAW: negative search]. A single-supplier framework allows asking the tenderer "to supplement" its tender (§ 30(3)). Multi-supplier: mini-competition (§ 30(4)–(9)) with no negotiation round. No substantial modification (§ 30(1); Directive Art 33(2)). | § 30(9) steps followed. A breach voids the call-off unless the notice and standstill were used (§ 31(1)). | BLOCK anything beyond § 30(3), (7), (9) |
| **J. DPS call-off** (§§ 32–35) | Invite **all** admitted operators; tenders due in ≥ 10 days unless longer; **equal period for all** (§ 35(3)); award to the best tender by the notice's criteria (§ 35(4)). No negotiation step. | A breach voids the contract (§ 121(1)(3)). | BLOCK negotiation |
| **K. E-auction** (§§ 36–38) | Allowed in simple, open, restricted, CPN, DPS and framework mini-competition (§ 36(2)). Not for intellectual services (§ 36(3)). Formula disclosed (§ 37(4)); simultaneous invitations (§ 37(3)); bidder identities hidden (§ 37(9)). | Disclosed in the documents. | The only statutory automated price-improvement mechanism I found [INTERP] |
| **L. Special and social services** (§ 126) | Simplified regime. Minimum tender period 10 days (§ 126(6^1)). NPWP grounds in § 126(6). Permitted forms listed in § 126(8) (my extraction was truncated; confirm). | [UNVERIFIED] | BLOCK |
| **M. Concessions, utilities, defence** | Concessions: § 141(6) permits negotiation, with the same bar on award criteria and minimum requirements. Utilities: § 172(1), § 173. **Not analysed.** | — | BLOCK |

## 5. Advance disclosure and permitted terms

**Must be disclosed before negotiating [LAW]:**
- **CPN.** The documents must set:
  - the negotiation procedure and any staged organisation (§ 77(4)(7)–(8));
  - the minimum requirements for negotiable conditions (§ 77(5));
  - that data which cannot be fixed at the start, or is being negotiated, is left out of the documents (§ 77(5)).
  - A staged reduction of tenderers must be pre-announced, and enough tenders must remain (§ 70(6)).
  - Award on initial tenders without negotiation is possible only if reserved (§ 70(7); Directive Art 29(4)).
  - The notice prevails over the documents (§ 77(9)).
  - Directive Art 29(1) requires minimum requirements and award criteria to be indicated.
- **Simple procedure.** The documents set the possibility and conditions (§ 125(6)).
- **Framework mini-competition.** Pre-announced objective criteria, plus a statement of which terms may be addressed (§ 30(7)).
- **E-auction.** Formula disclosed (§ 37(4)).
- **Changes during negotiation.** Simultaneous written notice to all remaining tenderers, no changes to minimum requirements, and sufficient time for new tenders (§ 70(6^1); Directive Art 29(5)). Documents may otherwise be amended only before the deadline (§ 81(1)), and a deadline extension follows (§ 82).

**Not negotiable in the procedures governed by the cited provisions [LAW]:**
- Award criteria and minimum requirements (§ 70(2), § 60(2), § 141(6); Directive Art 29(3)).
- Final tenders (§ 71(1), § 61(1); Directive Art 29(7)).
- Anything beyond clarification with the winner in dialogue (§ 66(4)).
- Substantial modifications at framework call-off (§ 30(1)).

**Permitted terms [INTERP]:** the RHS gives no list. The defensible reading is that only terms the documents designate as negotiable, and that sit outside minimum requirements and award criteria, may be negotiated. A change should not be "substantial" (cf. Directive Art 72(4) by analogy). The agent needs a whitelist derived from the documents. Anything not on it is BLOCK.

## 6. Buyer restrictions and buyer-policy checks

- **Procurement rules.** *Hankekord* duty and content: § 9(1), (4). It is public (§ 9(6)–(7)). The annual plan is published on the buyer's website (§ 9(8)); from 01.01.2027 it goes in the register.
- **Conflict of interest.** Principle in § 3(1)(4), definition in § 4(8), measures in § 9(4)(6) and § 9(5), reportable under § 84(1)(10). Optional exclusion ground in § 95(4)(6). An agent cannot determine conflicts. A human declaration step is needed [INTERP].
- **Market consultation.** Allowed with safeguards (§ 10). This is pre-procedure and is not negotiation.
- **Central and joint buying.** §§ 42–44. A buyer is responsible only for the stages it runs (§ 42(11)), so identify which buyer runs the negotiation stage.
- **Reporting.** The Commission may request a report on every procedure at or above the EU threshold. It covers reasons for reducing candidates, the basis for CPN, dialogue or NPWP, and conflicts and measures (§ 84(1)(3), (7), (10)). Call-offs are excluded (§ 84(2)). The grounds must therefore be documented.
- **Project design.** Per the repo docs, an officer signs the award and the Evaluation Agent only recommends. This is consistent with these checks but is not a finding of legal sufficiency.

## 7. Equal treatment, confidentiality and competition

**[LAW]:**
- **Principles.** § 3(1) sets transparency, verifiability, proportionality, equal treatment, effective competition, avoiding conflict of interest, and value for money. Directive Art 18(1) adds that competition must not be artificially narrowed.
- **Negotiation.** § 70(5) bars discriminatory disclosure and bars giving confidential information to other participants without consent. § 60(3) applies the same to innovation partnership. Directive Art 29(5) says consent is not a general waiver and must refer to the specific information (Art 21).
- **Clarifications and secrets.** Clarifications may not add information needed for tendering (§ 46(3)). Business secrets must be marked and justified (§ 46^1). Price, sub-prices and award-criteria characteristics cannot be secret.
- **Tender secrecy.** Tenders are confidential until the success decision (§ 110(5), § 117(1)). § 45(7) covers integrity and confidentiality. § 45(7^1) forbids looking at tenders before the deadline when value ≥ the simple threshold (call-offs: § 45(7^2)).
- **Exclusion.** Mandatory grounds in § 95(1), including sanctions breach (see also § 114(2^1)). Optional grounds apply only if the documents provide for them (§ 95(4)):
  - (5) a competition-harming agreement or concerted practice;
  - (6) conflict of interest;
  - (7) prior involvement giving an advantage;
  - (9) false data;
  - (10) influencing the buyer, misleading information, or seeking confidential information.
- **False data.** § 119^1 (new) makes a tenderer who knowingly gives false data liable for damages.
- **Competition law.** KonkS § 4(1) prohibits agreements and concerted practices with an anticompetitive object or effect, including "konkurentsi kahjustava teabe vahetamine" (exchange of competition-harming information). TFEU Art 101(1) is the EU counterpart.

**[INTERP]:** algorithmic information exchange between supplier agents, or hub-and-spoke effects through a shared platform or SDK, is a competition-law concern. This is a pointer, not a verified conclusion. Per-tenderer data isolation is the obvious design response.

## 8. Framework agreements, DPS and e-auction call-offs

- **Framework term and parties.** Up to 4 years (§ 29; Directive Art 33(1)). Only identified buyers and framework parties may call off (§ 30(2)).
- **Single supplier.** Terms apply without substantial change (§ 30(1)). The buyer may ask the tenderer "to supplement its initial tender if necessary" (§ 30(3); Directive Art 33(3)).
- **Multi-supplier, incomplete terms.** Mini-competition (§ 30(4)–(5)).
- **Multi-supplier, all terms fixed.** Call-off without competition, or partly by mini-competition (§ 30(6)–(7)).
- **Free-choice call-offs.** Allowed if provided for, each below the simple threshold and ≤ 20% of framework value in total (§ 30(8)).
- **Mini-competition steps (§ 30(9)).**
  - Written invitation to all capable parties.
  - Reasonable deadline.
  - Written tenders, opened only after the deadline for call-offs ≥ the simple threshold (§ 30(9)(3^1)).
  - Award by the stated criteria.
  - **No negotiation round.**
- **Checks and breach.** Exclusion checks apply to call-offs at or above the EU threshold (§ 30(10^2)). An optional 7-day standstill applies (§ 30(11)). A call-off breaching § 30(9) is void unless the notice and standstill were applied (§ 31(1)).
- **DPS.** Follows restricted-procedure rules (§ 32(2)); no cap on admitted operators (§ 32(3)). Admission requests are assessed within 10 working days, or 15 if justified (§ 34(2)). Call-offs follow § 35 (see matrix row J). Directive Art 34.
- **E-auction.** §§ 36–38; Directive Art 35. The simultaneous-invitation, formula-disclosure and identity-hiding rules in the matrix apply, and the auction starts at least 2 working days after invitations (§ 37(6)).

## 9. Supplies, services and works: differences

| Aspect | Supplies / services | Works | Source |
|---|---|---|---|
| Simple threshold | €50,000 | €100,000 | § 14(1) |
| EU threshold | €140,000 or €216,000 | €5,404,000 | Art 4; § 14(3) |
| Simple procedure tender period | ≥ 15 days | ≥ 25 days | § 125(4) |
| Open procedure tender period | ≥ 30 (all-electronic) or ≥ 35 days | ≥ 45 days | § 93(1)(4)–(6) |
| Open procedure shortened (PIN or urgency) | ≥ 15 days | ≥ 25 days | § 93(2) |
| Restricted / CPN / dialogue tenders shortened | ≥ 10 days | ≥ 15 days | § 94(4) |
| NPWP grounds | supplies-only (§ 49(3)); supplies/services (§ 49(4)) | repeat services/works within 3 years (§ 49(5)) | § 49 |
| Contract modification de minimis | 10% | 15% | § 123; Directive Art 72(2) |
| Simple procedure extra provisions | — | for works ≥ €500,000, §§ 115 and 122 also apply | § 125(5) |
| Lot derogation | lots < €80,000 | lots < €1m | § 28 |
| E-auction | not for intellectual services | works with design elements flagged [UNVERIFIED] | § 36(3) |

## 10. Agent versus human negotiation

| Topic | Basis | Agent consequence |
|---|---|---|
| RHS is silent on AI | **[LAW]** No AI vocabulary in the RHS. Duties fall on the *hankija*. | **[INTERP]** The buyer stays accountable. Log which agent acted and under what authority. |
| Written, reproducible record | **[LAW]** Tenders in written reproducible form (§ 111(1)). Written invitations (§ 69), change notices (§ 70(6^1)) and end notice (§ 71(1)). | **[INTERP]** Capture agent messages that function as these. No ephemeral channels. |
| Oral channels | **[LAW]** Oral communication only for non-essential elements, with documentation (§ 45(5)). The electronic-communication duty does not apply to the negotiation or dialogue part (§ 45(2)(5)). This is not a ban on electronic channels. | **[INTERP]** Keep all traffic on one logged channel. Treat live voice modes as BLOCK for essential terms. |
| Tender secrecy | **[LAW]** § 45(7), (7^1). | **[INTERP]** The agent needs a hard time gate on opening tenders. |
| Decisions | **[LAW]** Reasoned written decision (§ 114(1)); notify within 3 working days (§ 47(1)). | **[INTERP]** The agent may draft. The record should be attributable to the officer. |
| Periods and standstills | **[LAW]** Unaffected by speed (§§ 93–94, 120, 125(4), (9)); deadlines may not be shortened (§ 82(4)). | **[INTERP]** Calendar checks are required. |
| Simultaneity | **[LAW]** § 70(6^1). | **[INTERP]** Bilateral agent threads create equal-information risk. Broadcast changes in one controlled step. |
| AI Act Art 50(1) | **[LAW]** AI systems interacting directly with natural persons must make clear they are AI, unless obvious. Applies now. | **[INTERP]** Relevance to agent-to-agent flows is unclear. Disclose if a human converses with an agent. |
| AI Act classification | **[LAW]** Annex III has no procurement or negotiation entry. The Omnibus does not amend Annex III. Annex III duties apply from 02.12.2027. | **[UNVERIFIED]** Classifying a specific agent function needs analysis. I did not analyse Art 5 content. |
| GDPR Art 22 | **[LAW]** The right not to be subject to solely automated decisions with legal or similarly significant effects. Exceptions for contract necessity, authorising law with safeguards, and explicit consent. | **[INTERP]** Assess whether a solely automated decision has the specified effects on an identifiable natural person, including where they act for an organisation. Officer sign-off does not by itself settle the question. |
| Competition law | **[LAW]** KonkS § 4(1)(4); TFEU Art 101. | **[INTERP]** See §7. |
| Supplier agent's authority to bind | **[LAW]** A tender is a binding declaration valid 3 months (§ 110(1), (1^1)). | **[UNVERIFIED]** Civil-law representation rules were not checked. The buyer cannot verify supplier internals, so require identity and mandate evidence. |

**Supplier-side checks:**
- the supplier was invited to negotiate;
- it accepts all document conditions (§ 110(3));
- it has no collusion or information exchange (KonkS § 4; § 95(4)(5));
- it does not seek confidential information (§ 95(4)(10));
- eligibility and exclusion are clear (§ 95(1), § 114(2^1));
- false-data liability is understood (§ 119^1, § 95(4)(9)).

## 11. Period counting

**[LAW]:**
- The RHS has no counting rule and no cross-reference to TsÜS or HMS.
  - "tööpäev*" appears 52 times and no working-day definition exists.
  - "kalendri*" and "puhkepäev*" appear 0 times.
  - "riiklik* püha*" appears once (§ 92(2)).
- HMS § 2(2) excludes RHS procurement, so HMS § 33 does not govern.
- TsÜS Part 6:
  - § 135(1): a period starts the day **after** the fixing event, unless otherwise provided.
  - § 136(6): a day-period's due date is its last day.
  - § 137(1): it expires at 24:00 on that day.
  - § 136(8): a due date for a declaration or performance falling on a public holiday or day off moves to the next working day.
- Regulation (EEC, Euratom) 1182/71 (Directive recital 106 says it applies to the Directive's time limits):
  - Art 3(1): the event day is not counted.
  - Art 3(3): periods include holidays and weekends unless expressly excepted or **expressed in working days**.
  - Art 3(4): a last day on a holiday or weekend moves to the end of the next working day.

**Reference table (unit = "calendar" where the RHS says "päeva" without "töö-"):**

| Period | Value | Unit | Source |
|---|---|---|---|
| Simple procedure tender period | ≥ 15 (supplies/services) or ≥ 25 (works), from register submission | days; calendar-day interpretation needs review [INTERP] | § 125(4) |
| Simple procedure standstill | 7 | **working days** | § 125(9) |
| Open procedure tenders | ≥ 30/35; works ≥ 45; shortened ≥ 15/≥ 25, from Publications Office submission | days | § 93(1)–(2) |
| Restricted / CPN / dialogue requests | ≥ 30 | days | § 94(1)(2) |
| Tenders after invitation | ≥ 25 (all-electronic) or ≥ 30; shortened ≥ 10 (supplies/services) or ≥ 15 (works) | days | § 94(3)–(4) |
| Standstill above EU threshold | no consent before 14 days after the notice | days | § 120(2) |
| Framework call-off standstill (optional) | 7 | days | § 30(11) |
| DPS call-off tender period | ≥ 10, equal for all | days | § 35 |
| Special / social services | ≥ 10 | days | § 126(6^1) |
| Clarifications; decision notices | 3 | working days | § 46; § 47(1) |
| Tender validity; extension offers | 3 months; ≥ 10 days before expiry, answered in 5 working days | — | § 110(1^1); § 112 |

**[INTERP]:**
- "päeva" means calendar days. The RHS says "tööpäeva" where it means working days, and TsÜS and Regulation 1182/71 are consistent with this.
- Whether TsÜS applies to RHS procedural deadlines by analogy is unsettled. Whether the Regulation's weekend roll-over applies to national simple-procedure periods is also unsettled. § 136(8) speaks of declarations and performance, not procedural deadlines.
- § 92(2) (Mon–Fri excluding public holidays, 9:00–16:00 for tender deadlines) sits in Chapter 2 and is not listed in § 125(5).
- The e-procurement register applies its own deadline validation. I did not verify its algorithm.
- **Conservative method for minimum periods (floors):** day 1 is the day after the event. If the last day falls on a weekend or holiday, compute both readings and use the later end.

## 12. Non-compliant tenders

| Context | Rule | Source |
|---|---|---|
| General | The buyer rejects ("lükkab … tagasi") a tender that does not meet the documents' conditions, where requested clarifications are not given, or where conformity cannot be assessed unambiguously. It **may** ("võib") accept a tender with no substantive deviations. Conditional tenders are not allowed. The decision is reasoned and written. A rejected tenderer leaves the procedure. | § 114(1)–(2), § 110(3) |
| Open / restricted | No negotiation at all. | § 52(4), § 56(2) |
| CPN | Negotiate only tenders declared conforming, plus all further tenders. Minimum requirements are never negotiated. **Exception:** after a prior open or restricted procedure with only unacceptable tenders (§ 48(3)(2), (4)), a public-sector buyer may continue as CPN. It negotiates only with non-excluded, qualified tenderers whose tenders meet **formal** requirements. Those tenders need not meet all document conditions. This needs a documented decision, and § 70(6)–(7) do not apply. | § 70(1)–(4); Directive Art 26(4)(b), Art 29(3), (7) |
| NPWP route | Allowed if all tenders are non-conforming (§ 49(2) definition) and the initial terms are not substantially changed. The Directive says "not suitable". | § 49(1)(1); Directive Art 32(2)(a) |
| Reverse procedure | From 01.11.2026 the buyer may check conformity only for the tender it intends to award, and must ensure no contract is concluded with a non-conforming tenderer. Use in negotiated procedures is [UNVERIFIED]. | § 114(1^1) |
| Simple procedure | §§ 85, 110–112, 114–117, 119 apply unless the documents provide otherwise. The limits of such variation are unestablished. | § 125(5) |
| Case law | *Nordecon*, C-561/12 (5 Dec 2013, Estonian reference, **Directive 2004/18/EC** Art 30(2)), ¶¶ 37–39: negotiation of tenders that do not meet mandatory technical specifications is not allowed. This is predecessor-directive case law. The 2014/24 counterparts are Art 29(3) and (7). | EUR-Lex 62012CJ0561 |

## 13. Corrections to #11

Line numbers refer to `research/legal-envelope.md` on branch `research/legal-envelope`, as read on 2026-12-05.

| # | #11 claim | Primary-source reading | Verdict |
|---|---|---|---|
| 1 | L33: simple-procedure tender period "≥ 15 working days (supplies/services) or 25 (works) since 1 Nov 2026". | § 125(4) says "15 päeva" and "25 päeva", counted "hanketeate registrile esitamisest arvates"; it does not say working days. The calendar-day interpretation is [INTERP] and the counting rules need review. | **Incorrect attribution.** The separate 7-working-day standstill is correctly expressed (§ 125(9)). Add the § 219^3 transitional rule and the §11 counting caveat. |
| 2 | L34: non-compliant tenders cannot be negotiated into compliance (*Nordecon*). | Right in substance (§ 70(1)–(2), § 114(2), § 110(3); Directive Art 29(3), (7)). | **Correct but incomplete.** Cite *Nordecon* as 2004/18 Art 30(2) case law. Add the § 48(3)(2) / § 70(3)–(4) exception, the § 114(2) "may accept" nuance, the § 49(1)(1) NPWP route, § 114(1^1) and the § 125(5) variation. |
| 3 | L12: negotiation allowed only if the documents reserve it and set conditions; equal treatment required. | § 125(6) confirms the first part. "Equal treatment" is an inference from § 3. | **Correct.** Label the second part as inference. |
| 4 | L33: the Act does not expressly forbid negotiating minimum requirements; "borrow § 70". | True for § 125. Borrowing § 70 is interpretation. | **Accurate.** Mark as [INTERP]. The A-list "treat as forbidden" is consistent with fail-closed. |
| 5 | L14 / L36: framework "supplement" (§ 30(3)). | Consistent. § 30(9) has no negotiation round. Call-off tenders are opened only after the deadline (§ 30(9)(3^1)). "läbirääkim-" does not occur in §§ 29–35. | **Correct.** Add these points. |
| 6 | L38: DPS has no negotiation and an equal period for all. | § 35(3)–(4). | **Confirmed.** |
| 7 | L26: "87 → 50 days". | The figure comes from a Riigi Teataja summary (`.../seaduse_kokkuvote/2566`). It is not law. | **Do not cite as law.** |
| 8 | L24: EU thresholds €140,000 / €216,000 / €5,404,000 / €750,000. | Verified (Directive Art 4 as set by Reg. 2025/2152; consolidated 01.01.2026). | **Confirmed.** |
| 9 | L5 / L94: English translation adjusted by hand. | I checked the Estonian consolidated text 103072026007. The cited items match. | **Confirmed.** The official English version is outdated. |
| 10 | A-list item 2 (L95): the simple procedure does not import § 70(2). | Confirmed in § 125(5). | **Confirmed.** |
| 11 | (missing) | Open § 52(4) and restricted § 56(2) expressly prohibit negotiation. At or above the EU threshold, CPN needs a § 48(3)(2)–(6) ground. | **Add.** |

## 14. Post-award modification and transitional notes

- **§ 123** allows these without a new procurement:
  - non-material changes;
  - de minimis changes up to 10% (supplies/services) or 15% (works), staying below the threshold;
  - changes clearly provided for in the documents;
  - complementary supplies and unforeseeable circumstances (up to 50%);
  - supplier substitution.
- **§ 123(5):** notice within 30 days (item 76 of the amending act changed "ten" to 30). It applies to the simple procedure (§ 125(8)) and special services (§ 126(10)).
- **Directive Art 72** is identical in the consolidated text. Para 4 defines "substantial" (different character; opens the door to other tenderers; shifts the economic balance to the contractor; considerably extends scope; replaces the contractor). Para 5: otherwise a new procedure is required.
- **Implication [INTERP]:** a negotiation outcome that would be a substantial modification if made after award should not be negotiated before award. The agent needs a "substantial change" gate.
- **§ 219^3:** for any procedure started before 01.11.2026, use the old rules.

## 15. Uncertainties requiring legal or authority review

1. Whether § 70's minimum-requirements and equal-treatment rules bind the simple procedure by analogy, and how far the documents may vary §§ 110–117 under § 125(5).
2. The legal basis for counting "päeva" periods (TsÜS by analogy; Regulation 1182/71 via recital 106), and whether weekends or holidays move the end of a period.
3. The TsÜS "MITTEJOUS" status quirk.
4. How each buyer's *hankekord* restricts below-threshold negotiation.
5. Whether the § 3 principles, and the EU Treaty cross-border-interest doctrine, bind purchases below the simple threshold.
6. Whether an AI agent may act for the buyer at all; AI Act classification; Art 50(1) in agent-to-agent settings; GDPR Art 22 for natural-person suppliers.
7. A supplier agent's authority to bind its principal (§ 110).
8. Competition-law risk from algorithmic information exchange.
9. How the § 45(2)(5) negotiation exemption interacts with logging and register duties, and whether A2A over X-Road satisfies the § 45(8) regulation (not read).
10. Whether § 48(3)(1) is reachable below the EU threshold only through voluntary Chapter 2 use (§ 15(11)).
11. Whether § 114(1^1) can be used in negotiated procedures.
12. The 01.01.2027 changes: only § 9(8) in the RHS; HMS 2027 not read.
13. The scope of § 219^3.
14. Utilities (Directive 2014/25), defence (2009/81) and concessions were not analysed.
15. Whether a given procedure's "negotiation" step is a negotiation within the Act or only a clarification.

## 16. Fail-closed gate checklist (proposed checks only)

Each gate applicable to the selected procedure must pass; not all cited
provisions apply to every procedure. UNKNOWN, MISSING or unverified resolves
to BLOCK. Passing the gates would only mean a human legal reviewer can be asked
to consider the case; it is not approval.

| # | Gate | Source |
|---|---|---|
| 1 | Legal version for the procedure date identified. No future version relied on. § 219^3 checked for procedures started before 01.11.2026. | §2 |
| 2 | Procedure type identified from the published notice or documents, and allowed at this value. Open and restricted always BLOCK. | § 52(4), § 56(2), § 48 |
| 3 | Estimated value documented and no splitting. | § 23, § 28 |
| 4 | Above-threshold CPN or dialogue: § 48(3) ground documented. NPWP: § 49/§ 50 ground documented. | § 48, § 49, § 84(1)(7) |
| 5 | Negotiation possibility and conditions stated in the documents. | § 77(4)(7)–(8), § 125(6), § 70(6)–(7) |
| 6 | Lock on minimum requirements and award criteria. | § 70(2), (6^1), § 77(5) |
| 7 | Tenders declared conforming, or the § 70(3)–(4) decision documented. | § 114, § 70(1)–(4) |
| 8 | Simultaneous written notice to all remaining tenderers. | § 70(6^1) |
| 9 | Confidentiality and no-disclosure controls active. | § 70(5), § 46^1, § 110(5), § 45(7), (7^1) |
| 10 | Final-tender cut-off enforced. | § 71(1), § 61(1) |
| 11 | Buyer's *hankekord* and conflict-of-interest measures checked. | § 9, § 3(1)(4) |
| 12 | Reasoned written decision. Notice, standstill and voidness checks done. | §§ 47, 114, 120, 125(9), 30(11), 121 |
| 13 | Framework and DPS call-offs: no negotiation beyond § 30(3), (7), (9) and § 35. | §§ 30, 35 |
| 14 | Agent controls: logged channel, per-tenderer isolation, officer sign-off, disclosure where a human converses with an agent. | §10 |

**Observation for maintainers (no change made):** in the draft `NEG-001` and `NEG-002` contracts, a DISCLOSURE state would map to § 77(4)(7)–(8) and § 125(6). PROHIBITED would map to § 52(4), § 56(2), minimum requirements, award criteria and final tenders. This matches the repo's current `legal_permission: not-established` state.

## 17. Confidence limitations

- **Extraction.** I read RHS text through the Riigi Teataja public API HTML in memory. Amendment markers were stripped, and I re-read each cited section after cleaning. For any citation used in a formal legal opinion, re-check against the authoritative page.
- **Translations** of Estonian text are my working translations.
- **Search-based negatives** (no AI vocabulary; "läbirääkim-" absent from §§ 29–35) are only as strong as term search.
- **Case law.** Only *Nordecon* was read. I did not verify SAG ELV, Manova, pressetext, Coopservice, Simonsen & Weel, Telaustria or SECAP. I found no VAKO or Supreme Court ruling on agent-run negotiation, but my search was not exhaustive.
- **Guidance.** Ministry of Finance and VAKO guidance was read only for thresholds.
- **Not fetched or read:** Anti-Corruption Act, Public Information Act, Archives Act, Personal Data Protection Act, X-Road rules, the § 45(8) regulation, and AI Act Art 5 content.
- **Not analysed:** utilities, defence and concessions.
- **Version status:** EUR-Lex consolidated texts carry no legal effect. The AI Omnibus entry-into-force date is inferred.
- **Overall:** I am a research agent. Nothing here is legal advice.

## 18. Primary-source links

**Estonian law (Riigi Teataja):**
- RHS in force: https://www.riigiteataja.ee/akt/103072026007
- RHS 01.01.2027 version (flag only): https://www.riigiteataja.ee/akt/103072026008
- Previous RHS version, 01.10.2026–31.10.2026: https://www.riigiteataja.ee/akt/103072026006
- Amending act RT I, 03.07.2026, 3: https://www.riigiteataja.ee/akt/103072026003
- TsÜS: https://www.riigiteataja.ee/akt/105052022035
- HMS: https://www.riigiteataja.ee/akt/106072023031
- Konkurentsiseadus: https://www.riigiteataja.ee/akt/111072026141

**EU law (EUR-Lex):**
- Directive 2014/24/EU: https://eur-lex.europa.eu/legal-content/EN/TXT/HTML/?uri=CELEX:32014L0024
- Directive 2014/24/EU, consolidated 01.01.2026: https://eur-lex.europa.eu/legal-content/EN/TXT/HTML/?uri=CELEX:02014L0024-20260101
- Delegated Regulation 2025/2152: https://eur-lex.europa.eu/legal-content/EN/TXT/HTML/?uri=CELEX:32025R2152
- *Nordecon* C-561/12: https://eur-lex.europa.eu/legal-content/EN/TXT/HTML/?uri=CELEX:62012CJ0561
- Regulation 1182/71: https://eur-lex.europa.eu/legal-content/EN/TXT/HTML/?uri=CELEX:31971R1182
- AI Act: https://eur-lex.europa.eu/legal-content/EN/TXT/HTML/?uri=CELEX:32024R1689
- AI Digital Omnibus, Regulation 2026/1744: https://eur-lex.europa.eu/legal-content/EN/TXT/HTML/?uri=CELEX:32026R1744
- GDPR: https://eur-lex.europa.eu/legal-content/EN/TXT/HTML/?uri=CELEX:32016R0679
- TFEU Art 101: https://eur-lex.europa.eu/legal-content/EN/TXT/HTML/?uri=CELEX:12016E101

**Secondary, official or institutional (not law):**
- Ministry of Finance: https://www.fin.ee/kasulik-teave-oigusaktid
- European Parliament legislative train, AI Omnibus: https://www.europarl.europa.eu/legislative-train/package-digital-omnibus/file-digital-omnibus-on-ai
- Riigi Teataja summary cited by #11 (not law): https://www.riigiteataja.ee/et/seadus/seaduse_kokkuvote/2566

## 19. Closing

- Nothing in this artifact is legal approval.
- No code, policy, issue or live system was changed.
- The research-agent report was preserved in the session files and edited to
  clarify the scope and limitations identified in the coordinating review.
- Do not assume negotiation is permitted where its legality has not been established.