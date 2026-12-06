# Business case validation after the synthetic controlled implementation

**Status:** Completed for the synthetic controlled implementation; the conclusion is "further controlled work". The measured values below come from one synthetic campaign in the non-production prod-sim environment: the final deployed campaign, `C261206034708`, run on the final build on 2026-12-06. They replace the values of the first deployed campaign (`C261206004139`), whose reports are kept in the evidence folder. The refresh did not change the conclusion, because the conditions it fails are not about the size of any measured value.

This record applies the validation work and completion criteria of [#14](https://github.com/JoranBergfeld/procurement-automation/issues/14). The issue remains the canonical record.

The intended destination is a successor to the current procurement system as real buyers and suppliers are onboarded. Until then, synthetic users and data exercise the system and its measurement pipeline; the synthetic campaign is not evidence that real users or procurements have been represented. The successor includes published tenders, below-simple-threshold purchases, framework call-offs and DPS call-offs in the [delegated workflow order](successor-platform-purpose.md), pending owner ratification. The present workbook's narrower coverage does not remove those workflows from successor scope.

## Decision

The evidence from the synthetic controlled implementation supports **further controlled work**. It does not support a national rollout decision, and it does not support stopping.

A rollout decision needs four things, set by the planning decisions in [#7](https://github.com/JoranBergfeld/procurement-automation/issues/7), [#9](https://github.com/JoranBergfeld/procurement-automation/issues/9), [#10](https://github.com/JoranBergfeld/procurement-automation/issues/10) and [#13](https://github.com/JoranBergfeld/procurement-automation/issues/13). None is present:

| Condition | State | Why |
|---|---|---|
| Evidence representative of Estonian procurement | Absent | Every tender, buyer, supplier and effort report is synthetic. |
| A comparable post-reform no-agent comparator | Absent | No real post-reform procurement was observed, with or without agents. A synthetic no-agent run is not that comparator. |
| An evidenced government cash saving | Absent | No budget record shows an expense reduced or avoided. |
| Complete programme costs | Absent | Only Azure consumption is observed. Labour, licences, change management and national build and run costs are not. |

Stopping is not supported either. No measured outcome shows the approach failing. The outcomes are unmeasured, which is different from negative.

The decision was made by the implementing session under the owner's delegation and is for the owner to confirm. The successor purpose does not change this conclusion: aspiration to replace the current system is not evidence of its benefits, readiness, or authority to operate.

## What the synthetic implementation showed

The figures are from **one synthetic campaign in a non-production environment**: campaign `C261206034708`, run by the deployed campaign job in prod-sim on 2026-12-06 (workflow run 47604868364, build `2de008c`, evidence artifact `sha256:0214becc…127827c`). It ran 41 scenarios in two modes; 81 of 82 runs completed. Six of the scenarios are whole tenders, so the measured population is 12 tender runs: six scripted and six model-driven. The two modes are two runs of the same six synthetic tenders and are never added together. The campaign plans three tenders to end in a signed award and three to stop before opening. No run was excluded, and the separate SQL recompute agrees with the KPI calculator.

One of the 12 tender runs is incomplete: the model-driven run of the `open-two-suppliers` tender stopped after 14 seconds, when the officer reported itself blocked in the first stage. It is kept in the population and flagged, because its workspace image is real. Its figures describe a partial run.

The reports are in [the evidence folder](../evidence/controlled-implementation/README.md); they were produced by `npm run report:campaign`. See [Campaign measurement and reporting](campaign-measurement-and-reporting.md) for how each figure is derived.

| Measure, per mode (6 tender runs each) | Scripted | Model-driven | What it is |
|---|---|---|---|
| Buyer effort declared | 6 of 6 runs, 34 h | 6 of 6 runs, 34 h | Labelled estimate. 0 h measured. |
| Supplier effort declared | 5 of 5 started responses, 15 h | 5 of 5 started responses, 15 h | Labelled estimate. 0 h measured. |
| Responses submitted | 3 of 5 started | 2 of 5 started | Observation |
| Runs reaching a signed award | 3 of 6; 3 of the 3 planned | 2 of 6; 2 of the 3 planned | Observation |
| Need to signature, signed runs | 18 s, 24 s and 29 s | 37 s and 62 s | Observation of a synthetic run |
| Publication to signature, signed runs | 12 s, 16 s and 24 s | 28 s and 53 s | Observation of a synthetic run |
| Agent runs | 23: 21 approved and applied, 0 rejected, 2 failed | 17: 16 approved, of which 15 applied; 0 rejected, 1 awaiting a decision, 0 failed | Observation |
| Agent compute time | 39 s | 28 s | Observation; not human effort |
| Guardrail checks returning a result | 13 of 13 pass | 9 of 9 pass | Record-consistency checks; compliance unknown |
| Restricted access and disclosure check | Not performed, 6 runs | Not performed, 6 runs | Gap |
| Audit evidence, concluded runs | 3 of 3 complete | 2 of 2 complete | Stored evidence hashes verified |
| Mandatory guardrail escalations | 2, both resolved | 2, both resolved | Observation |
| Incidents recorded | 0 | 0 | Classification is not recorded |

How to read them:

- **The effort hours are scenario inputs.** The campaign posts a fixed estimate for each tender (6 h for the buyer, or 4 h for one tender, and 3 h for the supplier), marked as a labelled estimate. Full coverage and equal totals in both modes follow from that. They show that declared effort reaches the reports. They say nothing about real effort. The incomplete run shows this plainly: it completed none of its 14 stages, and 6 buyer hours and 3 supplier hours were still declared for it.
- **The durations are run times.** Seconds from case creation or publication to a simulated signature measure how long scripted or model-driven actors took, not how long a procurement takes.
- **Runs without a signed award.** Three tenders per mode stop before opening by design. Scripted, the other three all reached a signed award. Model-driven, two did and the third is the incomplete run. The first deployed campaign had one unexplained run per mode without a signed award; this campaign has none.
- **The model-driven run counts are lower because of the incomplete run.** Its one requirement proposal was approved by the officer and never applied, which is the approved-but-not-applied run in the table. It also accounts for one fewer submitted response, fewer agent runs and fewer applicable guardrail checks than the scripted mode.
- **Competition is partly unknown.** Scripted, three of the four open-procedure runs have observed bids (1, 0 and 1 bidders) and one has no offer stage, so its bids are unknown. Model-driven, two have observed bids (0 and 1 bidders) and two are unknown: the run with no offer stage and the incomplete run, which is not read as zero bids. The single-bid share is unknown in both modes. The resubmission tender had one bidder. SME status is declared unknown for both suppliers. The awards were made on seeded offers, not on the offers submitted in the same run.
- **Zero breaches is not compliance.** Four of five guardrail rules returned results where they applied and all passed; the fifth, restricted access and disclosure, was not performed. Every compliance assessment is unknown.
- **Azure cost actuals are observed, and partial.** Cost Management reported USD 7.85 for the thirteen synthetic procurement resource groups with cost rows, from 2026-10-01 to 2026-12-06. It was read five minutes after the campaign's export, so the campaign's own consumption is not in it yet; the figure should be read again a day or two later. It excludes labour, licences and the Fabric trial capacity. The figure is in [the evidence file](../evidence/controlled-implementation/azure-cost-actuals.json).
- **Nothing here is an observation about Estonian procurement.**

## What stays unknown or unquantified

- **Buyer and supplier effort.** The campaign declares fixed hours as labelled estimates. They exercise the pipeline and do not measure human work. The transferred 70-hour and 160-hour references are not replaced.
- **Speed.** The observed 12 to 62 seconds are scripted or model-driven activity, not procurement lead times. The 47-day and 72-day figures remain historical references.
- **Every procurement class.** No real workflow class was measured, so below-threshold purchases, simple procurements, procedures above the EU threshold, framework call-offs and DPS call-offs all stay unquantified. No national extrapolation is performed.
- **Supplier impacts** beyond synthetic declared hours, reported separately from any government return.
- **Cash savings, attribution, payback, five-year NPV and ROI.** Each is unknown. The campaign has no no-agent comparator run, no budget record and only partial costs. The 4% real discount rate and five-year horizon remain provisional.
- **Disputes and SME participation.** In this deployed campaign the workspace had no dispute register, and SME status was a campaign-declared label. Later [synthetic product instrumentation](product-measurement-context.md) does not retroactively change these figures or establish real participation.

The 20%, 35% and 50% effort changes and the 3-, 5- and 7-year adoption paths remain unweighted illustrations. No evidence supports replacing them. Forecast purchase-price savings and joint procurement stay excluded.

## Completion criteria of #14

| Criterion | Assessment |
|---|---|
| Updated calculation model and evidence register distinguish observations, estimates, assumptions and unresolved gaps | Met for what a synthetic implementation can show: [model](../business-case-model.md), [evidence register](../business-case-evidence.md), workbook rows 101 onward, and the `register` section of the business-case report. |
| Class-level productivity, speed, supplier impacts, cashable savings and costs are reported with coverage and attribution limits | Met in form only. The reports now hold the final deployed synthetic campaign and state coverage and limits, but they describe synthetic runs. No real class has a result. |
| National extrapolation and financial scenarios are traceable and identify what cannot be quantified | Met: no extrapolation is made, and every class and every return is listed as unquantified. |
| A documented conclusion that does not presume a positive outcome | Met: this record. |

The purpose of #14, to validate the business case with usable measurements, is **not achieved**. That needs real buyers, real suppliers and a comparator.

## Consequences

- The business case stays a planning thesis with an illustrative model.
- Empirical validation needs real users and representative cases, effort reported by the people doing the work, a same-reform no-agent comparison, and a cost ledger that includes labour. Any real procurement use needs the applicable approvals and safeguards; realistic synthetic tenders alone do not provide real-world procurement evidence.
- Guardrail breaches or failed audit checks observed in synthetic runs are inputs to that phase's design. They are not evidence for or against rollout.

## Open questions

- Who confirms this conclusion and scopes the next controlled phase. Owner unknown.
- #14 is closed for the first iteration; the owner still needs to ratify its conclusion and decide how to carry the unmet real-user evidence work forward.
- Funder confirmation of the discount rate and horizon. See [Business case and counterfactual](../assumptions/business-case-and-counterfactual.md).

## Sources

- [Post-implementation validation](https://github.com/JoranBergfeld/procurement-automation/issues/14)
- [Measured business case](https://github.com/JoranBergfeld/procurement-automation/issues/104)
- [Planning model](https://github.com/JoranBergfeld/procurement-automation/issues/9) and [evidence strategy](https://github.com/JoranBergfeld/procurement-automation/issues/13)
