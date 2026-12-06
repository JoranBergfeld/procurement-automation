# Controlled-implementation evidence

Evidence for the synthetic controlled implementation. Everything here comes from one synthetic campaign in a non-production environment, or from Azure consumption of the synthetic environments. Nothing is a measurement of Estonian procurement.

**Campaign:** `C261206004139`, run by the deployed campaign job in prod-sim on 2026-12-06 (workflow run 47588977097, build `abd02cc`). 40 scenarios in two modes, 80 runs completed; six tenders in two modes give 12 measured tender runs. The raw evidence (run records, observations and one workspace image per run) is one OCI artifact in the evidence registry, repository `campaign-evidence/prod-sim`, tag `job-procurement-psim-pri-tenders-0hkkjnl`, digest `sha256:5caf79460d9180a25254e325dfd91cec3df6c311d0f95a5fadb4d82fce0068e6`. It is not copied here.

| File | What it is | Limits |
|---|---|---|
| `campaign-C261206004139/summary.md` | Readable summary of the campaign's KPI, outcomes, guardrail and business-case figures. | Scripted and model-driven rows are two runs of the same tenders and must not be added. |
| `campaign-C261206004139/kpis.json` | KPI report per mode and workflow, each run's effort reports and timing events with sources, and the result of the separate SQL recompute. | Effort is a labelled estimate posted by the campaign; durations are run times of seconds. |
| `campaign-C261206004139/outcomes.json` | Competition, agent runs, effort coverage and guardrail results, with denominators and unknowns. | Guardrail checks are record-consistency checks, not an audit. Disputes and incident classification are unknown. |
| `campaign-C261206004139/business-case.json` | Business-case view: observations, labelled estimates, assumptions and gaps, with attribution and returns unknown. | No comparator, no cash saving and only partial costs exist. |
| `azure-cost-actuals.json` | Actual cost from Azure Cost Management for the resource groups whose names contain `procurement`, 2026-10-01 to 2026-12-06. | Read within the hour after the campaign, so most of its consumption is missing. Cost data lags usage. A resource group with no cost rows is absent. Excludes labour, licences and the Fabric trial capacity. |

Reproduce from `procurement-system`, after pulling the evidence artifact to a directory:

```sh
npm run costs:azure -- --from=2026-10-01 --out=azure-cost-actuals.json
npm run report:campaign -- --manifest=<evidence>/campaigns/C261206004139/campaign-manifest.json --costs=azure-cost-actuals.json --out=campaign-report
```

Not stored here:

- **Live Fabric reconciliation evidence.** By repository convention it is reported, not committed. `npm run fabric:apply -- --campaign-manifest=<file>` writes `fabric-kpi-evidence.json`, and `scripts/fabric-report-visuals.mjs` writes the rendered-visual results and a screenshot next to it.
- **The assurance export** (`outcomes-audit.json`), which adds per-run provenance to the outcomes report. The report command writes it; it holds no bid content.

See [Business case validation](../../decisions/business-case-validation.md), [Campaign measurement and reporting](../../decisions/campaign-measurement-and-reporting.md) and [Fabric KPI reporting](../../decisions/fabric-kpi-reporting.md).
