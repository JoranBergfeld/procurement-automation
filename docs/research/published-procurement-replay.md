# Published-procurement replay: what public Estonian sources can and cannot support

Ticket: [#145](https://github.com/JoranBergfeld/procurement-automation/issues/145). Research date: 2026-12-06 (every source below was accessed that day).
Audience: the repository and product owners deciding whether and how to run a retrospective replay, and whoever finalises the [draft enquiry](published-procurement-replay-request.md) (not sent) to the Ministry of Finance and RTK.
Status: research input only. It is not a decision, a licence, a legal assessment or permission to process data. The related [partial decision record](../decisions/published-procurement-replay.md) is pending the owner's ratification.

- **Question.** Can already-published Estonian procurements be replayed end to end (structured need, published notice, synthetic supplier responses derived from the published documents, the real award criteria, then comparison with the published outcome, with no seeded offers) [S2]? Which stages are observably public, under what terms, and where offers and evaluations are not public, what would have to be requested from the Ministry of Finance (MoF) and RTK?
- **Sources accessed:** first-party public material only: the Public Procurement Register (RHR, *Riigihangete register*) website and its public (non-secure) web interface, its open-data files, the national open-data portal record, RTK's published download restrictions, and TED's legal notice and developer guidance. No account, login, secure API or account-gated view was used. No procurement document was downloaded. Nobody was contacted and nothing was sent.
- **Not done (marked [U] where it matters):** TED coverage of the five candidates; the primary law texts on Riigi Teataja; decisions of the Public Procurement Review Committee (VAKO); the content of any procurement document or clarification thread; the eForms SDK; the register's website terms of use. This is a feasibility check on five procedures, not a survey. It does not establish that any procurement or record has been fully examined.
- **Hygiene for this public repository ([S1]):** the note contains no bidder or winner names, no persons, no bid content, no raw records and no credentials. A candidate is identified by its public reference number, internal register ID and public link. Values of identity fields are not recorded. Replay data must stay outside this repository (§10).
- **Not legal advice.** Nothing here is a compliance determination. Points that need confirmation by the authority or counsel are marked **(C)**. Estonian text is authoritative. Translations, including paraphrases of the register's help text, are my own working translations.
- **Tags:** **[V]** observed first-hand in a first-party source on 2026-12-06; **[calc]** my count or arithmetic from observed data; **[I]** inference; **[U]** unknown or not verified in this research; **(C)** needs confirmation from the authority or counsel.
- **Abbreviations:** RHR, the Public Procurement Register; RTK, the State Shared Service Centre; VAKO, the Public Procurement Review Committee; RHS, the Public Procurement Act; CN, contract notice (call for competition); CAN, contract award notice.

## 1. Answer (TL;DR)

1. **Notice and outcome metadata were observed; offer and evaluation content were not.** For five varied, pre-reform procedures the register's public interface showed the contract notice, an inventory of public procurement documents, the award criteria (types and weights captured for four of the five), and post-award outcome data (contract award notice and contract record: number of tenders, contract status, and cost captured for three of the five) [V][S6][S7]. It showed no offer content and no evaluation record. The anonymous tender list has identity, date and flag fields only. The register's help text says opened-tender data goes to tenderers, outcome documents are restricted and contract documents are not public [V][S5] (§7). Document and Q&A contents and reuse terms remain unverified.
2. **A published outcome is not access to offers.** Outcome data can include a winning amount, tender count and contract record. It does not give the competing offers, their scores or the evaluators' reasoning. A replay can therefore use the published outcome only as a plausibility anchor: are the published criteria applied as published, is the price in the right range, is the supplier count plausible. It cannot score the accuracy of the system's evaluation against what really happened [I] (§8).
3. **The sample is weak at testing judgement.** Four of the five candidates have a single criterion of type COST at weight 100, which I read as price or cost only [I]. Three received one tender, one received two and one received five [V]. The fifth candidate (306402) has two criteria whose types and weights were not captured [U]. That fits the 87% price-only share in the repo's baselines [S9][S10] (not re-verified here). A candidate that combines weighted quality criteria with several tenders has not been found, and how many exist is unknown [U]. The five came from a one-off convenience pool of 46 procurements and are not representative (§3).
4. **These candidates predate the reform.** The RHS reform took effect on 2026-11-01 [S11]. All 46 procurements in my pool predate it [calc]. I did not search for post-reform candidates [U]. Replaying pre-reform cases would need to account for rules that have since changed [I].
5. **Terms are only partly settled.** The register's open data (notices and search results) is under CC BY-SA 4.0 according to RTK's download restrictions (PDF created 2026-11-23) and the national open-data portal record, while the register's in-app help text and web-app constants still say version 3.0 [V][S3][S4][S5][S8]. Procurement documents and Q&A text are not listed in the portal record, and I found no licence or reuse terms for them [U]. I found no term on use as input to a hosted AI model [U]. Whether share-alike reaches a derived replay dataset is open (C). RTK also sets request and download limits (§5.2).
6. **Personal data and confidentiality are real limits.** Public records carry tenderer organisation identifiers, and several fields can carry personal data: a contact-person field in the dispute list, committee-member free text and Q&A free text [V][S5][S7]. Actual offers may contain business secrets and staff data [I]. This public repository must not contain personal data, supplier bids or procurement audit records [S1]; synthetic suppliers must be fictional [S2][S15] (§6).
7. **RTK sets volume limits.** The five candidates list 56 public files in total [calc], fewer than RTK's daily allowance of 100 files [S4]. The files were not downloaded, and terms, access, size, pacing and personal-data conditions still need assessment.
8. **Ground-truth access remains a blocker.** Section 9 identifies questions for MoF and RTK. Nothing has been requested or sent. The existing [draft enquiry](published-procurement-replay-request.md) asks about sources, terms and process and requests no records [S14]. Non-public material remains outside the authorised scope.

### Options this evidence leaves open

This note does not choose between them. The partial decision record takes the request route and leaves a replay to future conditions [S15]; the evidence here is consistent with that.

| Option | What it can exercise | What must be settled first | What it cannot show |
|---|---|---|---|
| **Public-source replay with synthetic suppliers** | The published criteria, synthetic responses, review and comparison mechanics, and plausibility of the outcome | Document and Q&A terms, hosted-model processing (C), an owner-approved external data environment [S15], suitable product support, candidate completeness and personal-data screening | Accuracy against real offers or agreement with the buyer's human evaluators |
| **Draft enquiry** | Identifying public sources, terms and the process for any permitted historical material | Owner review and a confirmed recipient before sending | A replay or permission to obtain restricted material |

Any use of non-public material would require a separate owner decision and authorisation; it is not part of this work.

## 2. What the replay chain needs, and what is public (stage matrix)

Stage names follow the product vocabulary in the [glossary](../../GLOSSARY.md) [S16] where it has one. All observations were made on 2026-12-06 on the five candidates in §3 or on the 2026-11 open-data files, unless stated.

| Stage | Observed availability | Limits and unknowns |
|---|---|---|
| **1. Structured need** | Not published as such. The closest public proxies are the notice and the procurement documents. Turning them into a structured need is a modelling step of ours [I]. The buyer's internal case limits are not public by definition [S16]. The notice's estimated value is public [V][S6]. | The buyer's internal decision to initiate and any internal budget limit are unobservable [I]. |
| **2. Contract notice (CN)** | Public without credentials as monthly XML [S6] and per procedure in the web interface [S7]. In the 2026-11 CN file one in-memory count found about 906 notices, 1,913 lots, 2,712 award-criterion weight parameters and 1,954 call-for-tenders document references [calc, approximate]. Fields seen: contract-folder ID (join key), lots, CPV, estimated value, deadlines, appeal terms. The eForms XSD applies from 2023-05-12; earlier notices use schema 2.0.9 [V][S5 `openData.title`]. All five candidates had a CN. National (non-EU) notices are present: 306402 is flagged `isEuNotice=false` [V]. | The link pattern behind the document references was not verified [U]. Field completeness varies: the one CAN I sampled had a blank statistics code and blank contact fields [V]. |
| **3. Procurement documents (specification, conditions)** | Help text: base documents are public in announced procedures and only for selected enterprises in unannounced ones. A "restricted" availability type (for example state secrets) means the files are not uploaded at all [V][S5 `procurementDocument.visibility`, `procurementObject.documentAvailabilityType`]. Inventory (metadata only) for the five candidates: 7, 6, 5, 29 and 9 public files; formats pdf, docx, xlsx, rtf, xml and zip [V]; 56 files in total [calc]. | No file was downloaded, so whether the specifications are detailed enough to drive synthetic suppliers is unknown [U]. Content licence and copyright status unknown [U] (C). |
| **4. Amendments and versions** | The register keeps procedure versions. Candidate 306928 shows 11 versions and six CN versions between 2026-03-03 and 2026-04-29 [V][S7]. | Whether superseded document versions stay retrievable, and carry timestamps good enough to rebuild what suppliers knew at the submission deadline, was not determined [U]. |
| **5. Clarification Q&A** | Rules: in an announced procedure in the "started" state, answers must be public; messages about a specific tender are receiver-only; enterprises are told not to put their names in message text [V][S5 `procurement.communication.answer.visibility`, `procurement.communication.new.visibility`]. The communication endpoint returned 200 with the element tree and flags only, and `canSeeSender=false` was observed [V][S7]. | **Thread content was not retrieved.** Two PDF-export requests returned HTTP 412 and a per-message endpoint exists in the web-app code but was not called [V][S8]. Whether Q&A text is public in practice, how complete it is and under what terms: unknown [U]. |
| **6. Award criteria and scoring method** | Criteria types and weights are public in the CN XML and in the web interface's evaluation view. All five report the method `relative_weighting`; four have one COST criterion at weight 100 [V][S7]. Help text: criteria "assessed by the contracting authority" are scored in other buyer-specified documents, not in the register worksheet; the "maximum weighting range" and "decreasing order of importance" methods are not evaluated in the register; without a price criterion the total price shows 0.00 [V][S5 `procurement.evaluation.labels.award_criteria_weighting`, `headers.tender-evaluation`]. | The scoring rubric for buyer-assessed criteria lives in documents that were not read [U]. The register's automatic "least is best" price formula changed on 2026-05-12 [V][S5 `procurement.evaluation.title`]. A candidate evaluated before that date presumably used the earlier formula [I], whose details were not read [U]. |
| **7. Supplier offers** | **Not observed in the public views checked.** The anonymous tender list exposes organisation identity fields, a submission date and flags (joint tender, adjusted tender, auction tender, partial-info, lot count, whether a responsible person exists). It has no price, score or document fields [V][S7]. Opened-tender data is shown to tenderers, in open, restricted, competitive-negotiation, competitive-dialogue and innovation-partnership procedures [V][S5 `procurement.applications.title_open_tenders`]. | Account-gated views were not used. Whether RTK holds offer data in structured form for electronically submitted tenders is an inference [I] and unverified [U]. |
| **8. Evaluation record and award decision** | **Not observed in the public views checked.** Outcome documents default to the internal team; after the decision notification they become "restricted", visible to participants the buyer selects. Decisions are notified within three working days (RHS § 47(1), as cited by the register). Commission membership is free text [V][S5 `procurementDocument.visibility`, `headers.outcomeDocuments`, `additionalData.commissionMembers`]. | A public narrative may exist in a review decision where a dispute exists (stage 11) [I][U]. |
| **9. Contract award notice (CAN)** | Public as monthly XML [S6] and per procedure [S7]. In the 2026-11 sample the notice carries a total amount and, per lot, a result code, received-submission statistics, the winning tender's payable amount and a settled-contract reference [V]. | Non-winning offers are not in it [V]. Whether lowest and highest received tender values are populated was not captured [U]. The winner's identity is in the XML and must not be recorded or reused (§6). Completeness varies (blank statistics code in the one CAN sampled) [V]. |
| **10. Contract record and contract documents** | The web interface shows contract status, cost and tender statistics: offer count, SME, EU and non-EU split, electronic offers [V][S7]. Contract documents are not public; adding them is voluntary [V][S5 `contracts.documents.header`]. | Cost is recorded only as a coarse band in this note, and its VAT basis was not checked [U]. Contract status code LO was not decoded [U]. |
| **11. Reviews and disputes** | Candidate 306928 lists two disputes with submission and review dates; the dispute list carries a contact-person field (§6) [V][S7]. The web-app code references a decision-file endpoint for disputes [V][S8]. | That endpoint was not called. VAKO decisions (availability, redaction, whether they disclose scores, terms) were not checked [U]. Disputed procedures are a small, non-random subset (299 review applications in 2025 [S12], not re-verified) [I]. |

## 3. Candidate notices (feasibility shortlist)

**How the five were chosen.** A search of the register's public interface with the publication window set to 2026-03-02 to 2026-03-03 returned 46 procurements [V]. By status code: 25 on fulfilment (13), 17 fulfilled (19) and 4 ended (91) with no contract, so 42 of 46 reached a contract [calc]. By procedure code: open (A) 18, simple (LM) 11, VO 8, PD 5, MS 2, not proclaimed (T) 2 [V]. One of the 46 had any dispute entry [V]. I took five for variety (supplies, services, works; open and simple; one to five tenders) and probed each read-only and at metadata level: shape of responses, no document download, identity values not recorded. The pool is a convenience sample. Listing a candidate here is not a recommendation to use it and not a determination that its content may be reused (C).

**Links.** The public deep link is `https://riigihanked.riik.ee/rhr-web/#/procurement-ref/{reference}`. I verified the route in the web-app code [S8] and that each reference resolves to an internal ID through the public interface [V][S7]. I did not open the rendered pages [U].

### 3.1 Identification and shape

| Ref (public link) | Internal ID | Type / procedure | Tenders received | Award criteria |
|---|---|---|---|---|
| [306402](https://riigihanked.riik.ee/rhr-web/#/procurement-ref/306402) | 9947104 | supplies / open (A) | 2 | 2 criteria; types and weights not captured [U] |
| [306897](https://riigihanked.riik.ee/rhr-web/#/procurement-ref/306897) | 9993784 | works / simple (LM) | 1 | 1 criterion, COST, weight 100 |
| [306959](https://riigihanked.riik.ee/rhr-web/#/procurement-ref/306959) | 9999924 | services / open (A) | 1 | 1 criterion, COST, weight 100 (EUR) |
| [306928](https://riigihanked.riik.ee/rhr-web/#/procurement-ref/306928) | 9996724 | services / open (A) | 5 | 1 criterion, COST, weight 100 (unit price, euro per km) |
| [306979](https://riigihanked.riik.ee/rhr-web/#/procurement-ref/306979) | 10001184 | supplies / open (A) | 1 | 1 criterion, COST, weight 100 (EUR) |

### 3.2 Stage coverage observed

| Ref | Notices | Public documents (inventory only) | Anonymous tender list | Contract record | Disputes |
|---|---|---|---|---|---|
| 306402 | CN and CAN listed, dates not captured; `isEuNotice=false` | 7; three inspected by subtype: procurement passport, ESPD, criterion question [I] | 2 entries, flagged partial info | Concluded (SO); 2 tenders, both flagged SME; value not captured | none listed |
| 306897 | CN 2026-03-03; CAN 2026-04-02 | 6, about 537 KB (4 pdf, 1 rtf, 1 xml) | none returned (a simple procedure may not expose a list [I]) | SO; 1 tender; band EUR 50k to 140k | none |
| 306959 | CN 2026-03-03; CAN 2026-04-09 | 5, about 5.9 MB (zip, xml, 3 pdf) | 1 entry | status LO (not decoded [U]); 1 tender; band EUR 10k to 50k | none |
| 306928 | 11 versions; CN ×6 from 2026-03-03 to 2026-04-29; CAN 2026-12-01 | 29, about 8.1 MB (mostly docx and xlsx, one pdf; includes criterion forms) | 5 entries (one carries a joint-bid key [I]) | SO; no value shown; 5 tenders | 2 listed: submitted 2026-04-26, review 2026-04-29; submitted 2026-07-30, review 2026-09-01 |
| 306979 | CN 2026-03-03; CAN 2026-03-26 | 9, about 459 KB | 1 entry | SO; 1 tender; band EUR 10k to 50k | none |

Value bands are coarse bands of the contract cost as displayed; the VAT basis is unknown [U]. Document subtype codes seen across the candidates: HANKEPASS (procurement passport), HINDAMISKRITEERIUMID (evaluation criteria), VASTAVUSTINGIMUSED (conformity conditions), ESPD_XML2, CRITERION_QUESTION; the glosses are mine [I].

**Code legend** (from the web app's own constants [V][S8]). Type: E works, A supplies, T services, S social, R special. Procedure: A open, LM simple, VO (constant name MICRO_PROCUREMENT), T not proclaimed, P restricted, M mini; PD and MS are unknown [U]. Procurement status: 11 begun, 12 on evaluation, 13 on fulfilment, 19 fulfilled, 31 awaiting contract, 91 ended, 92 annulled. Contract status SO is "Sõlmitud" (concluded).

### 3.3 Replay value of each (inference)

- **306928** is the richest: five tenders, 29 files, a version history and disputes. It is also unit-rate price-only and carries the highest personal-data and confidentiality exposure (§6). A published review decision may exist for its disputes, which is untested [I][U].
- **306402** has two tenders and a multi-criterion set, so it is the best remaining prospect for a weighted test, but its criteria are unknown [I][U].
- **306897, 306959 and 306979** have one tender and a price-only criterion. There is nothing to rank. They are usable at most for rebuilding a need, the criteria and the notice.

## 4. Per-source coverage, terms and limitations

| Source | Coverage observed [V] | Terms or licence as stated | Limits and open points |
|---|---|---|---|
| **RHR open-data XML, CN and CAN** [S6] | Anonymous HTTP 200. Portal record: dataset from 2017-09-01, refreshed daily [S3]. Months 2026-10 and 2026-11 sampled. HEAD sizes: CN 2026-10 about 36.6 MB, CAN 2026-10 about 31.8 MB, CAN 2026-11 about 28.7 MB, CN 2026-11 about 31.8 MB. English text where the buyer supplied it, from 2024-04-11 [S5 `openData.title`] | CC BY-SA 4.0 per [S3] and [S4]; the in-app help text says 3.0 [S5][S8]. RTK download restrictions apply [S4] | Notices only: no tenders, no evaluation. Large files; range requests are ignored by the server. Schema changed 2023-05-12. Field completeness varies. Meaning of eForms notice subtype 33 (seen in the CAN) not verified [U] |
| **RHR public web interface, per-procedure views** [S7] | Anonymous 200 after the standard anonymous session (§11): search, procedure identifier and versions, notices, evaluation criteria, document inventory, tender list, participants, contract, disputes, communication tree | The portal record lists search results for procurements, contracts and disputes within the dataset [S3]. It does not say the same of every per-procedure view [U]. RTK's limits [S4]: unclear whether they cover these endpoints [U] | Programmatic use of this interface is not documented as a supported channel (C). Endpoints are not versioned documentation and can change without notice [I] |
| **Procurement document files** | Inventory only (§3.2); nothing downloaded | None found; not listed in the portal record [S3] [U] (C) | May embed third-party material [I]. Help text describes availability as free and unrestricted, which is about access, not reuse rights [S5 `procurementObject.documentAvailabilityType`] [I] |
| **Clarification Q&A** | Element tree and flags only; PDF exports returned HTTP 412 | None found [U] | Thread content, completeness and licence unknown [U]. Free text may hold personal data (§6) |
| **Anonymous tender list** [S7] | Identity, date and flag fields only (§7) | None found [U] | Holds legal-entity identifiers; values must not be recorded. No price or score |
| **Contract record and CAN** [S6][S7] | Result code, winning amount, tender statistics, contract status and cost | The portal lists notices and contract search results within the open-data dataset [S3]; the applicable terms for particular content require confirmation (C) | Contractor identity must not be recorded. Statistics fields can be blank |
| **Register help-text service** [S5] | 405 entries; the source of the visibility rules used here | None stated. I paraphrase and cite field codes | Guidance can lag the system; the 3.0 versus 4.0 licence mismatch shows it can [I] |
| **National open-data portal record** [S3] | Publisher RTK; access public; updated daily; coverage from 2017-09-01; licence CC BY-SA 4.0; record updated 2026-12-01; applicable legislation: Open Data Directive. Lists eForms notices (English where supplied), search results for procurements, contracts and disputes, and procurement plans. Does not list procurement documents | Licence field: CC BY-SA 4.0 | Describes the dataset, not the content licence of each document. Contact route: the register's functional mailbox (not used) |
| **RTK "Restrictions on downloading data" (PDF)** [S4] | English and Estonian versions, created 2026-11-23 | The restrictions themselves (§5.2) | The operator may block addresses and amend the terms. Whether a repository URL satisfies the user-agent contact requirement is unknown [U] |
| **TED** | Its developer guidance describes anonymous search, notice downloads and fair-use limits [V][S18]. The related #149 assessment sampled notices for baseline coverage [S19]. The five candidates were not checked on TED [U] | The legal notice permits reuse of procurement notices unless otherwise noted; it separately specifies CC BY 4.0 for editorial content and CC0 for SIMAP metadata [V][S17] | Third-party and personal-data rights may apply [S17]. Candidate coverage and terms for linked procurement documents remain unknown [U]. Sequencing rules are in [S13] (not re-verified) |
| **Riigi Teataja (primary law)** | Not read [U] | Not read [U] | RHS section numbers in this note are as cited by the register's help text or by repo notes [S11][S13] (not re-verified) |
| **VAKO decisions** | Not checked [U] | Not checked [U] | A dispute decision-file endpoint is referenced in the web-app code [S8] but was not called |
| **eForms SDK and codelists** | Not used here [U] | Not checked [U] | Code meanings seen in XML (for example a result code `selec-w`) were not verified |
| **Register website terms of use** | No page located [U] | Unknown [U] | Ask RTK (C) |

## 5. Licence and terms analysis

### 5.1 Open data (notices and search results)

- RTK's restrictions PDF says the open data is under CC BY-SA 4.0 and that reuse, including commercial reuse, is allowed if the register is acknowledged and the licence indicated [V][S4]. The portal record gives CC BY-SA 4.0 for the distribution [V][S3]. The in-app help text (`openData.whatIsOpenData`) and a constant in the web app still point to version 3.0, with an Estonian legal-code link [V][S5][S8].
- Reading: 4.0 is the later and more explicit statement from the publisher and operator [I]. The version and scope discrepancy should be put to RTK (C). I did not read the licence texts [U].
- **Share-alike.** Whether a replay dataset that adapts notice content (a structured need, synthetic responses derived from it) must itself carry the same licence, and whether database rights are engaged, is a legal question (C). Keeping replay data unpublished and outside the repository reduces exposure but does not settle it [I]. If any replay output is ever to be published, settle the licence consequence first (C).

### 5.2 RTK's download restrictions [S4] (paraphrased)

- One concurrent connection; at most one API request per 5 seconds (720 per hour) and 1,000 per day.
- Document downloads: at most one per 10 seconds, and at most 100 files or 2 GB per 24 hours.
- Store results locally and avoid repeated downloads; large requests preferably outside business hours; use an identifiable user agent with contact details.
- Prohibited: continuous downloading of the whole register or any part of it, unjustified repeated identical requests, circumventing technical restrictions, overloading the service.
- The restrictions say they do not limit onward reuse under the open-data licence. The operator may block addresses and amend the terms.

### 5.3 Procurement documents and Q&A text

Not listed in the portal record's contents [S3], and no licence or reuse statement was found in the sources read [U]. Documents are authored by contracting authorities or their consultants and may embed third-party material such as standards, drawings or templates [I]. The licence of the open-data notices cannot be assumed to extend to them (C). Generating synthetic supplier responses from a document may also raise a derivative-work question (C).

### 5.4 Processing by a hosted AI model

None of the sources I read mentioned AI or model processing as far as I noted, and I did not search them exhaustively for such terms [U]. Whether CC BY-SA, RTK's restrictions or any document terms permit sending content to a hosted model is unknown (C). The draft enquiry asks this [S14].

### 5.5 Terms are in flux

The restrictions PDF is dated 2026-11-23 and the help text lags the portal record on the licence version [V]. Re-check the terms at the time of any use [I].

## 6. Personal-data and confidentiality limits

This repository must not contain confidential source material, personal data, supplier bids or procurement audit records [S1]. For a replay: use published content only, keep synthetic suppliers fictional, and screen any retrieved text for personal data before storing it in the external environment or passing it to a model (C).

| Where seen | Kind of data (field type only) | Concern |
|---|---|---|
| Anonymous tender list [S7] | Tenderer organisation name and registry code; flags for a responsible person and a team member | Legal-entity identifiers. A sole trader may be a natural person [I]; I did not check whether any appears [U]. Bidder identity must never enter the repository |
| Contract record and CAN [S6][S7] | Contractor identity; the CAN XML names the winning tenderer | As above |
| Dispute list [S7] | Contact-person field; dispute object texts | Personal-data indicator; values not recorded |
| CN XML [S6] | A technical-committee-person family-name element appeared once in the 2026-11 CN file (value not recorded); buyer contact fields were blank in the one CAN sampled | Personal data can sit in notices; one sample cannot show how often |
| Evaluation commission | Free-text commission members [S5 `additionalData.commissionMembers`] | Personal names (C) |
| Q&A | Message text; the sender is not shown publicly (`canSeeSender=false`); enterprises are told not to put names in messages [S5] | Residual risk in free text |
| Procurement documents | Not read | Typically staff names, contact details and signatures [I] |
| Actual offers (not observed in public views) | May contain business secrets, staff CVs, references or financial data [I] | Among the most sensitive material; confidentiality rules need assessment (C) |

- Disclosure of tenderers' data is not universal. The register has a defence and security option under which a buyer may withhold it (RHS § 113(2) and § 175(6), as cited by the register) [V][S5 `generalInfo.isTenderersDataDisclosed`, `generalInfo.tenderersDataNonDisclosureReason`].
- "Published" does not by itself remove data-protection or confidentiality obligations [I] (C).

## 7. Evidence about access to offers and evaluations

| Evidence | What it shows | Source |
|---|---|---|
| Anonymous tender-list entry keys: procurement ID, tender ID, reference, submission date, organisation fields, application and co-tenderer flags, adjusted and auction flags, partial-info flag, lot count, responsible-person flag. No price, score or document fields | Public view names who tendered and when, nothing about content [V] | [S7] |
| `procurement.applications.title_open_tenders` | Opened-tender data is shown to tenderers, in listed procedure types only; in other procedures the buyer notifies participants of the decision | [S5] |
| `procurementDocument.visibility` | Outcome documents default to the internal team, then become restricted to buyer-selected participants | [S5] |
| `contracts.documents.header` | Contract documents are not public; adding them is voluntary | [S5] |
| `procurement.evaluation.labels.award_criteria_weighting` | Buyer-assessed values are entered in other documents, not the register worksheet | [S5] |
| Portal record content list | Notices, search results and plans; no tenders or evaluations | [S3] |
| CAN structure | Winner's amount and statistics; no losing offers | [S6] |
| Evaluation view | Criteria and method; no per-tender score field was noted | [S7] |

**Conclusion.** No offer content or its scoring was obtained from the public views checked [V]. This does not exclude other public channels, such as VAKO decisions or TED records for these cases, which were not checked [U]. Account-gated register views exist for participants and are out of scope; they were not used.

## 8. What a public-data replay can and cannot show

**Could, if the content is available and the terms, product support and external environment are approved (§5 and [S15]):**

- Reconstruct a structured need from a real notice and its documents, and test whether the product's need and criteria model can represent real requirements, including unit-rate pricing such as euro per km (306928).
- Apply the real published criteria and weights to synthetic responses and check the evaluation mechanics. Note the register's own price formula changed on 2026-05-12 [S5].
- Check the plausibility of synthetic prices against the published contract band and winning amount, and of the synthetic supplier count against the published tender count.
- Run the supplier-agent, supplier offer review and comparative offer evaluation path on real requirement text rather than fictional text [S15][S16].

**Cannot:**

- Measure accuracy against real evaluation. There are no real offers, scores, disqualifications, ties or rankings. The published winner is one data point, and synthetic suppliers are not the real bidders [I].
- Show whether the buyer's human evaluators would have agreed with the system.
- Replay qualitative scoring unless the candidate has such criteria and its documents state the scoring method [U].
- Reproduce clarification-driven changes unless Q&A and amendments are retrievable as at the deadline [U].
- Generalise: the sample is a convenience pool of pre-reform procurements, and three of five had one tender.

**Design risks:**

- *Outcome leakage.* If a synthetic supplier or the evaluator sees the CAN or the contract value, the comparison is circular. Keep inputs (need, notice, documents, Q&A and criteria as at the deadline) apart from outcome (CAN, contract, disputes) until the comparison [I].
- *Time reconstruction.* Rebuilding what suppliers knew at the deadline needs version history and timestamps whose availability is unknown [U].
- *Single-tender cases* give no ranking to compare; *price-only cases* test arithmetic and compliance rather than judgement.
- *Pre-reform rules.* A candidate under the old thresholds and procedure types may not be representable under post-reform case limits [S11] (not re-verified).

**Candidate admission checklist (feasibility, not legal):** (1) CN, documents, criteria and CAN retrievable and dated; (2) terms for the documents, and for hosted-model processing, confirmed (C); (3) tender count recorded, with multi-tender and weighted-criteria cases preferred where available; (4) Q&A retrievable; (5) personal data screened out of retained inputs; (6) pre- or post-reform status recorded; (7) source, version, date and terms statement recorded for every item.

## 9. Questions for MoF and RTK

The [draft enquiry](published-procurement-replay-request.md) [S14] asks for public-source coverage, document and Q&A terms, the licence-version discrepancy, supported automated access and the process for any authorised historical information. It asks for links and conditions, not records. It has not been sent; the recipient and responsible decision-maker are unconfirmed.

Non-public offers and evaluations remain out of scope. Any future access would require a separate owner decision, authority and legal review, privacy and confidentiality safeguards, and an approved external environment. A pseudonymised extract must not be assumed to be anonymous. A privacy-preserving example or schema may be a less sensitive alternative, but its suitability and terms are unknown (C).

## 10. Handling rules for any replay data (outside this repository)

These extend the partial decision record [S15] and [S1]. They are research recommendations, not approvals.

1. **Outside the repository, access-controlled.** Raw notices as downloaded, documents, Q&A, any offers or evaluation material, supplier responses generated from them and run logs live only in an owner-approved external store. The repository may hold this note, the method, non-identifying aggregate results, public reference numbers and a sanitized pointer (opaque dataset ID, owner, date).
2. **No copying into issues, PRs, workflow artifacts or logs,** and no screenshots of register pages that show tenderer or contact fields.
3. **Public content only.** No account-gated views, no secure API, and no route RTK has not confirmed (§11).
4. **Respect RTK's limits** [S4]: an identifiable user agent with real contact details, request spacing, daily caps, local storage instead of re-download, and off-hours for bulk files.
5. **Record provenance** for every item: source URL, retrieval date, version and the terms statement relied on.
6. **Keep inputs and outcome apart** until the comparison (§8).
7. **Screen for personal data** before storing or sending text to a model: contact fields, signatures, committee names and Q&A free text (C). Synthetic suppliers are fictional; never reuse a real tenderer's name or content.
8. **Hosted-model processing only once permitted** (C) (§5.4).
9. **Re-check RTK's terms** at the time of use [S4].
10. **Do not publish** replay results beyond agreed aggregates until the licence consequence (§5.1) is settled (C).

## 11. How the sources were accessed (conduct disclosure)

- **Scope.** Public pages and endpoints only. No account, login or secure-API endpoint was used, and no account-gated view was opened. Nobody was contacted, including the mailbox in [S3].
- **A 401 and the anonymous session.** A first request to the public search endpoint without session cookies returned HTTP 401. The public web application obtains an anonymous session (cookies plus an anti-forgery token) when a visitor loads it. I obtained the same anonymous session and repeated the request, which returned 200. This is how the web application itself calls these endpoints. Whether RTK intends third parties to call web-interface endpoints programmatically is not stated in the sources I read (C). I do not recommend building a replay pipeline on them until RTK confirms; the documented open-data files are the safer route.
- **Volume.** About 70 requests to the register's public interface (search, per-procedure metadata, help text, static web-app files), three HEAD requests, two monthly open-data downloads (one CN and one CAN file, about 60 MB, processed in memory and not saved to this repository), and a few fetches of RTK's PDF and the portal record. I paced later calls deliberately to respect RTK's 5-second limit, but no timing log is available and some early exploratory calls may have been closer than that, so treat the exact spacing as unknown [U]. The daily caps (1,000 requests; 100 document files) were not approached, and no procurement document file was downloaded; the two open-data XML files above were the only bulk downloads. The time of day was not controlled, although RTK prefers large requests outside business hours [S4].
- **Two requests failed.** The Q&A PDF-export requests returned HTTP 412. I did not retry or probe further.
- **User agent.** Requests identified themselves as `procurement-automation-research/0.1 (+https://github.com/JoranBergfeld/procurement-automation)`. RTK asks for contact details in the user agent [S4]; whether a repository URL satisfies that is unknown [U].
- **Storage.** Nothing from the sources was written to this repository beyond this note: reference numbers, counts, field names and short paraphrases.

## 12. Unverified or unknown

- TED coverage of these candidates and terms for their linked procurement documents [U].
- Primary law: RHS provisions on publication, tender confidentiality and access to procurement documents; Public Information Act; Personal Data Protection Act and GDPR; Copyright Act; Commercial Secrets Act. Names are for orientation; no text was read [U] (C).
- Content licence and reuse terms of procurement documents and Q&A text, and the register's website terms of use [U] (C).
- Q&A thread content and completeness [U].
- The content of any procurement document, and so whether technical documents are rich enough to drive synthetic suppliers [U].
- Criteria types and weights for candidate 306402, and whether any weighted, multi-tender candidate exists in the pool [U].
- Whether superseded document versions and upload timestamps are retrievable [U].
- VAKO decisions: availability, redaction, whether they disclose scoring, and their terms [U].
- Whether RTK intends programmatic third-party use of the web-interface endpoints [U] (C).
- Which licence version governs (4.0 or 3.0) and for which content [U] (C).
- Meanings of procedure codes PD and MS, contract status LO and eForms notice subtype 33; completeness of fields such as the CAN statistics code [U].
- Whether RTK holds offers or evaluation worksheets, in what form and for which procedures [U].
- Whether a repository URL satisfies RTK's user-agent contact-detail requirement [U].
- Whether the candidate links render as expected in a browser [U].
- Representativeness: one convenience pool [U].

**Suggested next verification steps (not done), in order of value:**

1. Counsel reads the relevant primary law and confirms the terms questions in §5.
2. If the owner decides to send the draft enquiry [S14], confirm the recipient and contact route.
3. A human reviewer opens the five public pages in a browser, confirms the links render and reads one Q&A thread. No document should be downloaded for replay until the terms are confirmed (C).
4. Check TED coverage and terms for above-threshold candidates.
5. Look at the public review decision linked from 306928, if any, to see whether it discloses scoring detail and under what terms.
6. Find at least one candidate with weighted quality criteria and three or more tenders, and complete the criteria for 306402.
7. Re-check RTK's terms at the time of use.

## 13. Sources

Accessed 2026-12-06 unless stated. Repo notes are cited for context and were not re-verified here.

- [S1] `AGENTS.md` (repo root): rules for this public repository, including no confidential source material, personal data, supplier bids or procurement audit records. [Link](../../AGENTS.md).
- [S2] GitHub issue #145, read-only: https://github.com/JoranBergfeld/procurement-automation/issues/145.
- [S3] National open-data portal record for the register: https://andmed.eesti.ee/api/datasets/slug/riigihangete-register (JSON; the record's own `updatedAt` is 2026-12-01).
- [S4] RTK, "Restrictions on downloading data" (PDF created 2026-11-23): English https://pilv.rtk.ee/s/PYDfWnpbtE6qbtF; Estonian https://pilv.rtk.ee/s/ZwoD8NLEnH7D5iK.
- [S5] Register help-text service (405 entries, cited by field code): https://riigihanked.riik.ee/rhr/api/public/v1/help-text/values.
- [S6] Register open-data files: CN `https://riigihanked.riik.ee/rhr/api/public/v1/opendata/notice/{YYYY}/month/{M}/xml`; CAN `https://riigihanked.riik.ee/rhr/api/public/v1/opendata/notice_award/{YYYY}/month/{M}/xml`. Months 2026-10 (HEAD only) and 2026-11 sampled. The access page named in [S3] is https://riigihanked.riik.ee/rhr-web/#/open-data (JavaScript-rendered; not opened).
- [S7] Register public web interface, base `https://riigihanked.riik.ee/rhr/api/public/v1` (non-secure endpoints only): `search/procurements`, `search/frequent`, `procurement/{ref}/identifier`, `procurement/{id}/proc-versions`, `proc-vers/{oldId}/notices/basic-info`, `proc-vers/{oldId}/evaluation`, `proc-vers/{oldId}/documents/general-info`, `procurement/{id}/tender`, `/participants`, `/contracts`, `/disputes`, `/communication/procurer`, `/communication/tenderer`, and two PDF exports that returned 412. Candidate pages: `https://riigihanked.riik.ee/rhr-web/#/procurement-ref/{reference}`.
- [S8] Register web-application bundle (static asset): https://riigihanked.riik.ee/rhr-web/scripts/scripts.2349a169.js (route table, code constants, endpoint names; the file name is version-specific and may change).
- [S9] [Procurement baseline](procurement-baseline.md): 87% price-only, 4.4 tenderers, publication-to-contract averages, RTK as controller (not re-verified).
- [S10] [Competition evidence](competition-evidence.md): 83 to 87% price-only (not re-verified).
- [S11] [Legal envelope](legal-envelope.md): the RHS reform effective 2026-11-01 and the transitional rule for procedures started earlier (not re-verified).
- [S12] [Dispute baseline](dispute-baseline.md): 299 review applications in 2025 (not re-verified).
- [S13] [eForms publication](eforms-publication.md): TED and register sequencing (not re-verified).
- [S14] [Draft enquiry](published-procurement-replay-request.md): not sent; recipients and contact route unconfirmed.
- [S15] [Partial decision record](../decisions/published-procurement-replay.md): pending the owner's ratification.
- [S16] [Glossary](../../GLOSSARY.md): product vocabulary.
- [S17] TED [legal notice](https://ted.europa.eu/en/legal-notice): reuse and privacy terms.
- [S18] TED [developer guidance](https://ted.europa.eu/en/simap/developers-corner-for-reusers): anonymous access and fair-use limits.
- [S19] [#149 comparator source assessment](issue-149-comparator-sources.md): independently researched baseline coverage, not a replay assessment.
