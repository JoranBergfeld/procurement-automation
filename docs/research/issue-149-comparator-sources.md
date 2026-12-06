# Issue #149: post-reform comparator source assessment

- **Access and observations:** 2026-12-06. Scope: published public procurement data only. No individual notices, bids, audit records or personal data are reproduced here.
- **Verdict:** RHR and TED can supply some comparator dimensions and outcome fields, but a matched **no-agent** cohort is not established. The Scoreboard page inspected is historical and aggregated. None of the sources examined establishes whether agents were absent; missing data is not zero.
- **Prior art consulted:** [procurement baseline](procurement-baseline.md), [competition evidence](competition-evidence.md), and [dispute baseline](dispute-baseline.md). The [Ministry's 2025 statistics](https://fin.ee/riigihanked-riigiabi-osalused/riigihanked), [VAKO's 2025 release](https://www.fin.ee/uudised/vaidlustuste-arv-riigihangetes-kasvas-2025-aastal-16), and [Estonia's 2024 Scoreboard](https://single-market-scoreboard.ec.europa.eu/node/477_en) corroborate that these are older observations, not a post-1 November 2026 baseline. VAKO applications, challenged procurements, tenderers and bids are different units.

## KPI coverage

The register's [open-data catalogue](https://andmed.eesti.ee/api/datasets/slug/riigihangete-register) describes eForms notices and procurement, contract and dispute search results. The following field meanings come from the [eForms result schema](https://docs.ted.europa.eu/eforms/latest/schema/competition-results.html), [submission-type codes](https://docs.ted.europa.eu/eforms/latest/reference/code-lists/received-submission-type.html), [TED search-field list](https://docs.ted.europa.eu/ODS/latest/reuse/field-list.html), and [Scoreboard definitions](https://single-market-scoreboard.ec.europa.eu/business-framework-conditions/public-procurement_en).

| KPI | Estonian register (RHR) | TED notices | Single Market Scoreboard |
|---|---|---|---|
| Publication to signature | **Partial:** separate notice and contract-result XML contain relevant dates; a first-publication/last-signature linkage is not verified. The sampled notice `IssueDate` is dispatch, not established publication. | **Partial:** link the original notice publication date to the relevant contract conclusion date, `BT-145`. That date is *usually* the last signature but can be another conclusion event when no contract is signed. | **No:** decision speed is offer deadline to award, not publication to signature; it is restricted to open procedures excluding frameworks. |
| Number of bids | **Partial/unresolved:** result XML has submission numbers, but the sampled records lack their type codes, so their total cannot safely be identified. | **Conditional:** `BT-759` counts submissions by `BT-760` type, including `tenders`. All tenders, including inadmissible ones, count; variants/multiple tenders from one tenderer on one lot count as one. | **Proxy only:** single-bidder share, not bid counts; excludes frameworks and direct awards. |
| SME bids | **Unverified in sample:** no `t-sme` code was present in the sampled result XML. | **Conditional:** `t-sme` and its count exist at lot-result level; the consortium classification depends on who is expected to do most work. | SME **share** of bids, not a per-procurement SME-bid count. |
| Review applications | The catalogue advertises dispute search, but the tested anonymous search returned **401**; application coverage and procurement linkage remain unverified. | `BT-635` counts requests **to the buyer** to review its decisions; it is not proven to count applications to VAKO. `BT-712` counts complainant organisations, not applications. | First-instance review **decisions**, not applications; national review-body data are combined with TED calls. |
| Buyer or supplier effort | No measured effort field verified. | No measured effort field verified. | Administrative burden is omitted or indirect; no measured case effort. |

These are capabilities, not completeness claims. eForms fields can be absent or withheld; results, lots, contract modifications, multiple signatures and corrections need their own coverage and deduplication checks. The system's **platform publication** is not necessarily RHR or TED publication. Do not equate public publication-to-conclusion with the system KPI without validating both endpoints.

## Matching dimensions

RHR and TED eForms expose the following, subject to presence and notice subtype; the [field list](https://docs.ted.europa.eu/ODS/latest/reuse/field-list.html) maps the TED names to business terms.

| Dimension | Source field and limitation |
|---|---|
| Procedure type | `BT-105` / `procedure-type`; generic codes such as `oth-single` do not by themselves establish the corresponding Estonian procedure. |
| Value band | `BT-27` / `estimated-value-proc` and currency, when disclosed; a **band is derived**, not a source field. Procedure and lot estimates, awarded value and actual spend are different. Missing values cannot be imputed as observed. |
| Supplies, services, works | `BT-23` / `contract-nature-main-proc` or lot: the [codes](https://docs.ted.europa.eu/eforms/latest/reference/code-lists/contract-nature.html) are `supplies`, `services`, `works`; mixed/additional nature needs care. |
| Buyer type | `BT-11` / `buyer-legal-type` is a [legal-type code](https://docs.ted.europa.eu/eforms/latest/reference/code-lists/buyer-legal-type.html), not an officer role; multiple buyers and missing codes need care. |
| Period | TED `publication-date` is notice publication; RHR sampled `IssueDate` is [notice dispatch](https://docs.ted.europa.eu/eforms/latest/reference/business-terms/BT-05.html). An award published after the cutoff may relate to a procurement published before it. |

The inspected Scoreboard supplies country/year aggregates, not records matched on all five dimensions; its decision-speed procedure restriction is not an arbitrary matching dimension. For a post-reform cohort, establish the **original** publication date on or after 2026-11-01 and connect it to the correct result/contract, procedure and lot identifiers. The [identifier specification](https://docs.ted.europa.eu/eforms/latest/schema/identifiers.html) distinguishes procedure, notice, lot and contract IDs. Retain source, query, access/as-of date and source version; preserve unknowns and late or missing outcomes separately.

## Live retrieval observations

**RHR:** Anonymous GETs on 2026-12-06 returned HTTP 200 for [November 2026 procurement notices](https://riigihanked.riik.ee/rhr/api/public/v1/opendata/notice/2026/month/11/xml) and [award notices](https://riigihanked.riik.ee/rhr/api/public/v1/opendata/notice_award/2026/month/11/xml). They are XML rooted at `OPEN-DATA`, despite the `application/vnd.ms-excel` content type. The responses were 31,834,459 and 28,689,740 bytes respectively; no last-modified or ETag was returned.

Reading in document order until five records with top-level `IssueDate >= 2026-11-01`:

- Procurement file: 19 records examined, five qualifying, all dispatched `2026-11-02+02:00`; procedure and main-nature elements appeared in 5/5, buyer legal type in 4/5, and an estimated-value element in 3/5.
- Award file: six examined, five qualifying, all dispatched `2026-11-02+02:00`; contract conclusion and numeric submission-statistic elements appeared in 5/5, but **no `StatisticsCode` element** appeared in any of those five. Thus the numeric groups cannot be identified as total or SME bids from this sample.

These are record-presence checks, not population counts. Dispatch dates and the November file bucket do **not** establish original publication dates or post-reform eligibility.

**TED:** The anonymous [search API](https://ted.europa.eu/docs/v3) was queried on 2026-12-06 with `POST https://api.ted.europa.eu/v3/notices/search` and this JSON body:

```json
{
  "query": "buyer-country=EST AND notice-type=can-standard AND publication-date >= 20261101 AND publication-date <= 20261206 SORT BY publication-date DESC",
  "fields": ["publication-number", "publication-date", "notice-type", "procedure-type", "contract-nature-main-proc", "estimated-value-proc", "estimated-value-cur-proc", "buyer-legal-type", "contract-conclusion-date", "received-submissions-type-code", "received-submissions-type-val", "buyer-reviewrequests-irregularity-type", "buyer-reviewrequests-irregularity-type-val"],
  "limit": 5, "page": 1, "scope": "ALL"
}
```

The response reported **395 matching notices**, returned five, and `timedOut=false`; all five had publication date `2026-12-04+01:00`. Each had procedure, main nature, buyer type, conclusion date and both `tenders` and `t-sme` search categories; none had procedure estimated value or the requested buyer-review fields. For the first result, its [direct XML](https://ted.europa.eu/en/simap/developers-corner-for-reusers) returned HTTP 200: nine submission-statistic groups included three `tenders` and three `t-sme` groups each paired with a numeric field. No bid values or identities are retained here. The search projections alone do not prove how flattened arrays pair across lots.

The 395 are **not distinct procurements or verified no-agent cases**, and award-notice publication is not the original publication. The five are a convenience sample, not a completeness estimate. TED's ordinary pagination can change between requests and is capped at 15,000 results; its documented iteration mode provides a point-in-time sequence. Do not treat either sampled omissions or an unavailable endpoint as zero outcomes.

On the same date the corresponding `buyer-country=EST AND notice-type=cn-standard AND publication-date >= 20261101 AND publication-date <= 20261206` search returned **292 contract notices**, not necessarily 292 distinct procedures or verified no-agent cases. With iteration pages of 100, explicit `SORT BY publication-date DESC` returned only 280 of the reported 292 before the empty terminal page; omitting the explicit sort returned 292. The job uses the default iteration ordering and rejects a count mismatch, rather than silently accepting a partial population. In a sample of ten, the procedure identifier, publication number and date were strings, `notice-version` was an integer, and buyer legal type was an array; estimated procedure values were absent in three notices and encoded as strings in seven. One of 20 sampled calls linked to a result through the procedure identifier, but that result lacked a winner and contract date. A separate award XML placed paired submission code and count under the same `NoticeResult/LotResult/ReceivedSubmissionsStatistics`, and identified its lot in `LotResult/TenderLot/ID`. These observations do not establish completeness, first publication, applicability or equivalence to the system's per-procedure bidder count.

A repeatable ingestion run completed at **2026-12-06T11:15:52.553Z**, retaining 222 distinct procedure candidates from those 292 standard calls and checking 395 standard award notices. Four procedures linked to an award; one passed the single-call, single-result and matching-single-lot checks and supplied a bid count, while three links were withheld as ambiguous. No SME-bid count was observed. Of the 222 candidates, 126 had all matching dimensions, but none of those 126 supplied the observed bid count. These source and coverage counts do not establish a real no-agent comparison; the snapshot is held outside the repository and contains no supplier names or bid documents.

**Disputes access:** The RHR interface advertises [public dispute search](https://riigihanked.riik.ee/rhr-web/#/search-links/disputes). A bare `POST https://riigihanked.riik.ee/rhr/api/public/v1/search/disputes` with `{}` returned HTTP 401, also after loading the anonymous homepage. This is an access/validation blocker for this test, **not zero applications**; the required session, filter and complete linkage remain unverified.

## Reuse terms and access limitations

- **RHR:** Its [live open-data help](https://riigihanked.riik.ee/rhr/api/public/v1/help-text/values), `openData.whatIsOpenData`, links the Estonian text to **CC BY-SA 3.0 Estonia**; its English text links `/by-sa/3.0/en/legalcode`, which returned 404. The [national catalogue](https://andmed.eesti.ee/api/datasets/slug/riigihangete-register) instead records **CC BY-SA 4.0** for the distribution, updated 2026-12-01. Both versions require attribution and share-alike for covered adaptations, but the governing version and any additional rights are unresolved; seek the data owner's clarification before reuse, rather than silently choosing one.
- **TED:** Its [legal notice](https://ted.europa.eu/en/legal-notice) permits reuse of procurement notices for commercial or non-commercial purposes unless otherwise noted, under the Commission reuse policy; it separately specifies **CC BY 4.0** for SIMAP editorial content and **CC0 1.0** for SIMAP metadata. Third-party and personal-data rights may still apply. The [developer page](https://ted.europa.eu/en/simap/developers-corner-for-reusers) documents direct XML, bulk downloads and fair-use limits.
- **Scoreboard:** Its [catalogue distribution](https://data.europa.eu/api/hub/search/datasets/the-eu-single-market-scoreboard?locale=en) records `COM_REUSE`, the Commission's 2011 reuse notice. The linked [Commission legal notice](https://commission.europa.eu/legal-notice_en) defaults EU-owned website content to **CC BY 4.0** unless otherwise indicated, with third-party-rights exceptions; do not assume that is the specific licence for every underlying dataset. The inspected [procurement page](https://single-market-scoreboard.ec.europa.eu/business-framework-conditions/public-procurement_en) states reporting period **01/2024–12/2024** and warns of TED/eForms transition quality and comparability issues. Its performance indicators reuse TED data, so they are not an independent extra cohort.

No supplier bid documents, procurement audit records, confidential data or personal data should be copied into this public repository. In particular, do not infer no-agent status, effort, zero bids or zero review applications from the absence of a field.
