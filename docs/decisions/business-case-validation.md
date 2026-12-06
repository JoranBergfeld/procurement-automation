# Business case validation after the synthetic controlled implementation

**Status:** Completed for the synthetic controlled implementation; the conclusion is "further controlled work". The measured values below come from one synthetic campaign in the non-production prod-sim environment (campaign `C261206004139`, 2026-12-06). A second campaign will run on the final build; refreshing these values does not change the conclusion, because the conditions it fails are not about the size of any measured value.

This record applies the validation work and completion criteria of [#14](https://github.com/JoranBergfeld/procurement-automation/issues/14). The issue remains the canonical record.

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

The decision was made by the implementing session under the owner's delegation and is for the owner to confirm.

## What the synthetic implementation showed

The figures are from **one synthetic campaign in a non-production environment**: campaign `C261206004139`, run by the deployed campaign job in prod-sim on 2026-12-06 (workflow run 47588977097, build `abd02cc`, evidence artifact `sha256:5caf7946…0068e6`). It ran 40 scenarios in two modes; all 80 runs completed. Six of the scenarios are whole tenders, so the measured population is 12 tender runs: six scripted and six model-driven. The two modes are two runs of the same six synthetic tenders and are never added together. No run was excluded, and the separate SQL recompute agrees with the KPI calculator.

The reports are in [the evidence folder](../evidence/controlled-implementation/README.md); they were produced by `npm run report:campaign`. See [Campaign measurement and reporting](campaign-measurement-and-reporting.md) for how each figure is derived.

| Measure, per mode (6 tender runs each) | Scripted | Model-driven | What it is |
|---|---|---|---|
| Buyer effort declared | 6 of 6 runs, 34 h | 6 of 6 runs, 34 h | Labelled estimate. 0 h measured. |
| Supplier effort declared | 5 of 5 started responses, 15 h | 5 of 5 started responses, 15 h | Labelled estimate. 0 h measured. |
| Responses submitted | 3 of 5 started | 3 of 5 started | Observation |
| Runs reaching a signed award | 2 of 6 | 2 of 6 | Observation |
| Need to signature, signed runs | 14 s and 20 s | 47 s and 59 s | Observation of a synthetic run |
| Publication to signature, signed runs | 9 s and 13 s | 38 s and 49 s | Observation of a synthetic run |
| Agent runs | 23: 20 approved and applied, 0 rejected, 3 failed | 24: 18 approved and applied, 0 rejected, 1 awaiting a decision, 5 failed | Observation |
| Agent compute time | 39 s | 37 s | Observation; not human effort |
| Guardrail checks returning a result | 12 of 12 pass | 12 of 12 pass | Record-consistency checks; compliance unknown |
| Restricted access and disclosure check | Not performed, 6 runs | Not performed, 6 runs | Gap |
| Audit evidence, concluded runs | 2 of 2 complete | 2 of 2 complete | Stored evidence hashes verified |
| Mandatory guardrail escalations | 3, all open | 3, all open | Observation |
| Incidents recorded | 0 | 0 | Classification is not recorded |

How to read them:

- **The effort hours are scenario inputs.** The campaign posts a fixed estimate for each tender (6 h for the buyer, or 4 h for one tender, and 3 h for the supplier), marked as a labelled estimate. Full coverage and equal totals in both modes follow from that. They show that declared effort reaches the reports. They say nothing about real effort.
- **The durations are run times.** Seconds from case creation or publication to a simulated signature measure how long scripted or model-driven actors took, not how long a procurement takes.
- **Four runs per mode have no signed award.** Three scenarios have no award stage by design. In one further run per mode the award stage did not end in a signed award (the revision and withdrawal tender when scripted, the late-offer tender when model-driven). The cause is for the campaign's owner to explain.
- **Competition is partly unknown.** Among the four open-procedure runs per mode, three have observed bids (1, 0 and 1 bidders) and one has no offer stage, so its bids are unknown and the single-bid share is unknown. The resubmission tender had one bidder. SME status is declared unknown for both suppliers. The awards were made on seeded offers, not on the offers submitted in the same run.
- **Zero breaches is not compliance.** Four of five guardrail rules returned results and all passed; the fifth was not performed. Every compliance assessment is unknown.
- **Azure cost actuals are observed, and partial.** Cost Management reported USD 5.89 for the twelve synthetic procurement resource groups with cost rows, from 2026-10-01 to 2026-12-06. It was read within the hour after the campaign, so most of the campaign's own consumption is not in it yet. It excludes labour, licences and the Fabric trial capacity. The figure is in [the evidence file](../evidence/controlled-implementation/azure-cost-actuals.json).
- **Nothing here is an observation about Estonian procurement.**

## What stays unknown or unquantified

- **Buyer and supplier effort.** The campaign declares fixed hours as labelled estimates. They exercise the pipeline and do not measure human work. The transferred 70-hour and 160-hour references are not replaced.
- **Speed.** The observed 9 to 59 seconds are scripted or model-driven activity, not procurement lead times. The 47-day and 72-day figures remain historical references.
- **Every procurement class.** No real workflow class was measured, so below-threshold purchases, simple procurements, procedures above the EU threshold, framework call-offs and DPS call-offs all stay unquantified. No national extrapolation is performed.
- **Supplier impacts** beyond synthetic declared hours, reported separately from any government return.
- **Cash savings, attribution, payback, five-year NPV and ROI.** Each is unknown. The campaign has no no-agent comparator run, no budget record and only partial costs. The 4% real discount rate and five-year horizon remain provisional.
- **Disputes and SME participation.** The workspace has no dispute register, and SME status is a campaign-declared label.

The 20%, 35% and 50% effort changes and the 3-, 5- and 7-year adoption paths remain unweighted illustrations. No evidence supports replacing them. Forecast purchase-price savings and joint procurement stay excluded.

## Completion criteria of #14

| Criterion | Assessment |
|---|---|
| Updated calculation model and evidence register distinguish observations, estimates, assumptions and unresolved gaps | Met for what a synthetic implementation can show: [model](../business-case-model.md), [evidence register](../business-case-evidence.md), workbook rows 101 onward, and the `register` section of the business-case report. |
| Class-level productivity, speed, supplier impacts, cashable savings and costs are reported with coverage and attribution limits | Met in form only. The reports now hold one deployed synthetic campaign and state coverage and limits, but they describe synthetic runs. No real class has a result. |
| National extrapolation and financial scenarios are traceable and identify what cannot be quantified | Met: no extrapolation is made, and every class and every return is listed as unquantified. |
| A documented conclusion that does not presume a positive outcome | Met: this record. |

The purpose of #14, to validate the business case with usable measurements, is **not achieved**. That needs real buyers, real suppliers and a comparator.

## Consequences

- The business case stays a planning thesis with an illustrative model.
- The next controlled phase needs real users on real or realistic tenders, effort reported by the people doing the work, a same-reform no-agent comparison, and a cost ledger that includes labour.
- Guardrail breaches or failed audit checks observed in synthetic runs are inputs to that phase's design. They are not evidence for or against rollout.

## Open questions

- Who confirms this conclusion and scopes the next controlled phase. Owner unknown.
- Whether #14 is closed with this conclusion or kept open for a controlled phase with real users. Owner: repository owner.
- Funder confirmation of the discount rate and horizon. See [Business case and counterfactual](../assumptions/business-case-and-counterfactual.md).

## Sources

- [Post-implementation validation](https://github.com/JoranBergfeld/procurement-automation/issues/14)
- [Measured business case](https://github.com/JoranBergfeld/procurement-automation/issues/104)
- [Planning model](https://github.com/JoranBergfeld/procurement-automation/issues/9) and [evidence strategy](https://github.com/JoranBergfeld/procurement-automation/issues/13)
