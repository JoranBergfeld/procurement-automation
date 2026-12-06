# Controlled-implementation evidence

Evidence for the synthetic controlled implementation. Everything here comes from one synthetic campaign in a non-production environment, from one recovery drill in the synthetic qualification environment, or from Azure consumption of the synthetic environments. Nothing is a measurement of Estonian procurement.

**Current campaign:** `C261206034708`, the final deployed campaign, run by the deployed campaign job in prod-sim on 2026-12-06 (workflow run 47604868364, build `2de008c`). 41 scenarios in two modes, 81 of 82 runs completed; six tenders in two modes give 12 measured tender runs. The model-driven run of the `open-two-suppliers` tender is incomplete (the officer reported itself blocked in the first stage); it is measured and flagged, not excluded. The raw evidence (run records, observations and one workspace image per run) is one OCI artifact in the evidence registry, repository `campaign-evidence/prod-sim`, tag `job-procurement-psim-pri-tenders-fbg0xpy`, digest `sha256:0214beccd7dc16328a5ed1b0014c2f7dcaf5b2fdc94ad23eaff6f6681127827c`. It is not copied here.

| File | What it is | Limits |
|---|---|---|
| `campaign-C261206034708/summary.md` | Readable summary of the campaign's KPI, outcomes, guardrail and business-case figures, and each run's declared status and ending beside what its image shows. | Scripted and model-driven rows are two runs of the same tenders and must not be added. |
| `campaign-C261206034708/kpis.json` | KPI report per mode and workflow, each run's effort reports and timing events with sources, and the result of the separate SQL recompute. | Effort is a labelled estimate posted by the campaign; durations are run times of seconds. |
| `campaign-C261206034708/outcomes.json` | Competition, agent runs, effort coverage and guardrail results, with denominators and unknowns. | Guardrail checks are record-consistency checks, not an audit. Disputes and incident classification are unknown. |
| `campaign-C261206034708/business-case.json` | Business-case view: observations, labelled estimates, assumptions and gaps, with attribution and returns unknown. | No comparator, no cash saving and only partial costs exist. |
| `azure-cost-actuals.json` | Actual cost from Azure Cost Management for the resource groups whose names contain `procurement`, 2026-10-01 to 2026-12-06. | USD 7.85 across 13 resource groups, read five minutes after the final campaign's export, so its consumption is missing. Cost data lags usage; read it again a day or two later. A resource group with no cost rows is absent. Excludes labour, licences and the Fabric trial capacity. |

**Superseded campaign:** `C261206004139`, the first deployed campaign (workflow run 47588977097, build `abd02cc`, tag `job-procurement-psim-pri-tenders-0hkkjnl`, digest `sha256:5caf79460d9180a25254e325dfd91cec3df6c311d0f95a5fadb4d82fce0068e6`). Its four report files are kept in `campaign-C261206004139/` for comparison. Its business-case file quotes the earlier cost reading of USD 5.89. No record quotes its figures as current.

**Recovery drill:** `QUAL-RECOVERY-DRILL-01`, a real planned SQL failover and failback in the synthetic qualification environment on 2026-12-06, run by an agent session under the owner's delegated instruction.

| File | What it is | Limits |
|---|---|---|
| `recovery-drill-QUAL-RECOVERY-DRILL-01/summary.md` | Readable summary: outcome, measured failover, failback and recovery times, what was found after failover, and the evidence-consistency result. | One planned failover. Measured evidence, not judged against DEPLOY-002. No unplanned-outage recovery point, no SLA, no independent observer. |
| `recovery-drill-QUAL-RECOVERY-DRILL-01/recovery-exercise.jsonl` | Every event the drill recorded, including the three journeys' outputs. | Identifiers, times, statuses and resource names only. |
| `recovery-drill-QUAL-RECOVERY-DRILL-01/recovery-evidence.json` | Evidence rebuilt from that log, labelled `measured-real-clock-drill`. | The recorded recovery time includes the wait for job output in Log Analytics. |

Reproduce the campaign reports from `procurement-system`, after pulling the evidence artifact to a directory:

```sh
npm run costs:azure -- --from=2026-10-01 --out=azure-cost-actuals.json
npm run report:campaign -- --manifest=<evidence>/campaigns/C261206034708/campaign-manifest.json --costs=azure-cost-actuals.json --out=campaign-report
```

Not stored here:

- **Live Fabric reconciliation evidence.** By repository convention it is reported, not committed. `npm run fabric:apply -- --campaign-manifest=<file>` writes `fabric-kpi-evidence.json`, and `scripts/fabric-report-visuals.mjs` writes the rendered-visual results and a screenshot next to it.
- **The assurance export** (`outcomes-audit.json`), which adds per-run provenance to the outcomes report. The report command writes it; it holds no bid content.

See [Business case validation](../../decisions/business-case-validation.md), [Campaign measurement and reporting](../../decisions/campaign-measurement-and-reporting.md) and [Fabric KPI reporting](../../decisions/fabric-kpi-reporting.md).
