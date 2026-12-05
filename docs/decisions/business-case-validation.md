# Business case validation after the synthetic controlled implementation

**Status:** Completed for the synthetic controlled implementation; the conclusion is "further controlled work". The measured values will be refreshed when the deployed campaign's export is processed. A synthetic campaign cannot change the conclusion, because the conditions it fails are not about the size of any measured value.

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

- **The measurement path works on synthetic data.** Effort, durations, competition, agent outcomes, guardrail checks and audit evidence are computed from exported workspace images, by workflow, buyer context and run mode, with coverage and exclusions. See [Campaign measurement and reporting](campaign-measurement-and-reporting.md).
- **Azure cost actuals are observed.** Cost Management reported USD 4.96 for the eleven synthetic procurement resource groups with cost rows, from 2026-10-01 to 2026-12-05. The data lags usage, most of the resources were hours old when it was read, and the campaign's own consumption is not yet in it. The figure is in [the evidence file](../evidence/controlled-implementation/azure-cost-actuals.json).
- **Nothing else is an observation about Estonian procurement.**

## What stays unknown or unquantified

- **Buyer and supplier effort.** Synthetic officers and suppliers declare hours, mostly as labelled estimates. They exercise the pipeline and do not measure human work. The transferred 70-hour and 160-hour references are not replaced.
- **Speed.** Run timestamps are seconds to minutes of scripted or model-driven activity, not procurement lead times. The 47-day and 72-day figures remain historical references.
- **Every procurement class.** No real workflow class was measured, so below-threshold purchases, simple procurements, procedures above the EU threshold, framework call-offs and DPS call-offs all stay unquantified. No national extrapolation is performed.
- **Supplier impacts** beyond synthetic declared hours, reported separately from any government return.
- **Cash savings, attribution, payback, five-year NPV and ROI.** Each is unknown. The 4% real discount rate and five-year horizon remain provisional.
- **Disputes and SME participation.** The workspace has no dispute register, and SME status is a campaign-declared label.

The 20%, 35% and 50% effort changes and the 3-, 5- and 7-year adoption paths remain unweighted illustrations. No evidence supports replacing them. Forecast purchase-price savings and joint procurement stay excluded.

## Completion criteria of #14

| Criterion | Assessment |
|---|---|
| Updated calculation model and evidence register distinguish observations, estimates, assumptions and unresolved gaps | Met for what a synthetic implementation can show: [model](../business-case-model.md), [evidence register](../business-case-evidence.md), workbook rows 101 onward, and the `register` section of the business-case report. |
| Class-level productivity, speed, supplier impacts, cashable savings and costs are reported with coverage and attribution limits | Met in form only. The reports exist and state coverage and limits, but they describe synthetic runs. No real class has a result. |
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
