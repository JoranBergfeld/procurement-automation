# Research: Estonian eForms rules and publication requirements for an authenticated platform

- **Question** ([#49](https://github.com/JoranBergfeld/procurement-automation/issues/49), follows [#31](https://github.com/JoranBergfeld/procurement-automation/issues/31)):
  - Which current, authoritative Estonian eForms fields and validation rules must the platform's local validator apply?
  - Are machine-readable rules or official profiles available?
  - Which legal publication and sequencing requirements apply when a procurement becomes available to eligible suppliers in an authenticated platform? This includes cases where the notice must also go through TED or the national register (Riigihangete register, RHR).
- **Sources accessed:** 2026-12-02. The Estonian law is the RHS consolidated text in force from 2026-11-01, which includes the November 2026 reform.
- **Out of scope / not done:**
  - No validator was implemented.
  - No public-register integration was designed. How information reaches the register is out of scope for the map, per #31.
  - Nobody was contacted (RTK, MoF, TED helpdesk).
  - This is not legal advice.
- **Hygiene:**
  - Every claim cites [S#].
  - Assumptions are marked **(A)**.
  - Statements that need authority or legal confirmation are marked **(C)**.
  - Translations from Estonian are my own working translations. The Estonian text is authoritative.

## 1. Answer summary

1. **No machine-readable Estonian eForms profile was found.**
   - Binding law delegates Estonian field tailoring to the RHR statute (põhimäärus). RHS § 181(5) says the statute decides which fields that the Commission forms mark optional are mandatory for buyers [S1].
   - The statute only lists data categories "where needed". It has no BT-ID-level matrix [S3].
   - The Ministry of Finance (MoF) says Estonia made per-field choices: each EU-optional field is mandatory, optional or not used. Those choices live in the RHR user interface ("hanke töölehed", procurement worksheets) [S5].
   - No published field list, schematron or SDK-style national profile was found. The official OP eForms SDK contains only EU-level rules [S9][S10].
   - **The exact Estonian field set must be obtained from RTK, the register controller, and MoF (C).**
2. **What the local validator can apply today with authority:**
   - EU eForms rules in Regulation (EU) 2019/1780, as amended by 2022/2303 and 2023/2884 [S6][S7].
   - Their machine-readable form, the eForms SDK: XSD schemas, Schematron in `schematrons/static` and `dynamic`, `fields/fields.json` with EFX constraints, codelists and notice types [S9][S10].
   - Estonian procedure-level checks taken from statute text, such as thresholds, minimum deadlines, the threshold/TED-transmission flag and procedure type [S1].
   - None of these amounts to TED acceptance. TED's Central Validation Service (CVS) always revalidates before publication, so a local pass is only a prediction [S10]. #31 already decided this.
3. **Under Estonian law, legal effect attaches to the register, not to a third-party platform.**
   - A procedure begins with publication of the notice in the register. For an open procedure, that publication is the invitation to tender [S1 § 73].
   - Simple procurement (lihthange) starts the same way [S1 § 125], as does the new simplified utilities/concessions procedure [S1 § 152^1].
   - A contract is void if a required register notice was never submitted, or if the EU-threshold/TED flag was not set when required [S1 § 121(1)].
   - **Authenticated platform availability is not mentioned anywhere in RHS or the statute.** Its legal status is open: it may be an additional channel, "publication at national level", or legally irrelevant. Determining this requires MoF and legal review **(C)**.
4. **Sequencing rules (binding):**
   - For notices above the EU threshold, or ones voluntarily sent to TED, the content must not be published in the register before TED publishes it, or before 48 hours have passed since the Publications Office confirmed receipt [S1 § 82(1^1)][S3 § 16(6)][S8 Art. 52(1)].
   - National publication must not contain information beyond what was sent to TED [S8 Art. 52(2)].
   - The register forwards a defect-free notice to TED no later than the next working day [S1 § 183(1)].
   - Open-procedure deadlines run from dispatch to the Publications Office [S1 § 93].
   - If the platform shows notice content to suppliers before TED or register publication, it could conflict with Art. 52 / § 82(1^1). That depends on whether authenticated availability counts as "publication at national level", which is unresolved **(C)**.
   - The conservative design **(A)** is to make a procurement available on the platform only after the official register publication (or the TED publication it waits for). Platform content should be limited to the registered notice content.

## 2. Binding law

### 2.1 Estonian: Riigihangete seadus (RHS), consolidated text valid 2026-11-01 [S1]

| Provision | Rule (working translation) | Relevance |
|---|---|---|
| § 73(1)–(2) | A procedure (except negotiated without notice) begins with **publication of the contract notice in the register**. In an open procedure, publication of the notice in the register counts as the invitation to tender. | Legal start of the procedure is the register publication, not platform availability. |
| § 74 | To start open, restricted, competitive negotiated, competitive dialogue or innovation-partnership procedures, the buyer submits a contract notice to the register. | Register filing is mandatory. |
| § 45(6) | When submitting the opening notice, the buyer marks whether the value is at or above the international (EU) threshold, or whether it wants voluntary transmission to the Publications Office. | Required field/flag. A deterministic local check is possible. |
| § 76 | A voluntary ex-ante transparency notice must be published at least 14 days before the contract (10 days below the EU threshold). | Timing rule. |
| § 77(1),(3),(9) | Procurement documents must be available electronically, unrestricted and free of charge **from the start of the procedure**. Documents other than the notice may be restricted for confidentiality. If the notice and other documents conflict, the notice prevails. | Authenticated-only access to documents could clash with "unrestricted" **(C)**. The notice text governs. |
| § 82(1^1) | If the value is at or above the EU threshold, or TED transmission is requested, the notice content (including corrections) **is not published in the register before the Publications Office publishes it, or before 48 h after receipt confirmation**. | Sequencing (transposes Dir. Art. 52). |
| § 93 | Open-procedure minimum deadlines (30/35/45 days; 15/25 with a prior information notice or urgency) run from **dispatch of the notice to the Publications Office**. | Deadline computation. |
| § 121(1)–(2) | A contract is **void** if no required register notice was submitted (pt 1), or if the EU-threshold/TED flag under § 183 was missing when required (pt 2). There is an exception for voluntary-notice cases. | Highest legal risk: the platform must not replace the register filing. |
| § 125 | Simple procurement (lihthange): begins with publication of the notice in the register. Minimum deadline is 15 days (goods/services) or 25 days (works) from submission to the register. Standstill is 7 business days. | Deterministic deadline checks. |
| § 152^1 (new) | Simplified procedure for utilities/concessions: begins with publication of the notice in the register; reasonable deadline; 7 business-day standstill. | Same pattern. |
| § 14(1) | Simple-procurement thresholds after the reform: €50k (goods/services), €100k (works), €100k/€500k for utilities, special services €100k, social services €500k. The national "riigihanke piirmäär" is repealed. | Procedure-band checks; see #12. |
| § 181(1),(3)–(6) | The register publishes notices and forwards them to the Publications Office. The buyer is responsible for the correctness of its data. Register data is public unless restricted. **The register statute determines which optional fields of the Commission standard forms are mandatory.** The statute is set by Government regulation. | Legal basis for Estonian tailoring. |
| § 183(1)–(2) | The register controller forwards notice data to the Publications Office, per the Commission standard-forms regulation, **no later than the next working day** after a defect-free notice is submitted, when the value is at or above the EU threshold or the buyer wishes. Contract award notices for framework call-offs are not forwarded. | The official TED route goes through RHR. |
| § 219^3 | Procedures started before 2026-11-01 finish under the old rules. | Version handling. |

The reform amending act [S2] (in force 2026-11-01; § 9(8) from 2027-01-01) does not change §§ 73, 82, 181 or 183.

### 2.2 Estonian: Riigihangete registri põhimäärus (Government regulation no. 137 of 31.08.2017, as amended 2021 and 2023) [S3][S4]

- **§ 6(1):** data is submitted according to the Commission standard notice forms.
- **§§ 9–14:** data categories per notice type, mostly "if needed". This is **not** a BT-level mandatory/optional matrix and does not reference eForms BT IDs.
- **§ 16:**
  - (1) data is submitted via the register website;
  - (3) notices are published at least once per business day;
  - (5) above-threshold or requested notices are forwarded to the Publications Office *before* publication in the register;
  - (6) the 48-hour rule, mirroring RHS § 82(1^1).
- **§ 18:**
  - edits and withdrawal are possible before publication or forwarding;
  - forwarded notices can only be changed after publication;
  - TED-bound notices cannot be changed later than 48 h before the tender deadline.
- **§ 19:** the submitter is responsible for the data. The controller may warn about obvious conflicts.
- **§ 4:** register data has legal meaning to the extent the RHS provides.
- **Controller:** Riigi Tugiteenuste Keskus (RTK) since 2024-01-01; MoF processes data for statistics and supervision [S4].

### 2.3 EU

- **Regulation (EU) 2019/1780** (eForms), amended by 2022/2303 and 2023/2884; consolidated text 2024-11-01 [S6][S7]. Defines the standard forms: Planning, Competition, Direct award prenotification, Result, Contract modification, Change.
  - The Annex marks fields mandatory (M) or optional (O). Mandatory fields can be inapplicable depending on the notice context.
  - **Recital 10:** EU-optional fields "do not need to be displayed to end-users at all … or, on the contrary, may be required mandatorily at national, regional or local level" [S6]. This is what allows Estonia's tailoring.
  - 2023/2884 added forms for notices outside the directives (e.g. below-threshold) and is applicable from 2024-11-01, with a transition to 2025-02-28 [S7].
  - No later amendment was found **(A, verify)**.
- **Directive 2014/24/EU** [S8]:
  - **Art. 51(2),(5):** notices are sent electronically to the Publications Office and published within 5 days. The confirmation of receipt and publication is proof of publication.
  - **Art. 51(6):** voluntary sending of notices that are not required.
  - **Art. 52(1):** notices "and the information contained therein shall not be published at national level before" TED publication, unless no notification has arrived within 48 h after receipt confirmation.
  - **Art. 52(2):** national notices must not contain information other than what was sent to the Publications Office, and must indicate the dispatch date.
  - **Art. 53(1):** "unrestricted and full direct access free of charge" to procurement documents from the date of notice publication. The notice must give the internet address of the documents.
  - **Art. 22(1):** electronic tools "shall not restrict economic operators' access to the procurement procedure".
  - Directive 2014/25/EU Art. 71–73 and Directive 2014/23/EU Art. 33 are the analogues for utilities and concessions **(A, not re-read)**.

## 3. Official guidance (non-binding)

- **MoF presentation "Uued e-vormid riigihangete registris" (M. Tork, 5 April 2023)** [S5]:
  - Estonia uses the Commission eForms for **all** notices published in RHR, above and below the threshold.
  - The register offers 30 e-forms.
  - EU-mandatory fields stay mandatory. For EU-optional fields, "the state decides: mandatory, optional or not used".
  - Buyers enter all data on procurement worksheets; there is no separate notice form.
  - The TED viewer is used for rendering. For above-threshold procurements, a "Valideeri" button runs the TED validation service before sending.
  - The switchover to eForms was 2023-05-12.
  - Contact: riigihanked.riik.ee, register@riigihanked.riik.ee.
- **MoF news "Hanketeated saavad uue e-vormi" (2023-04-06)** [S11] announces the switch.
- **TED / OP eForms documentation** [S10]:
  - TED CVS always validates notices before they are accepted for publication.
  - The SDK Schematron can be reused locally and combined with your own rules.
  - EFX constraints in `fields.json` support live validation.
- **European Commission eForms page** [S12]. A Commission position, also referenced in a governance change request, is that eForms "can – and should – be tailored to national needs" [S13]. That is a secondary EU working-group discussion, not binding law.

## 4. Machine-readable rule availability

| Layer | Machine-readable? | Source | Use in local validator |
|---|---|---|---|
| EU schema (UBL-based XSD) | Yes | eForms SDK `schemas/` [S9] | Structural validation. |
| EU business rules | Yes | SDK `schematrons/static` and `schematrons/dynamic` (`complete-validation.sch`, per-stage files) [S9] | Same rule family as TED CVS. |
| Field metadata, mandatory/forbidden conditions | Yes | SDK `fields/fields.json` (EFX) [S9][S10] | Live and contextual checks. |
| Codelists, notice types | Yes | SDK `codelists/`, `notice-types/` [S9] | Allowed values per notice subtype. |
| SDK version | 1.16.0 latest stable (2026-11-04); 2.0.0-alpha.6 (2026-11-30) is pre-release [S9] | | Pin to the version RHR and TED accept **(C: which SDK versions TED currently accepts and which one RHR uses)**. |
| **Estonian tailoring** (EU-optional fields made mandatory or unused) | **Not found** | Delegated to the statute by RHS § 181(5) [S1]. The statute has no BT matrix [S3]. MoF says the choices exist in RHR [S5]. The SDK has no Estonian profile [S9]. | **Must be requested from RTK/MoF (C).** Until then, treat it as an unknown and do not invent rules **(A)**. |
| Estonian procedural rules (thresholds, deadlines, flags) | No (statute text only) | RHS §§ 14, 45(6), 76, 93, 125, 152^1 [S1] | Encode by hand from the statute, version-dated, with legal review **(C)**. |

## 5. Deterministic local validation vs official TED approval

- **Local validation** (what #31 decided):
  - The platform runs SDK schema, Schematron and EFX rules for a pinned SDK version.
  - It adds the Estonian tailoring once that is obtained, plus hand-encoded RHS procedure checks.
  - The result is deterministic and reproducible. It is the basis for the first-pass KPI and for blocking publication.
- **Official approval** is a separate, external process:
  1. RHR accepts the notice under its own tailored rules.
  2. RHR forwards it to TED by the next working day [S1 § 183].
  3. TED CVS validates it [S10].
  4. The Publications Office publishes it and confirms [S8 Art. 51(5)].
- **Divergence risks:**
  - SDK version drift.
  - Unpublished Estonian tailoring.
  - Rules that require TED-side or contextual data.
  - Human review by the Publications Office.
- A local pass therefore **does not** imply RHR acceptance, TED acceptance or legal compliance [S10]. The buyer remains legally responsible for the data [S1 § 181(3)][S3 § 19].

## 6. Publication sequencing

Statutory order when a register notice is required, which is always the case for procedures with a notice under RHS [S1 §§ 73–74, 125]:

1. The buyer submits the notice to RHR and sets the EU-threshold/TED flag [S1 § 45(6)].
2. **Above the threshold or on request:** RHR forwards the notice to the Publications Office by the next working day [S1 § 183]. RHR publishes the content only after TED publishes it, or 48 h after receipt confirmation [S1 § 82(1^1)][S3 § 16(5)–(6)][S8 Art. 52(1)]. Deadlines run from dispatch [S1 § 93].
3. **Below the threshold:** RHR publishes the notice (at least daily [S3 § 16(3)]). The procedure begins and deadlines run from submission or publication [S1 §§ 73, 125].
4. Documents must be available electronically, unrestricted and free from the procedure start [S1 § 77][S8 Art. 53].

Where an authenticated platform could fit:

| Platform makes the notice available … | Legal status | Notes |
|---|---|---|
| … **before** the RHR filing | **Unresolved; high risk** | The procedure has not legally started [S1 § 73]. If no register notice ever follows, the contract is void [S1 § 121]. |
| … after filing but **before** TED publication or the 48 h limit (above threshold) | **Unresolved** | Could breach Art. 52(1) / § 82(1^1) if authenticated availability counts as "publication at national level" **(C)**. |
| … **after** RHR publication | Lowest risk **(A)** | Content should not exceed the registered/TED notice [S8 Art. 52(2)], and the notice prevails over documents [S1 § 77(9)]. |
| … only to eligible (authenticated) suppliers | **Unresolved** | Could conflict with "unrestricted" access [S1 § 77(1)][S8 Art. 53(1)] and non-restriction of access [S8 Art. 22(1)] if the register notice points only to the gated platform **(C)**. |

## 7. Unresolved interpretation

1. Is making a procurement available to authenticated suppliers on the platform "publication at national level" (Art. 52) or "publication in the register" (§ 82(1^1))? The law names only the register and the Publications Office. **Do not assume either way.**
2. Can the procedure start, invitation or deadline legally be tied to platform availability? On the statutory text, no: they are tied to the register or Publications Office [S1 §§ 73, 93, 125]. Whether the platform could be treated as part of the register is a question for MoF/RTK.
3. Does authentication or eligibility gating satisfy "unrestricted, full, direct, free" access to documents? Does it make a difference whether the register notice links to the platform?
4. Does the Estonian tailoring (optional→mandatory) apply to a platform that does not itself submit to RHR? It binds buyers submitting to the register [S1 § 181(5)], so it is relevant if the platform pre-validates register-bound data **(A)**.
5. How should the platform treat below-threshold national notices that use the 2023/2884 non-directive forms [S7]? Which subtypes does RHR use? **(C)**

## 8. Required authority and legal-review confirmations

- **RTK (register controller), register@riigihanked.riik.ee:**
  - the current per-notice-subtype Estonian field matrix (EU-optional → mandatory/optional/unused), in machine-readable form if one exists;
  - the SDK version(s) RHR uses;
  - whether RHR applies extra national validation rules beyond TED's;
  - whether any API or profile is published.
- **MoF (Riigihangete ja riigiabi osakond):**
  - the legal status of authenticated platform availability against RHS §§ 73, 77, 82(1^1) and 121;
  - whether the statute was amended after 2023 to publish the field list.
- **Legal review (counsel):**
  - the Art. 52 "publication at national level" question;
  - Art. 53 / § 77 unrestricted-access compliance of eligibility gating;
  - the voidness risk (§ 121) of any design where the platform precedes or replaces the register filing.
- **TED / OP helpdesk:**
  - the accepted SDK versions;
  - confirmation that no Estonian national tailoring is registered in the SDK.

## 9. Open verification items

- Whether the RHR statute was amended or re-consolidated after 2024-01-01. Estlex lists 01.01.2024 as the latest version; this is a secondary source **(A)**.
- Whether Regulation 2019/1780 has been amended after 2023/2884 (none found) **(A)**.
- RHR user guides or help pages listing field-level requirements. None were reachable or found in this pass.
- The exact RHR handling of the 48 h rule in practice, and what is visible to whom before publication.
- The utilities (2014/25) and concessions (2014/23) analogues of Art. 52/53 were not re-read here **(A)**.

## 10. Sources

- [S1] Riigihangete seadus, consolidated text RT I, 03.07.2026, 7 (valid 2026-11-01 onwards). https://www.riigiteataja.ee/akt/103072026007 (XML: https://www.riigiteataja.ee/et/akt/103072026007.xml)
- [S2] Riigihangete seaduse muutmise … seadus, RT I, 03.07.2026, 3 (reform act, in force 2026-11-01). https://www.riigiteataja.ee/akt/103072026003
- [S3] Riigihangete registri põhimäärus, Vabariigi Valitsuse määrus nr 137 (31.08.2017), RT I, 01.09.2017, 13. https://www.riigiteataja.ee/akt/101092017013
- [S4] Amendments to [S3]: RT I, 02.11.2021, 1 (https://www.riigiteataja.ee/akt/102112021001) and RT I, 13.04.2023, 1 (https://www.riigiteataja.ee/akt/113042023001; controller RTK from 2024-01-01).
- [S5] Rahandusministeerium, M. Tork, "Uued e-vormid riigihangete registris", 05.04.2023. https://www.fin.ee/sites/default/files/documents/2025-10/Evormid_5.04.2023_M.Tork_.pdf
- [S6] Commission Implementing Regulation (EU) 2019/1780 (eForms), incl. recital 10 and Annex. http://data.europa.eu/eli/reg_impl/2019/1780/oj; consolidated 2024-11-01: https://eur-lex.europa.eu/legal-content/EN/TXT/?uri=CELEX:02019R1780-20241101
- [S7] Commission Implementing Regulation (EU) 2023/2884 (amending 2019/1780). http://data.europa.eu/eli/reg_impl/2023/2884/oj; also 2022/2303: http://data.europa.eu/eli/reg_impl/2022/2303/oj
- [S8] Directive 2014/24/EU, Arts 22, 51, 52, 53. http://data.europa.eu/eli/dir/2014/24/oj
- [S9] OP-TED eForms SDK (repository and releases; 1.16.0 of 2026-11-04). https://github.com/OP-TED/eForms-SDK
- [S10] TED developer documentation: eForms validation. https://docs.ted.europa.eu/eforms/latest/guide/validation.html
- [S11] Rahandusministeerium, "Hanketeated saavad uue e-vormi", 06.04.2023. https://www.fin.ee/uudised/hanketeated-saavad-uue-e-vormi
- [S12] European Commission, eForms. https://single-market-economy.ec.europa.eu/single-market/public-procurement/digital-procurement/eforms_en
- [S13] eForms governance change request #96 (code.europa.eu), quoting the Commission on national tailoring. https://code.europa.eu/eproc/eforms/crs/-/issues/96
