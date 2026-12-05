# Controlled-implementation evidence

Evidence captured on 2026-12-05 for the synthetic controlled implementation. Nothing here is a measurement of Estonian procurement.

| File | What it is | Limits |
|---|---|---|
| `azure-cost-actuals.json` | Actual cost from Azure Cost Management for the resource groups whose names contain `procurement`, 2026-10-01 to 2026-12-05. Produced by `npm run costs:azure` in `procurement-system`. It is a documented input to the business-case model. | Read before the tender campaign's consumption appeared. Cost data lags usage. A resource group with no cost rows is absent. Excludes labour, licences and the Fabric trial capacity. |

Not stored here:

- **Live Fabric reconciliation evidence.** By repository convention it is reported, not committed. `npm run fabric:apply` writes `fabric-kpi-evidence.json`, and `scripts/fabric-report-visuals.mjs` writes the rendered-visual results and a screenshot next to it.
- **The campaign's reports.** `npm run report:campaign` writes them from the campaign export. The deployed campaign's export did not exist when this evidence was captured.

See [Business case validation](../../decisions/business-case-validation.md), [Campaign measurement and reporting](../../decisions/campaign-measurement-and-reporting.md) and [Fabric KPI reporting](../../decisions/fabric-kpi-reporting.md).
