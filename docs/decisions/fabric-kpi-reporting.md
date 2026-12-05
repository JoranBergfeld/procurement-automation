# Fabric KPI reporting

**Status:** Implemented for synthetic data. Verified live on the Fabric trial capacity by applying, destroying and reapplying from scratch.

## Decision

Synthetic KPI-001 and KPI-002 data is published to a Microsoft Fabric lakehouse and shown in a Direct Lake semantic model with a single-page report. Every Fabric artefact is created by idempotent code (`procurement-system/scripts/fabric-kpis.mjs`) and can be torn down by the same code:

- workspace;
- capacity assignment;
- role assignments;
- lakehouse and tables;
- semantic model;
- report.

The only manual step is activating the user's Fabric licence or trial.

The append-only source observation log stays the authority. Fabric tables are overwritten and rebuilt on each run. Fabric figures are reported only once reconciliation passes on the data read back from Fabric. Reconciliation has three parts:

- every check in the approved KPI contract;
- the source digest and row count;
- a recompute from the source rows held in Fabric;
- a DAX query of the refreshed semantic model, compared with totals from the local source.

Tables are loaded from typed Parquet, because CSV type inference dropped timestamp offsets in the first live run. The reconciliation results are published with the KPIs.

## Context

The [Azure deployment envelope](azure-deployment-envelope.md) treats Fabric as conditional, rebuildable analytics, not an authoritative store. Ticket [#100](https://github.com/JoranBergfeld/procurement-automation/issues/100) asks for KPIs reconciled against their sources.

The user asked for everything in Fabric to be created programmatically so it can be recreated at will. The user chose the Fabric trial capacity. A paid F2 capacity (`procurement-system/infrastructure/fabric-capacity.bicep`, Sweden Central) is available only with separate cost approval, and the script suspends it after each run.

## Consequences

- Fabric can be deleted and recreated with no data loss.
- The fake-port tests cover the export, reconciliation and dashboard definitions without Azure access.
- The live adapter is covered only by live runs.
- The recompute uses the same calculator as the source, so it proves round-trip fidelity, not independent correctness. The contract oracle provides the independent check.

## Open questions

- See the [Fabric KPI reporting assumptions](../assumptions/fabric-kpi-reporting.md).
