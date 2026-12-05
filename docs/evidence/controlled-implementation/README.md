# Controlled-implementation evidence

Evidence captured on 2026-12-05 for the synthetic controlled implementation. Everything here is synthetic or describes Azure consumption of the synthetic environments. Nothing is a measurement of Estonian procurement.

| File | What it is | Limits |
|---|---|---|
| `azure-cost-actuals.json` | Actual cost from Azure Cost Management for the resource groups whose names contain `procurement`, 2026-10-01 to 2026-12-05. Produced by `npm run costs:azure` in `procurement-system`. | Read before the tender campaign's consumption appeared. Cost data lags usage. A resource group with no cost rows is absent. Excludes labour, licences and the Fabric trial capacity. |
| `fabric-kpi-live-run.json` | Summary of a live `npm run fabric:apply` on the Fabric trial capacity: reconciliation checks per dataset and the per-visual query checks. | The data is the two contract fixtures and a locally generated fixture campaign export (`LOCAL-FIXTURE`), not the deployed campaign. |
| `fabric-kpi-report-rendered.json` | What each rendered report visual showed, read through the Power BI embed API in headless Edge by `scripts/fabric-report-visuals.mjs`. | Cards are compared by displayed value and tables by row count. |
| `fabric-kpi-report-fixture-data.png` | Screenshot of the rendered report page from the same run. | Shows fixture data. The two wide tables scroll horizontally. |

The campaign's own reports are written by `npm run report:campaign` from the campaign export and are not stored here yet, because the deployed campaign's export did not exist when this evidence was captured.

See [Business case validation](../../decisions/business-case-validation.md), [Campaign measurement and reporting](../../decisions/campaign-measurement-and-reporting.md) and [Fabric KPI reporting](../../decisions/fabric-kpi-reporting.md).
