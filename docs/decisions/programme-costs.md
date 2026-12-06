# Programme cost instrumentation

**Status:** Synthetic implementation under delegation for [#152](https://github.com/JoranBergfeld/procurement-automation/issues/152), pending owner ratification. It does not demonstrate the issue's live measurement acceptance.

## Context and decision

The existing campaign report has declared effort and a partial Azure consumption total, but no complete programme-cost record or per-case invoice. The owner asked for costs by procedure and inference by case. We chose the following reversible reporting rules under delegation:

- Keep programme-cost entries outside the repository. Require a source, reporting period, currency, classification and mode for each entry, and distinguish actuals, estimates and parameters. Do not invent rates or amounts. Use a single currency and do not infer exchange rates.
- Record provider-reported token usage on successful and handled failed government-agent runs when the provider supplies it. Preserve cache details and flag retried requests whose earlier usage is unavailable. Price each run only against a sourced, effective rate matching its recorded provider, endpoint, deployment, model and version. The served model is unverified. These prices are **estimates**, not case-level invoices.
- Require both `procurement-environment` and `cost-center` on each Azure billing record used for allocation. The resource tags from [#156](https://github.com/JoranBergfeld/procurement-automation/issues/156) do not prove billing records inherit them. Untagged or out-of-scope charges remain unallocated.
- For each separately reported campaign mode, allocate each included shared period cost equally among cases created during that period. Group the resulting unit amounts by recorded product workflow and unit type, with manifest unit type as a labelled fallback, and put the cost per procedure or call-off beside the existing effort KPI. Missing product workflow remains unknown. This is a simple convention, not evidence that procedures consume equal resources. Matched modes are not separate tenders and must not be summed.
- An operator must explicitly provide category coverage, a complete cohort and evidence of complete inference capture. Missing records, rates, retry usage, cache details, tags or reconciliation remain unknown. The report withholds a complete unit-cost KPI when relevant coverage is missing, the period is open, a campaign image is excluded, has no declared digest or is reused, or an older case has recorded inference activity within the period.
- Require an explicit `included`, `excluded` or `unknown` declaration for inference in Azure charges. Add direct inference estimates to shared costs only when excluded; do not add them a second time when included. When overlap is unknown, the complete total stays unknown.

The model, source handling, coverage and command are described in the [operating guide](../operations/programme-costs.md). This is additive to existing business-case figures; ROI, payback and national programme cost remain unknown.

## Consequences and outstanding work

The cost calculation depends on operator declarations; it does not reconcile them to invoices or certify completeness. The report is restricted to synthetic campaign exports; workflow is product-backed only where a case record exists, while fixture joins remain campaign declarations. It does not capture synthetic campaign actors or other callers. Each government-agent provider call is recorded per case, journaled before the call and reconciled into the workspace after discarded operations and process stops; see the [inference call ledger](inference-call-ledger.md) for the remaining gaps. Independently reconcile usage before marking inference capture complete. No live billable request, financial data, allocation reconciliation or acceptance is claimed here.

The workload and billing owners must supply authorized period costs, rates and evidence for the allocation population, tags, inference overlap and capture completeness; validate equal allocation or choose a replacement. Owner ratification and a real measurement remain open. The synthetic workflow instrumentation for [#150](product-measurement-context.md) does not complete the broader product case-data work in [#146](https://github.com/JoranBergfeld/procurement-automation/issues/146).

## Sources

- [#152](https://github.com/JoranBergfeld/procurement-automation/issues/152), [cost tags and alerts](cost-tags-and-alerts.md), [campaign measurement and reporting](campaign-measurement-and-reporting.md), [Foundry agent runtime](foundry-agent-runtime.md).
- [Programme cost assumptions](../assumptions/programme-costs.md).
