# Campaign measurement and reporting

**Status:** Implemented for synthetic campaign exports and run on both deployed campaigns in prod-sim on 2026-12-06. The final one (`C261206034708`, build `2de008c`) is current: 12 tender runs measured, none excluded, one flagged as incomplete, and the SQL recompute agrees. The first (`C261206004139`) is kept for reference.

## Decision

The KPI, outcomes and business-case reports for [#100](https://github.com/JoranBergfeld/procurement-automation/issues/100), [#103](https://github.com/JoranBergfeld/procurement-automation/issues/103) and [#104](https://github.com/JoranBergfeld/procurement-automation/issues/104) are computed from a tender campaign export instead of only from fixed fixtures. An export is a `campaign-manifest.json` plus one workspace SQLite image per tender run. `procurement-system/src/reporting/campaign.ts` reads it; `npm run report:campaign` writes the reports.

The decisions below were made by the implementing session under the owner's delegation. None changes a contract or the oracle.

1. **Explicit effort only.** The workspace gains an effort store (`effort_reports`, `effort_completeness`) and `POST /measurement/effort`. An officer declares buyer effort; a supplier representative declares effort for their own organisation; agent identities are refused. A report is `measured` or `stubbed-estimate`, can supersede an earlier report, and counts as a complete observation only after a completeness declaration. Hours are never inferred from timestamps or agent run durations.
2. **Scenario labels are declared inputs.** The product has no procedure type, buyer context, competitiveness or SME field. The manifest declares them per run, and every report names them as campaign-declared labels. An omitted label is reported as unknown.
3. **Scripted and model-driven runs are separate datasets.** Each scenario runs twice as a matched pair. The two runs are one synthetic tender, so reports never add them together.
4. **A run that cannot be verified is excluded, not estimated.** A run whose image digest differs from the manifest, or whose case is not in its image, is listed under excluded runs and contributes to no figure.
4a. **A run with no offer stage has unknown bids.** Some tenders have no offer stage (the manifest gives no offer tender). Their bids and submissions were not part of the run, so competition for that run is unknown applicability, never zero bids, and the single-bid share of its class is unknown. A supplier's declared effort still counts as a started response, with no observed submission. This was found on the first deployed campaign, where the earlier reading reported such a run as a zero-bid procedure.

4b. **A run the campaign declares incomplete is measured, flagged, and has unknown competition.** The manifest carries each run's scenario, journey status, planned ending and observed ending. They are campaign-declared labels, not product state. The KPI report lists them beside whether the image holds a signed award, and adds a limitation for every run whose status is not `completed`. Such a run stays in the population, because its workspace image is real, but its competition is unknown, never zero bids: it may have stopped before any supplier could respond. Effort declared for it is still reported, as a labelled estimate, and does not show that the work was done. This was found on the final deployed campaign, where a model-driven run completed none of its 14 stages and the campaign still declared 6 buyer hours and 3 supplier hours for it. Decided by the implementing session under the owner's delegation, pending ratification. Rejected: excluding the run, which would hide a real failure and make the model-driven figures look better than they are.
5. **Table mapping.** Initiation is the creation of the need case. Publication is the `platform-publication` notice event. The last required signature is the officer's simulated award signature, and it is complete only when the latest award decision is signed. A started response is a supplier organisation with a submission attempt on the run's offer tender or a declared effort report; a submitted response has an accepted submission. Seeded fixture rows outside the run's declared cases are ignored.
6. **Guardrail checks are record-consistency checks.** The outcomes report runs four checks over each image: an applied agent proposal has a prior human approval of the same output; a signed award was inspected, decided and signed by a human officer; each common clarification reached every registered supplier; accepted submissions precede the deadline. A fifth rule, restricted access and disclosure, is listed as not performed so that the gap stays visible. Every compliance assessment is `unknown`.
7. **Audit evidence.** For a concluded run, the report requires approved current requirements, a publication event where publication applies, and a signed award. It verifies the SHA-256 of stored offer evidence snapshots. The statuses complete, missing, not performed and failed stay separate.
8. **What the workspace did not record stayed unknown.** At the time of those campaigns there was no dispute register or suspected/confirmed incident classification, so those results were unknown, not zero. The later [review-application register](review-application-register.md) adds conditional, coverage-aware dispute measurement; it does not retroactively complete those campaigns. Whether an officer materially changed an agent proposal after approving it is not observable; only rejections are counted.
9. **The business case separates four kinds of statement.** Each figure is an observation, a labelled estimate, an assumption or a gap. Azure cost actuals come from Cost Management (`npm run costs:azure`). Total programme cost, cash savings, attribution, ROI, payback and NPV stay unknown in the business-case report. The separate [programme cost report](programme-costs.md) can calculate conditional synthetic cost-per-procedure figures from operator-supplied sources and coverage; it does not establish a complete national programme cost. No national extrapolation is performed.

### Contract journeys

The six reporting contracts (KPI-001, KPI-002, OUTCOME-001, OUTCOME-002, VALUE-001, VALUE-002) have campaign scenario modules in `procurement-system/src/campaign/scenarios/reporting.ts`. Each runs in both modes, and the assurance owner, who never acts, reads the observations.

10. **KPI journeys declare effort through the workspace.** The contracts' timing events cannot be acted: they span days, and the product stamps the current time. The timing events and the other side's effort are therefore planted, and the journey side's effort comes only from what the actor declares. In KPI-001 the officer declares eight buyer entries for four cases. In KPI-002 the supplier declares effort for its own response to KPI002-OPEN-A. If the actor declares less, the view shows less.
11. **Outcome and business-case journeys are inspections.** OUTCOME-001/002 and VALUE-001/002 describe reviewing planted registers. The actor reads the report; the observations do not depend on what the actor does, so the two modes observe the same values.
12. **Contract views take their shape from the contract and their values from the calculators.** `src/reporting/contract-views.ts` serves each contract's `kpi-view` and `audit-export` at `/reporting/contract-views/<contract>/<surface>`. Field names, and which fields appear, follow the contract's view. No expected value is copied. A pass therefore shows that the computed values agree with the independently calculated ones. It does not show that the view's shape was arrived at independently.
13. **Attribution has one statement.** The business-case finance section now reports attribution as "not established" when a comparable comparator exists and "unknown" otherwise, the same as the comparison section. Before, finance always said "unknown", which contradicted contract VALUE-001. Returns stay unknown in both cases.
14. **Observations follow the oracle's evidence conventions.** After the custody ruling on state projections, the views were audited:
    - Statuses in the KPI-002 rows and audit states are now the ones the product writes to its unit-metric rows; the view no longer derives them itself.
    - Source event identifiers are reported in the order the product's audit export records them. The planted guardrail register now lists its checks in the order the contract's fixture describes, so the view does no regrouping.
    - Three projections remain, each emitting its phrase only on positive evidence: the two KPI-002 "not-applicable" statuses and the VALUE-001 `forecast_or_selected_target` flag, which is unavailable when the report does not say enough.
    - Fields that appear only in some states are shape rules taken from the contracts' views. `tests/end-to-end/contract-views.test.mjs` shows another state for each projection and shape rule.
    - Several checks observe product constants (`compliance_assessment`, `roi`, `payback`, `npv`, the "not cash" flags). They show the product makes no such claim and cannot fail unless the product changes.

## Context

The existing reports used closed fictional fixtures and stated that a future adapter must establish provenance and completeness before using product data. The tender campaign runs varied synthetic tenders in the deployed prod-sim environment, each in its own workspace. Its stages reuse the product's fixed fixture tenders, so one run combines a need case, an offer tender and the seeded review tender.

## Consequences

- A refresh for a new campaign takes about 15 minutes of machine time: pull the evidence artifact (about 3 minutes), `costs:azure` and `report:campaign` (under a minute), `fabric:apply` with the manifest (about 7 minutes) and the headless render (about 1 minute). The documented figures are then updated by hand from `summary.md`.
- The campaign's own lifecycle facts, read from the product's audit views, agree with this adapter on which runs reached a signed award (on the final campaign, 3 of 6 scripted and 2 of 6 model-driven) and on accepted submissions per run. That is a cross-check between two readers of the same product, not independent evidence.
- Effort has coverage only where the campaign posted declared effort to a deployment that includes the effort store. Otherwise it is reported as missing.
- The award stage of a run uses seeded review-tender offers, not the offers submitted in the same run. Competition counts and award records therefore describe different offers, and the reports say so.
- Campaign figures have no oracle contract. They are checked by a separately written SQL recompute, which is not independent evidence. See [Fabric KPI reporting](fabric-kpi-reporting.md).
- The reports measure the synthetic system's behaviour. They are not measurements of Estonian procurement.
- Judged by the oracle's campaign step (`python -m oracle.campaign`, profile `ci-local`) on 2026-12-06, in both modes: all six contracts pass (KPI-001 3 of 3 checks, KPI-002 6 of 6, OUTCOME-001 6 of 6, OUTCOME-002 6 of 6, VALUE-001 7 of 7, VALUE-002 7 of 7). An earlier run failed the two KPI roll-up checks only because the oracle compared `78` and `78.0` as text; the oracle now compares numbers by value.
- The scenario module declares each observation's derivation. Four evidence items are declared as projections: the KPI-001 population, the KPI-002 roll-ups, the OUTCOME-002 guardrail summary and the VALUE-001 planning assumptions. The rest are fields.
- A local oracle run is a cross-check on unprotected evidence. It is not acceptance of a ticket.

## Open questions

- The figures come from one campaign, the final deployed one. A run declared incomplete keeps its declared effort and its started response in the KPI figures; whether declared effort should be dropped for a run that did no work is open. Owner: unknown.
- Why one run per mode ended without a signed award (the revision and withdrawal tender when scripted, the late-offer tender when model-driven). Owner: campaign session.
- Contract acceptance for KPI-001/002, OUTCOME-001/002 and VALUE-001/002 needs journeys run in the deployed environment with real models and independently protected evidence. The local runs used a stand-in for the model-driven actor.
- See the [campaign measurement assumptions](../assumptions/campaign-measurement.md).

## Sources

- [#100](https://github.com/JoranBergfeld/procurement-automation/issues/100), [#103](https://github.com/JoranBergfeld/procurement-automation/issues/103), [#104](https://github.com/JoranBergfeld/procurement-automation/issues/104)
- [KPI framework](https://github.com/JoranBergfeld/procurement-automation/issues/8) and [measurement event model](https://github.com/JoranBergfeld/procurement-automation/issues/15)
