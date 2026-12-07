# Research: the TED/eForms publication lifecycle an in-house venue must mimic

- **Question** ([#259](https://github.com/JoranBergfeld/procurement-automation/issues/259), map [#252](https://github.com/JoranBergfeld/procurement-automation/issues/252)): from a buyer's perspective, what does the TED/eForms publication lifecycle look like? That covers submission via an eSender or the TED API, validation, acceptance or rejection, publication, identifiers, timing (including statutory deadlines), visibility to suppliers, changes/corrigenda and cancellation. The answer should let an in-house simulated publication venue reproduce it faithfully. Where primary sources allow, it should also cover the Estonian route, in which the Riigihangete register (RHR) acts as eSender.
- **Context:** the pilot (`procurement-system/`) already builds and validates eForms XML against the pinned eForms SDK 1.16.1. It uses only the **static** Schematron rule set, for subtype 16 (`procurement-system/scripts/prepare-eforms-sdk.mjs`, `src/eforms/eforms-sdk.lock.json`). There is no publication step yet. Real TED integration is out of scope; the venue will be simulated.
- **Sources accessed:** 2026-12-07. Builds on [`eforms-publication.md`](eforms-publication.md) (#49), which covers Estonian field tailoring and the legal status of platform availability. That material is not repeated here.
- **Hygiene:**
  - Every claim cites [S#].
  - **(A)** marks an inference or design suggestion that is not stated by a source.
  - **(C)** marks something that needs confirmation from OP, RTK or MoF.
  - Estonian translations are my own working translations.
  - This is not legal advice.

## 1. Answer summary

1. **TED lifecycle (Publication API, eSender view).** An eSender submits the notice. TED CVS validates it on receipt.
   - Errors → **VALIDATION_FAILED** (final).
   - Pass, warnings allowed → **SUBMITTED**. This is the only status in which the eSender can **stop** the notice (→ **STOPPED**), and the only one in which OP may manually reject it because of warnings.
   - Once selected for export to the Official Journal → **PUBLISHING**. From here the notice can no longer be stopped.
   - Final outcome: **PUBLISHED** or **NOT_PUBLISHED**. NOT_PUBLISHED covers OP rejection, workflow errors such as a Change notice whose parent is unpublished, and technical failure.
   - DRAFT, DELETED and ARCHIVED exist only in the eNotices2 UI [S1].
2. **Identity.**
   - The eSender assigns the **Business ID** = notice ID (BT-701, a UUIDv4) + version (BT-757, `01`–`99`). OP never generates or alters it [S1][S3].
   - A notice ID that reached SUBMITTED, PUBLISHING or PUBLISHED can never be reused.
   - After STOPPED, VALIDATION_FAILED or NOT_PUBLISHED, the ID can be reused only with a higher version [S1].
   - Only one version of a notice ID may be published [S3].
   - The procedure ID (BT-04, UUIDv4) must be globally unique. The first notice in a procedure registers it; reusing an existing one is an error [S3].
   - **OP adds** the publication number (OPP-010, `^[0-9]{1,8}-YYYY$`, e.g. `12345678-2023`), the OJ S issue (OPP-011, `^[1-9][0-9]{0,2}/YYYY$`, e.g. `123/2023`) and the publication date (OPP-012). It writes these into `efac:Publication` "just before the notice gets published" [S3][S5].
3. **Timing.**
   - Notices must be published **no later than 5 days after they are sent** [S6 Art. 51(2)].
   - OJ S appears **once per working day**, with sequential issue numbers. Example: S 250/2026 on 24 Dec is followed by S 251/2026 on 28 Dec, so 25 Dec has no issue [S7].
   - In production, notices enter PUBLISHING at about 15:00 CET at export. They appear on TED by 09:00 CET on the date of the next OJ S [S2].
   - The buyer may request a preferred publication date (BT-738). It must fall in [dispatch date, dispatch date + 60 days) [S5].
   - CVS checks the dispatch date (BT-05, or BT-803 if present) against the current date with ±1 day tolerance. This will tighten to 24 h in SDK 2 [S3].
4. **Proof and statutory clocks.**
   - OP must confirm **receipt** and **publication (with date)**. That confirmation is the legal proof of publication [S6 Art. 51(5)].
   - Minimum tender deadlines run **from the date the notice was sent** to OP, not from the publication date. For an open procedure this is 35 days, reducible to 30 with electronic submission, or 15 with a PIN or urgency [S6 Art. 27]. Estonia's figures are 30, 35 or 45 days from submission to OP [S8 § 93].
   - National publication must wait until TED publication, or until **48 h after receipt confirmation** if no publication notification has arrived. It must not contain extra information [S6 Art. 52][S8 § 82(1^1)].
5. **Visibility.**
   - Before publication, only the submitter can see a notice and its status, through Query Submitted Notices with its API key [S1].
   - After publication the notice is public. It can be searched and retrieved anonymously on TED and through the Search API [S4].
   - Procurement documents must be freely and fully accessible from the publication date, at the URL given in the notice [S6 Art. 53(1)].
6. **Changes, corrigenda and cancellation.** These all use a **Change notice**:
   - It is a new notice with its **own BT-701**.
   - Its form type and notice type are the same as the original's.
   - It contains the full consolidated content.
   - It references the changed notice through BT-758, given as either `<noticeId>-<version>` or the publication number.
   - It carries a mandatory reason code (BT-140): `cancel`, `cancel-intent`, `cor-buy`, `cor-esen`, `cor-pub`, `info-release`, `susp-review` or `update-add` [S9][S10].
   - Cancellation is a Change notice with `cancel` and no `efac:Change` [S9].
   - A procedure that ends without award is reported in a result notice with Winner Chosen BT-142 = `clos-nw` and a Not Awarded Reason (BT-144) [S10].
   - A significant change to the documents requires the tender deadline to be extended [S6 Art. 47(3)][S8 § 82].
7. **Estonia (RHR as eSender).**
   - The buyer fills in RHR worksheets.
   - The register may return a notice for defect correction. The deadline is then recomputed from the defect-free submission [S8 § 93(3)].
   - RHR forwards a defect-free notice to OP **by the next working day** [S8 § 183].
   - RHR publishes it nationally only after TED publication, or 48 h after the receipt confirmation [S8 § 82(1^1)].
   - The **procedure legally begins at RHR publication** [S8 § 73(1)].
   - Outcomes go to RHR within 30 days of the procedure ending: an award notice, or a record of the end reason, including annulment (kehtetuks tunnistamine) [S8 §§ 73(3), 83].

## 2. TED Publication API lifecycle (primary: TED Developer Docs)

### 2.1 Statuses and transitions [S1][S2]

```text
 submit (API action)
        │
        ▼
   CVS validation ──errors──► VALIDATION_FAILED (final; report retained)
        │ pass (warnings allowed)
        ▼
    SUBMITTED ──stop-publication──► STOPPED (final)
        │   └─OP manual check (warnings) rejects──► NOT_PUBLISHED (final)
        │ selected for OJ S export (~15:00 CET)
        ▼
    PUBLISHING  (point of no return)
        │
        ├──► PUBLISHED      (on TED by 09:00 CET on next OJ S date)
        └──► NOT_PUBLISHED  (workflow error, OP decision, technical failure)
```

- **Submit:** `POST /v3/notices/submit` takes XML plus metadata. The metadata includes a notice author email and `noticeAuthorLang` (an EU official language for notifications) [S1].
- **Validate without submitting:** `POST /v3/notices/validate` on CVS. A notice that passes CVS "can be considered technically valid for publication on TED" [S4][S11].
- **Query own notices:** `GET /v3/notices/` is paginated, filterable, and limited to the caller's own submissions [S1].
- **Stop:** `POST /v3/notices/{businessId}/stop-publication`. Only possible before PUBLISHING [S1].
- **Validation report:** `GET /v3/notices/{businessId}/validation-report`. Reports for failed notices are kept. Reports for successful notices are deleted once the notice is published [S1].
- **Workflow errors → NOT_PUBLISHED:** for example, a Change notice whose parent has not been published, or a wrong reference to a previous notice [S1][S2].
- **Do not mix channels:** a notice lifecycle started through the API should be continued only through the API [S2].

### 2.2 Validation layers

- CVS runs the SDK Schematron.
- The **static** rules use only the notice itself.
- The **dynamic** rules add checks that depend on outside information, such as the **current date** or **the content of another notice**. The other notice is fetched by identifier from a configured URL [S11].
- The pilot currently compiles only `schematrons/static` (see Context). Rules about dates and references between notices are therefore exactly what a simulated venue would have to add on top (A).

### 2.3 Identifiers [S1][S3][S5][S9]

| Item | Assigned by | Format (SDK 1.16.1 `fields.json`) | Notes |
|---|---|---|---|
| Notice ID (BT-701, `cbc:ID@schemeName=notice-id`) | Buyer/eSender | UUIDv4 | Must be unique across all received valid notices. A Change notice has its own ID. |
| Notice version (BT-757, `cbc:VersionID`) | Buyer/eSender | `^(0[1-9]\|[1-9][0-9])$` | Starts at `01` and increases. Versions are editorial, and only one version per notice ID is published. |
| Business ID | eSender | notice ID + version | Reuse rules in §1, item 2. |
| Procedure ID (BT-04, `cbc:ContractFolderID`) | Buyer/eSender | UUIDv4 | Globally unique. The first notice registers it, and reuse by another procedure is an error. Planning notices have none. |
| Changed notice ref (BT-758) | Buyer/eSender | `<uuid>-<vv>` or `<n>-<yyyy>` | Points to the notice being changed. |
| Publication number (OPP-010, `efbc:NoticePublicationID@schemeName=ojs-notice-id`) | **OP** | `^([0-9]{1,8})-(19\|20)[0-9][0-9]$` | Added just before publication. Example `12345678-2023`. |
| OJ S issue (OPP-011, `efbc:GazetteID@schemeName=ojs-id`) | **OP** | `^[1-9][0-9]{0,2}/(19\|20)[0-9][0-9]$` | One issue per publication working day [S7]. |
| Publication date (OPP-012) | **OP** | date | Equal to the OJ S issue date (A). |
| Dispatch date/time (BT-05 `cbc:IssueDate/IssueTime`; BT-803 eSender transmission) | Buyer / eSender | date + time | CVS accepts ±1 day around the current date (24 h before as of SDK 2). BT-803, when present, replaces BT-05 in date checks. |
| Preferred publication date (BT-738) | Buyer | date | Rule BR-BT-00738-0053: 0 ≤ BT-738 − BT-05 < 60 days. |

Other consistency rule: all notices of one procedure must use the same list of official languages [S3].

### 2.4 Timing

- **Statutory:** published ≤ 5 days after being sent. The cost is borne by the EU [S6 Art. 51(2)]. Notices are published in full in the language(s) the buyer chooses, which are authentic, with a summary in the other EU languages [S6 Art. 51(3)].
- **Operational (production):**
  - export, i.e. PUBLISHING, at about 15:00 CET;
  - publication on TED by 09:00 CET on the next OJ S date;
  - working days only [S2].
- **Preview** mimics this with mock statuses: PUBLISHING at 15:00–16:00 CET and PUBLISHED at about 16:00 CET on the working day before the (preferred) publication date. Nothing is actually published [S2].
- **Calendar:** OJ S appears on working days, and EU holidays are skipped (e.g. no 25 Dec 2026 issue) [S7]. Issue numbers run sequentially through the year (S 254/2026 on 31 Dec) [S7].
- **How long a notice stays in SUBMITTED** (OP processing, translation of summaries, manual checks) is not documented beyond the 5-day maximum **(C)**. The wording about the "preferred publication date" in [S2] is also slightly ambiguous about whether export happens on that date or the working day before it **(C)**.

### 2.5 Statutory clocks that depend on lifecycle events

| Event the venue must timestamp | Legal effect |
|---|---|
| Dispatch to OP (BT-05/BT-803) | Starts the minimum tender/request deadlines: open procedure 35 days, −5 with electronic submission, 15 with a PIN or urgency [S6 Art. 27]; EE § 93: 30, 35 or 45 days [S8]. The buyer must be able to prove dispatch dates [S6 Art. 51(5)]. |
| OP receipt confirmation | Starts the 48 h after which national publication is allowed even without a publication notification [S6 Art. 52(1)][S8 § 82(1^1)]. |
| OP publication confirmation (with date) | Proof of publication [S6 Art. 51(5)]. Unrestricted document access must be available from this date [S6 Art. 53(1)]. National publication is unblocked [S6 Art. 52(1)]. |
| Contract conclusion | The award notice must be sent within 30 days [S6 Art. 50(1)][S8 § 83(1)]. |

## 3. Changes, corrigenda and cancellation [S9][S10][S6][S8]

- **One mechanism:** a Change notice (eForms "Change" form).
  - Its form type and notice type are identical to the original's.
  - It concerns exactly one notice.
  - It contains the **full consolidated** content plus a changes section.
  - When changes are chained, the latest Change notice consolidates all previous changes and describes only the newest ones.
- **Fields:**
  - BT-758: changed notice, mandatory.
  - `efac:Change`, repeatable, with BT-13716 changed section IDs (e.g. `LOT-0001`), BT-141 description, BT-718 documents-changed indicator and BT-719 documents-change date. BT-719 is required when BT-718 = true and forbidden otherwise.
  - BT-140 reason code, mandatory, with optional BT-762 text.
- **Reason codes** (`change-corrig-justification`, SDK 1.16.1):
  - `cancel`: notice cancelled;
  - `cancel-intent`: intention to cancel;
  - `cor-buy`: buyer correction;
  - `cor-esen`: eSender correction;
  - `cor-pub`: publisher correction;
  - `info-release`: information now available;
  - `susp-review`: suspended due to review;
  - `update-add`: information updated.
- **Cancel:** BT-140 = `cancel`, with no `efac:Change`. For `cancel-intent`, `efac:Change` may identify the lots.
- **Ordering constraint:** the parent must already be **PUBLISHED**. Otherwise the Change notice ends in NOT_PUBLISHED [S1][S2].
- **Deadline consequences:**
  - Directive: extend the time limits where significant changes are made to the documents, or where additional information requested in good time was not supplied 6 days (4 if accelerated) before the deadline [S6 Art. 47(3), 53(2)].
  - Estonia: after a document change, the remaining deadline counted from submission of the modified notice to the register must be ≥ half the § 93/94 minimum. Contact-only and non-material changes are exempt. Deadlines may be extended but **never shortened** [S8 § 82(1)–(4)].
- **Non-award / termination:**
  - The result notice uses BT-142 `clos-nw` (no winner, competition closed) or `open-nw`, and BT-144 gives the reason (`no-rece`, `all-rej`, `chan-need`, `ins-fund`, `rev-body`, …) [S10].
  - Estonia: the procedure ends on any of the grounds in § 73(3), including annulment by the buyer's decision (§ 73(3) p 6). The circumstances are recorded in RHR within 30 days [S8 §§ 73(3), 83(1)].
  - Candidates must be told the grounds for not awarding or for recommencing [S6 Art. 55(1)].

## 4. Estonian route: RHR as eSender

The legal layer (field tailoring, the legal status of platform availability, voidness risk) is covered in [`eforms-publication.md`](eforms-publication.md). The lifecycle-relevant facts are:

1. **Submission:** the buyer enters data on RHR worksheets. There is no separate notice form. Above the threshold, a "Valideeri" button runs TED validation before sending [eforms-publication.md S5]. The buyer marks whether the value is at or above the EU threshold, or asks for voluntary transmission to OP [S8 § 45(6)].
2. **Register check:** the register can tell the buyer to fix defects. The buyer then sets a new tender deadline counted from the **defect-free** submission [S8 § 93(3)].
3. **Forwarding:** RHR's controller forwards above-threshold (or voluntary) notices to OP **no later than the next working day** after a defect-free notice is submitted. Award notices for framework call-offs are not forwarded [S8 § 183].
4. **National publication:** for TED-bound notices, the content (including corrections) is not published in RHR until OP has published it, or 48 h after OP's receipt confirmation [S8 § 82(1^1)]. RHR publishes at least once per business day [eforms-publication.md S3 § 16(3)].
5. **Legal start:** the procedure (other than negotiated without notice) **begins with publication of the notice in the register**. For an open procedure, that publication counts as the invitation to tender [S8 § 73(1)–(2)]. TED publication alone does not start an Estonian procedure.
6. **Edits:** per the register statute, edits and withdrawal are possible before publication or forwarding. A forwarded notice can be changed only after it is published. TED-bound notices cannot be changed later than 48 h before the tender deadline [eforms-publication.md S3 § 18]. I did not re-read these provisions this time **(C)**.
7. **Closure:** an award notice, or a record of the reason the procedure ended, goes to RHR within 30 days of the procedure ending [S8 § 83(1)].
8. **Unknown:**
   - what RHR shows the buyer about the TED status, e.g. whether it mirrors SUBMITTED/PUBLISHED;
   - whether RHR assigns its own reference number visible to suppliers;
   - which SDK version RHR uses.
   No primary source was found for these **(C)**.

## 5. What the simulated venue should reproduce (A)

These are design inputs for the later venue ticket, not decisions.

1. **State machine:** SUBMITTED, VALIDATION_FAILED, STOPPED, PUBLISHING, PUBLISHED and NOT_PUBLISHED, with the transitions in §2.1. Optionally add an RHR-like pre-stage ("returned for defect correction", then "forwarded") for the Estonian path.
2. **Identity rules:**
   - buyer-assigned UUIDv4 + version;
   - reject reuse of a notice ID that reached SUBMITTED, PUBLISHING or PUBLISHED;
   - allow a higher version after a terminal non-publication;
   - one published version per notice ID;
   - procedure ID uniqueness, and the same language set across a procedure.
3. **Validation:** the existing static SDK validation stands in for CVS. Add "dynamic" checks:
   - dispatch date within ±1 day of venue time;
   - preferred publication date within [dispatch, +60 days);
   - the BT-758 parent exists and is PUBLISHED.
   Errors → VALIDATION_FAILED, with a retrievable report. Warnings → a SUBMITTED notice that may be manually rejected (NOT_PUBLISHED).
4. **Publication clock:**
   - working-day OJ S calendar with sequential issue numbers per year;
   - export cut-off around 15:00 CET;
   - visible by 09:00 CET on the next issue date;
   - honour the preferred date;
   - never later than 5 days after dispatch.
   A configurable, deterministic clock is needed so tests and agents can fast-forward.
5. **Stamping:** at publication, insert `efac:Publication` (OPP-010, OPP-011, OPP-012) into the stored XML and emit receipt and publication confirmations. Both are evidentiary events.
6. **Visibility:** before publication, only the submitting buyer/eSender sees the notice and its status. After publication, all suppliers, including anonymous ones, can see it. Model the national (RHR-like) view as gated on TED publication or receipt + 48 h.
7. **Change notices:** new notice ID, BT-758 reference, BT-140 reason, consolidated content. `cancel` closes the notice. Trigger deadline-extension checks when BT-718 = true.
8. **Clocks for downstream modules:** tender deadlines from dispatch (EU) or from the register submission or defect-free resubmission (EE); the award notice within 30 days of contract conclusion.

## 6. Open uncertainties

- The real distribution of time spent in SUBMITTED, and how often warning-bearing notices are manually rejected **(C: OP)**. The venue should make this configurable.
- The exact meaning of export timing relative to the preferred publication date [S2] **(C: OP)**.
- Whether TED emails or otherwise notifies the `noticeAuthorEmail` on status changes, beyond the receipt and publication confirmations required by Art. 51(5) **(C: OP)**.
- How RHR exposes TED status, publication numbers and its own reference numbers to buyers and suppliers, and which SDK version it runs **(C: RTK)**.
- Whether the venue should treat the Estonian legal start (RHR publication) or TED publication as the moment suppliers can see a notice. This depends on the open legal question in `eforms-publication.md` §7 **(C: MoF/legal)**.
- The utilities (2014/25) and concessions (2014/23) equivalents were not re-read **(A)**.

## 7. Sources

- [S1] TED Developer Docs, *Publication API*: notice lifecycle, Business ID reuse rules, operations. https://docs.ted.europa.eu/api/latest/publish.html
- [S2] TED Developer Docs, *TED API*: introduction, Tips for eSenders, Preview vs Production timing. https://docs.ted.europa.eu/api/latest/index.html
- [S3] TED Developer Docs, eForms, *Notice information* (BT-701/757, BT-04, BT-05/803, BT-738, `efac:Publication`). https://docs.ted.europa.eu/eforms/latest/schema/notice-information.html
- [S4] TED Developer Docs, *TED API* overview: anonymous access to published notices, Search API, CVS. https://docs.ted.europa.eu/api/latest/index.html and https://docs.ted.europa.eu/api/latest/intro.html
- [S5] OP-TED eForms SDK 1.16.1, `fields/fields.json`: patterns for OPP-010, OPP-011, BT-701, BT-757 and BT-758; rule BR-BT-00738-0053. https://github.com/OP-TED/eForms-SDK/blob/1.16.1/fields/fields.json
- [S6] Directive 2014/24/EU, Arts 27, 47, 50, 51, 52, 53, 55 and Annex VIII. http://data.europa.eu/eli/dir/2014/24/oj
- [S7] TED, *Official Journal S Series Release Calendar* (December 2026). https://ted.europa.eu/en/release-calendar
- [S8] Riigihangete seadus (RHS), consolidated text valid from 2026-11-01, §§ 45(6), 73, 82, 83, 93, 183. https://www.riigiteataja.ee/akt/103072026007 (XML: https://www.riigiteataja.ee/et/akt/103072026007.xml)
- [S9] TED Developer Docs, eForms, *Change Notice*. https://docs.ted.europa.eu/eforms/latest/schema/change-notice.html
- [S10] OP-TED eForms SDK 1.16.1 codelists `change-corrig-justification.gc`, `winner-selection-status.gc` and `non-award-justification.gc`. https://github.com/OP-TED/eForms-SDK/tree/1.16.1/codelists
- [S11] TED Developer Docs, *Validation API* and *Schematron files* (static vs dynamic rules). https://docs.ted.europa.eu/api/latest/validate.html and https://docs.ted.europa.eu/eforms/latest/schematrons/index.html
