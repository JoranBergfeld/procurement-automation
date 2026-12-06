# Fabric KPI reporting

**Status:** Implemented for synthetic data. Verified live on the Fabric trial capacity on 2026-12-06 with the contract fixtures and both deployed campaigns: the workspace `procurement-kpis-synthetic` now holds the two datasets of the final campaign (`C261206034708`), which replaced those of the first (`C261206004139`).

## Decision

Synthetic KPI data is published to a Microsoft Fabric lakehouse and shown in a Direct Lake semantic model with a single-page report. Every Fabric artefact is created by idempotent code (`procurement-system/scripts/fabric-kpis.mjs`) and can be torn down by the same code:

- workspace;
- capacity assignment;
- role assignments;
- lakehouse and tables;
- semantic model;
- report.

The only manual step is activating the user's Fabric licence or trial. Only an active trial (`FT*`/`FTL*`) capacity is used unless a paid capacity is named explicitly; Premium Per User capacities are never selected.

The append-only source observation log stays the authority. Fabric tables are overwritten and rebuilt on each run. Fabric figures are reported only once reconciliation passes on the data read back from Fabric.

### Data sources

`fabric:apply` always publishes the two contract fixtures, KPI-001 and KPI-002. With `--campaign-manifest=<file>` or `FABRIC_CAMPAIGN_MANIFEST` it also publishes a tender campaign export, as one dataset per run mode (`CAMPAIGN-<campaign>-scripted`, `CAMPAIGN-<campaign>-model-driven`). See [Campaign measurement and reporting](campaign-measurement-and-reporting.md).

### Reconciliation

| Check | Applies to | What it shows |
|---|---|---|
| Every check in the KPI contract, compared by value against rows read back from Fabric | KPI-001, KPI-002 | The Fabric rows carry the figures the contract expects. This comparison is numeric and ignores extra fields; the Python oracle is stricter and is run separately on journey observations. |
| Source digest and row count | All datasets | The source rows in Fabric are the rows that were exported. |
| Recompute from the source rows held in Fabric | All datasets | Round-trip fidelity. It uses the product's own calculator. |
| Separate SQL recompute over the workspace images | Campaign datasets | Agreement between two implementations. See "How independent the recompute is". |
| One query per report visual, compared with the local source tables | The report | Each visual's own query returns the rows the source says it must show. |
| The stored report definition read back from Fabric | The report | Fabric holds the visuals that were checked. |

Tables are loaded from typed Parquet, because CSV type inference dropped timestamp offsets in the first live run. The reconciliation results are published with the KPIs.

### How independent the recompute is

Stated plainly:

- The **Fabric recompute** runs the same calculator on the source rows read back from Fabric. It proves that Fabric did not alter the data. It proves nothing about whether the calculator is right.
- The **SQL recompute** (`src/reporting/campaign-recompute.ts`) is a second implementation: SQL over the workspace images, sharing no code with the calculator or the campaign adapter. It was written in the same session, reads the same images and uses the same reading of what each table means. It detects calculator, adapter and export defects. It cannot detect a wrong mapping shared by both, or wrong source data. It is not independent evidence.
- For the **contract fixtures**, the independent check is the oracle contract, whose expected values were calculated by a different author. Campaign data has no contract, so it has no independent check.

### `excluded_missing_dates`

Decided on 2026-12-05 by the implementing session under the owner's delegation. The contract owner has not confirmed it.

`excluded_missing_dates` counts procedures that were published and reached signature but whose recorded dates give no valid interval. In the evidence model that is a signature recorded before the publication ("invalid order"). Unknown publication applicability is no longer folded into this count; it is reported as its own exclusion, `excluded_unknown_applicability`.

The [KPI framework](https://github.com/JoranBergfeld/procurement-automation/issues/8) lists three exclusions for "published procedures reaching signature": no publication, no signature, missing dates. Not knowing whether publication applies is not a statement about dates, so it does not belong in that count. Both KPI contracts expect 0 for this field, so no contract check distinguishes the readings, and both contracts still pass.

One limitation remains. The evidence model cannot record an event that is known to have happened but has no timestamp. Such a case appears as no publication or no signature.

### Report visuals

The report's visuals are checked, not only the model's measures:

- `fabric:apply` runs each visual's own query against the refreshed model and compares the rows with the local source.
- `scripts/fabric-report-visuals.mjs` renders the report in headless Edge through the Power BI embed API, exports the data each rendered visual shows, and saves a screenshot. Cards are compared by displayed value and tables by row count. It needs two optional packages (`npm i --no-save playwright-core powerbi-client`).

On each deployed campaign, the live run passed every check, with the same counts both times: KPI-001 5 of 5, KPI-002 8 of 8, each campaign dataset 3 of 3 (source digest, recompute, SQL recompute), 7 of 7 visual queries, and the stored report matched its definition. The rendered page showed 4 datasets, 205 source observations, 19 checks passed and 0 failed.

Inspecting the rendered page changed the design. The first version had cards that summed eligible, observed and missing units across every dataset and metric, which mixed procedures with responses and added separate runs of one tender. The measures matched the source, so no value check could have caught it. Those cards were removed. The page now carries a caution on the canvas, shows counts without decimals, names the dataset on every reconciliation row, and keeps the `passed` column in view. With real campaign data, elapsed means of a few seconds all read as 0.01 hours, so elapsed means and medians now show four decimals.

## Context

The [Azure deployment envelope](azure-deployment-envelope.md) treats Fabric as conditional, rebuildable analytics, not an authoritative store. Ticket [#100](https://github.com/JoranBergfeld/procurement-automation/issues/100) asks for KPIs reconciled against their sources.

The user asked for everything in Fabric to be created programmatically so it can be recreated at will. The user chose the Fabric trial capacity. A paid F2 capacity (`procurement-system/infrastructure/fabric-capacity.bicep`, Sweden Central) is available only with separate cost approval, and the script suspends it after each run.

## Consequences

- Fabric can be deleted and recreated with no data loss.
- The fake-port tests cover the export, reconciliation, campaign datasets and visual checks without Azure access.
- The live adapter and the rendered-visual check are covered only by live runs.
- The Power BI "export report to image" API is disabled at tenant level, so `fabric:apply` records the render as not available. The headless render is the workaround.
- The two wide tables need horizontal scrolling to show their last columns.

## Open questions

- Confirmation of the `excluded_missing_dates` reading by the contract owner. Trigger: the next KPI contract revision.
- See the [Fabric KPI reporting assumptions](../assumptions/fabric-kpi-reporting.md).
