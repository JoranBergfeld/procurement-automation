# Campaign measurement and reporting

**Status:** Implemented for synthetic campaign exports. Verified by local tests and a live Fabric run on a locally generated fixture export. Not yet run on the deployed campaign's export; see open questions.

## Decision

The KPI, outcomes and business-case reports for [#100](https://github.com/JoranBergfeld/procurement-automation/issues/100), [#103](https://github.com/JoranBergfeld/procurement-automation/issues/103) and [#104](https://github.com/JoranBergfeld/procurement-automation/issues/104) are computed from a tender campaign export instead of only from fixed fixtures. An export is a `campaign-manifest.json` plus one workspace SQLite image per tender run. `procurement-system/src/reporting/campaign.ts` reads it; `npm run report:campaign` writes the reports.

The decisions below were made by the implementing session under the owner's delegation. None changes a contract or the oracle.

1. **Explicit effort only.** The workspace gains an effort store (`effort_reports`, `effort_completeness`) and `POST /measurement/effort`. An officer declares buyer effort; a supplier representative declares effort for their own organisation; agent identities are refused. A report is `measured` or `stubbed-estimate`, can supersede an earlier report, and counts as a complete observation only after a completeness declaration. Hours are never inferred from timestamps or agent run durations.
2. **Scenario labels are declared inputs.** The product has no procedure type, buyer context, competitiveness or SME field. The manifest declares them per run, and every report names them as campaign-declared labels. An omitted label is reported as unknown.
3. **Scripted and model-driven runs are separate datasets.** Each scenario runs twice as a matched pair. The two runs are one synthetic tender, so reports never add them together.
4. **A run that cannot be verified is excluded, not estimated.** A run whose image digest differs from the manifest, or whose case is not in its image, is listed under excluded runs and contributes to no figure.
5. **Table mapping.** Initiation is the creation of the need case. Publication is the `platform-publication` notice event. The last required signature is the officer's simulated award signature, and it is complete only when the latest award decision is signed. A started response is a supplier organisation with a submission attempt on the run's offer tender or a declared effort report; a submitted response has an accepted submission. Seeded fixture rows outside the run's declared cases are ignored.
6. **Guardrail checks are record-consistency checks.** The outcomes report runs four checks over each image: an applied agent proposal has a prior human approval of the same output; a signed award was inspected, decided and signed by a human officer; each common clarification reached every registered supplier; accepted submissions precede the deadline. A fifth rule, restricted access and disclosure, is listed as not performed so that the gap stays visible. Every compliance assessment is `unknown`.
7. **Audit evidence.** For a concluded run, the report requires approved current requirements, a publication event where publication applies, and a signed award. It verifies the SHA-256 of stored offer evidence snapshots. The statuses complete, missing, not performed and failed stay separate.
8. **What the workspace does not record stays unknown.** There is no dispute register and no suspected or confirmed incident classification, so disputes and incident classification are reported as unknown, not zero. Whether an officer materially changed an agent proposal after approving it is not observable; only rejections are counted.
9. **The business case separates four kinds of statement.** Each figure is an observation, a labelled estimate, an assumption or a gap. Azure cost actuals come from Cost Management (`npm run costs:azure`). Total programme cost, cash savings, attribution, ROI, payback and NPV stay unknown. No national extrapolation is performed.

## Context

The existing reports used closed fictional fixtures and stated that a future adapter must establish provenance and completeness before using product data. The tender campaign runs varied synthetic tenders in the deployed prod-sim environment, each in its own workspace. Its stages reuse the product's fixed fixture tenders, so one run combines a need case, an offer tender and the seeded review tender.

## Consequences

- Only the data source changes when the deployed campaign's export arrives: pass its manifest to `report:campaign` and to `fabric:apply`.
- Effort has coverage only where the campaign posted declared effort to a deployment that includes the effort store. Otherwise it is reported as missing.
- The award stage of a run uses seeded review-tender offers, not the offers submitted in the same run. Competition counts and award records therefore describe different offers, and the reports say so.
- Campaign figures have no oracle contract. They are checked by a separately written SQL recompute, which is not independent evidence. See [Fabric KPI reporting](fabric-kpi-reporting.md).
- The reports measure the synthetic system's behaviour. They are not measurements of Estonian procurement.

## Open questions

- The deployed campaign's export has not been processed yet. Owner: coordinator session; trigger: the campaign export exists.
- Contract acceptance for KPI-001/002, OUTCOME-001/002 and VALUE-001/002 on campaign data needs matched scripted and model-driven journeys with independently held expected values. That is not provided here.
- See the [campaign measurement assumptions](../assumptions/campaign-measurement.md).

## Sources

- [#100](https://github.com/JoranBergfeld/procurement-automation/issues/100), [#103](https://github.com/JoranBergfeld/procurement-automation/issues/103), [#104](https://github.com/JoranBergfeld/procurement-automation/issues/104)
- [KPI framework](https://github.com/JoranBergfeld/procurement-automation/issues/8) and [measurement event model](https://github.com/JoranBergfeld/procurement-automation/issues/15)
