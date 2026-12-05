# Is end-to-end X-Road legally required for supplier-to-government communication?

Supporting research, not a wayfinder research-ticket resolution. Not legal advice.
Researched 2026-12-02 against Riigi Teataja (RT) wording in force on that date. Quotes are the Estonian authentic text; English glosses are mine, not an official translation.

## Question

Under current Estonian law, must every supplier-to-government communication, including a person using the government's web portal over ordinary HTTPS, use X-Road end to end? This note separates:

1. information-system and database exchange;
2. browser-to-portal login and interaction;
3. stricter procurement or e-procurement rules;
4. this project's own end-to-end X-Road constraint ([issue 18 comment of 2026-11-24 16:12Z](https://github.com/JoranBergfeld/procurement-automation/issues/18)).

## Answer

**No universal statutory X-Road-end-to-end rule was found.** RIA describes a state portal through which people and company representatives use X-Road services, but that example alone does not establish compliance for this project's particular portal or procurement.

- **Statutory X-Road scope.** The Act addresses *state and local-government databases* (andmekogud), including exchange with and between state-information-system databases. How those rules apply to a particular system and exchange needs assessment.
- **Human portal use.** The Regulation expressly separates X-Road members, intermediaries and "end users" (lõppkasutajad). It makes the *member's own information system* responsible for end-user authentication and authorisation.
- **Procurement.** The Public Procurement Act (PPA) requires *electronic* communication in the cases described below. I found no X-Road term in the PPA, the e-communication equipment regulation, or the procurement register statute.

**Gap on procurement.** "No X-Road requirement found in the texts read" is not proof that none exists. Procurement legality is not concluded either way. See [Gaps](#gaps-and-what-this-does-not-establish).

## 1. Information-system / database exchange

### Public Information Act (Avaliku teabe seadus, AvTS)

Current wording: [RT I, 30.06.2026, 10](https://www.riigiteataja.ee/akt/130062026010), in force **01.12.2026 – 31.12.2026**.

> Issue 18 links [`130062026009`](https://www.riigiteataja.ee/akt/130062026009). That is the superseded wording, in force 01.10.2026 – 30.11.2026. I read only the current wording, so I did not compare the two. Cite the current id.

§ 43⁹ (Riigi infosüsteemi kindlustavad süsteemid):

- (1) 5): the Government establishes by regulation, as supporting systems for databases, "infosüsteemide andmevahetuskiht" (the information-system data exchange layer).
- (3): "Riigi infosüsteemi kindlustavate süsteemide kasutamine on kohustuslik kõigi riigi ja kohaliku omavalitsuse andmekogude pidamisel."
  - Gloss: use of the supporting systems is mandatory for *maintaining* all state and local-government databases.
- (5): "Andmevahetus riigi infosüsteemi kuuluvate andmekogudega ja riigi infosüsteemi kuuluvate andmekogude vahel toimub läbi riigi infosüsteemi andmevahetuskihi."
  - Gloss: data exchange with, and between, state-information-system databases goes through the data exchange layer.
- (6): "Käesoleva paragrahvi lõikes 5 toodu ei piira andmevahetust infosüsteemide andmevahetuskihil muude juriidiliste isikute vahel."
  - Gloss: (5) does not restrict data exchange over the layer between *other legal persons*.

§ 43² (Riigi infosüsteem): the state information system consists of databases "mis on infosüsteemi andmevahetuskihiga liitunud ja riigi infosüsteemi haldussüsteemis registreeritud". That is, databases joined to the layer and registered.

**Reading.** The cited duty concerns state and local-government *databases*, including exchange with and between state-information-system databases. § 43⁹(6) also permits use of the layer by other legal persons. Neither provision alone determines whether a particular supplier-to-government exchange is covered; I found no AvTS provision requiring every person-to-government interaction to use X-Road.

### Government Regulation No. 105 "Infosüsteemide andmevahetuskiht"

[RT I, 28.04.2026, 13](https://www.riigiteataja.ee/akt/128042026013), wording in force from **01.05.2026**, "hetkel kehtiv" on 2026-12-02. Made under AvTS § 43⁹(1) 5).

- **§ 1(1)**: sets "nõuded infosüsteemide andmevahetuskihile, selle kasutamisele ja haldamisele" (requirements for the layer, its use and its management).
- **§ 2 definitions:**
  - 2): "X-tee liige on asutus või isik, kes on liitunud X-teega".
  - 7): "andmeteenuse vahendaja on X-tee liige, kes võimaldab enda organisatsiooni välisele füüsilisele või juriidilisele isikule juurdepääsu andmeteenusele oma infosüsteemi vahendusel".
  - 8): "andmeteenuse lõppkasutaja on füüsiline isik, kes kasutab andmeteenust X-tee liikme infosüsteemi vahendusel".
- **§ 5(1)–(2)**: joining is by application and a joining agreement with RIA. This procedure alone does not settle whether a particular entity must join under another requirement.
- **§ 8(1)**: a member must install Security Server software and register its authentication certificate.
- **§ 8(3) 4)**: a member must host the Security Server "Eesti Vabariigi jurisdiktsiooni all oleval territooriumil".
- **§ 8(5)**: hosting outside Estonian jurisdiction is allowed only with RIA's permission and subject to independent audit at least every two years.
- **§ 8(6)**: if a member shares its Security Server with another member, it must use an encrypted connection and mutual authentication.
- **§ 12(5)**: "X-tee liige tagab oma infosüsteemi kaudu andmeteenuse osutamisel või kasutamisel osaleva lõppkasutaja autentimise ja autoriseerimise."
  - Gloss: the member guarantees authentication and authorisation of the end user *via its own information system*.
- **§ 13**: a member may give an outside person access to a subsystem only if it has:
  - published an intermediation procedure (vahendamise kord);
  - registered as an intermediary;
  - recorded permission in the service-use agreement.

  The procedure must cover:
  - basis;
  - authentication and authorisation of the intermediated party;
  - log archiving and retention;
  - X-Road message-log archiving.

**Reading.** The Regulation binds *X-Road members* and defines how the layer is used and operated. It does not say that anyone dealing with the state must be a member. It contemplates end users acting through a member's information system and describes conditions for mediation. Whether a particular portal acts as an intermediary, and whether § 13 applies to it, requires assessment. The issue 18 requirement that "a non-X-Road supplier-to-intermediary leg does not satisfy this constraint" is a stricter project constraint than the mediation arrangements contemplated by the Regulation.

## 2. Browser-to-portal login and interactions

No statute or regulation read requires the human-browser-to-portal leg to use X-Road.

- **Regulation No. 105 § 12(5) and § 2 8).** The end user acts through the member's information system. The member authenticates and authorises them.
- **RIA guidance, ["Teenuste vahendamine"](https://abi.ria.ee/xtee/teenuste-vahendamine)** (fetched 2026-12-02). Its own illustration is the state portal:
  - "Paljudel ettevõtetel ega asutustel (riigiportaali puhul ka kodanikel) ei ole oma infosüsteemi, mida X-tee peale suhtlema panna. Loodud on Riigiportaal, mis võimaldab kodanikel ja ettevõtete esindajatel kasutada X-tee teenuseid."
  - Gloss: the portal is an X-Road service intermediary so that people and companies with no system of their own can use X-Road services.
  - It also says mediation may fit where a company uses another protocol such as REST. The mediation service "võib endas sisaldada andmete teisendamist X-tee jaoks sobivale kujule" (may itself convert data into X-Road form). The example is JSON between company and intermediary, X-Road between intermediary and the network.
  - Technical requirement: the intermediary must add client information to messages (third-party representation extension).
- **RIA guidance, ["Majutatud turvaserver"](https://abi.ria.ee/xtee/majutatud-turvaserver)** and ["X-tee liikme kohustused"](https://abi.ria.ee/xtee/x-tee-liikme-kohustused). A member may delegate Security Server tasks to a host, but stays responsible. RIA states that deploying an information system outside Estonia must be coordinated with RIA.

I found no primary source that addresses ordinary HTTPS or TLS browser access to a government portal as a *legal* question separate from the above. That is a gap, and it is not evidence either way. Authentication and electronic-identification law (eIDAS, Estonian identification and trust-service law) was not reviewed.

## 3. Procurement / e-procurement rules

Current Public Procurement Act (Riigihangete seadus, RHS): [RT I, 03.07.2026, 7](https://www.riigiteataja.ee/akt/103072026007), in force **01.11.2026 – 31.12.2026**. The page header reads "Kehtiv sõnastus 31.10.2026 – 30.12.2026", which disagrees by a day with the metadata block. Check the Riigi Teataja timeline.

> Issue 18 links the English translation [`520072026002`](https://www.riigiteataja.ee/en/akt/520072026002). It was in force 13.07.2026 – 30.09.2026 and is superseded. The English translation lags the Estonian wording, and I did not find a current English id.

- **RHS § 45(1)** (amended RT I, 03.07.2026, 3, from 01.11.2026): "toimub kogu riigihankega seotud teabevahetus hankija ja ettevõtja vahel, sealhulgas riigihanke alusdokumentide kättesaadavaks tegemine ning pakkumuse, taotluse ja selgituste esitamine, elektrooniliselt, kui riigihanke eeldatav maksumus on vähemalt võrdne lihthanke piirmääraga."
  - Gloss: all procurement communication between buyer and economic operator is electronic when the estimated value is at or above the simplified-procurement threshold. The term is "electronic", not "X-Road".
- **§ 45(2)**: electronic communication may be dispensed with in listed cases:
  - special tools are needed;
  - non-electronic means are needed for security or sensitivity;
  - the contracting authority negotiates or holds a dialogue (point 5).
- **§ 45(7)**: the contracting authority must ensure "andmete tervikluse ning pakkumuse ja taotluse konfidentsiaalsuse" (data integrity and confidentiality of tenders).
- **§ 45(8)**: the minister makes a regulation on electronic-communication equipment requirements.
- **§ 181**: the Procurement Register is a *database* (andmekogu) for processing procurement data and for "riigihangete ... elektroonilist menetlemist" (electronic handling of procurements).
- **§ 220**: transitional text on electronic communication, historical.
- **Keyword search in the current RHS text (1 Dec 2026 snapshot):** "X-tee" and "infosüsteemide andmevahetuskih" had 0 hits.

**Regulation "Nõuded elektroonilise teabevahetuse seadmele"** ([RT I, 15.08.2017, 3](https://www.riigiteataja.ee/akt/115082017003), no. 61 of the Minister of Public Administration, in force from 01.09.2017, "hetkel kehtiv"), made under RHS § 45(8).

- **§ 2(1)**: the buyer's tools "peavad olema mittediskrimineerivad, üldiselt kättesaadavad ja koostalitlusvõimelised üldkasutatavate info- ja kommunikatsioonitehnoloogia toodetega ega tohi piirata ettevõtjate juurdepääsu riigihanke menetlusele".
  - Gloss: the tools must be non-discriminatory, generally available and interoperable with ordinary ICT products, and must not restrict suppliers' access.
- **§ 3**: functional requirements for receiving offers:
  - exact submission time is identifiable;
  - no access before the deadline;
  - only authorised persons can open and access tenders;
  - breaches or attempts are detectable.
- **§ 5(2)**: where an advanced electronic signature is needed, qualified-certificate-based signatures must be accepted. The wording follows eIDAS and Decision 2011/130/EU formats.

**Procurement Register statute** ([RT I, 13.04.2023, 3](https://www.riigiteataja.ee/akt/101092017013), Government Regulation 137, in force from 01.01.2024, "hetkel kehtiv"):

- **§ 16(1)–(2)**: "Andmed esitatakse registrisse registri veebilehe kaudu" (data is submitted to the register through its web page), and the submitters include the "ettevõtja" (economic operator).
- No "X-tee" or "andmevahetuskih" hits in the text I read.

**Reading.**

- **Affirmative evidence.** Electronic, non-discriminatory, generally available tools that preserve access and confidentiality, and web-page submission to the register, are what the rules describe. A rule requiring suppliers to be X-Road members or to use X-Road end to end would sit uneasily with § 2(1) of the equipment regulation ("üldiselt kättesaadavad"). That is an inference, not a finding: § 2(2) allows non-generally-available tools with an alternative access route.
- **Not established.** This does not establish that the project's design is *lawful* for a particular procurement. I did not review:
  - the pilot's procurement type, thresholds, or whether it would be run under the RHS at all;
  - the e-procurement tool's accreditation or design obligations;
  - tender-document-level requirements a buyer may add;
  - the interaction of the PPA with a bespoke supplier channel.

## 4. This project's constraint vs. law

| Layer | Legal requirement found | Project constraint (issue 18) |
|---|---|---|
| Exchange between state / local-government databases | **Yes.** Must go through the layer (AvTS § 43⁹(3), (5)). | Consistent. |
| Private legal persons' use of X-Road | **Permitted; no universal membership duty found** (AvTS § 43⁹(6); Regulation 105 §§ 5, 13). Individual circumstances need assessment. | "Each supplier must be an X-Road member." A project constraint. |
| Human end user or browser | **No X-Road requirement found.** The member authenticates and authorises the end user (Reg. 105 § 12(5)). RIA's portal example uses an intermediary. | "Non-X-Road supplier-to-intermediary leg does not satisfy." Stricter than law. |
| Procurement communication | **"Electronic"**, with non-discriminatory, generally available, interoperable tools (RHS § 45; equipment regulation § 2). No X-Road term found. | Not stated in sources read. Open. |

- **Consistent with** the issue 18 "Legal validation boundary" comment: no universal statutory X-Road-end-to-end requirement was found.
- **Needs refreshing there:** the Public Information Act and PPA links are superseded wordings (see §§ 1 and 3).
- **Needs correction there:** that comment said Regulation 105 "requires each member to install/register a Security Server (§§2, 8)". Registration of the Security Server is in § 8(1). § 2 only defines terms.

## Gaps and what this does not establish

1. **Procurement legality is not concluded.** No affirmative source says X-Road is required, or forbidden, for supplier communication in a procurement. A statutory or regulatory source requiring or ruling out X-Road for a particular procurement, buyer, or the Procurement Register interface would change this. I did not check Procurement Register technical interface documentation or RIA guidance for a register API on X-Road, or sector regulations.
2. **Browser/HTTPS:** no direct primary source on ordinary HTTPS browser access. The conclusion rests on Regulation 105 § 12(5), the end-user and intermediary definitions, and RIA's mediation page. The legal basis for portal authentication (eID and eIDAS) was not reviewed.
3. **Temporal:**
   - The PIA and RHS wordings read end on 31.12.2026. I did not check for a wording from 01.01.2027.
   - The RHS header displays 31.10/30.12 against the 01.11/31.12 metadata.
   - The English PPA translation is out of date.
   - Re-check Riigi Teataja before relying on these.
4. **Out of scope / not reviewed:** other statutes that may impose X-Road or equivalent requirements on particular buyers or databases (sector registers, EU sources); the foreign-supplier research referenced in issue 18; privacy and security law (GDPR, Cybersecurity Act, ISKE or E-ITS).
5. Page text was read from the rendered Riigi Teataja application. The digitally signed authentic texts were not downloaded.

## Sources

- AvTS (current wording): https://www.riigiteataja.ee/akt/130062026010 (RT I, 30.06.2026, 10; in force 01.12.2026–31.12.2026). Superseded wording cited in issue 18: https://www.riigiteataja.ee/akt/130062026009 (01.10.2026–30.11.2026).
- Regulation No. 105 "Infosüsteemide andmevahetuskiht": https://www.riigiteataja.ee/akt/128042026013 (RT I, 28.04.2026, 13; in force 01.05.2026, currently valid).
- RHS (current Estonian): https://www.riigiteataja.ee/akt/103072026007 (RT I, 03.07.2026, 7; in force 01.11.2026–31.12.2026). Superseded English translation cited in issue 18: https://www.riigiteataja.ee/en/akt/520072026002 (13.07.2026–30.09.2026).
- Equipment regulation: https://www.riigiteataja.ee/akt/115082017003 (RT I, 15.08.2017, 3).
- Procurement Register statute: https://www.riigiteataja.ee/akt/101092017013 (RT I, 13.04.2023, 3).
- RIA guidance: https://abi.ria.ee/xtee/teenuste-vahendamine, https://abi.ria.ee/xtee/majutatud-turvaserver, https://abi.ria.ee/xtee/x-tee-liikme-kohustused.
- Project context: GitHub issue [JoranBergfeld/procurement-automation#18](https://github.com/JoranBergfeld/procurement-automation/issues/18) comments (read via `gh api`; no changes made).
