# Fabric KPI reporting

These assumptions underpin the synthetic KPI export to Microsoft Fabric ([#100](https://github.com/JoranBergfeld/procurement-automation/issues/100), spec [#57](https://github.com/JoranBergfeld/procurement-automation/issues/57)). The supporting decision is [Fabric KPI reporting](../decisions/fabric-kpi-reporting.md).

## Assumptions

### `excluded_missing_dates` counts invalid order only

**Status:** Decided by the implementing session on 2026-12-05; not confirmed by the contract owner. See the [decision](../decisions/fabric-kpi-reporting.md).

The KPI-002 contract field `excluded_missing_dates` is reconciled as the calculator's `invalid_order` count for the publication interval: published and signed, but the recorded dates give no valid interval. Unknown publication applicability is reported separately as `excluded_unknown_applicability`. The timing statuses `missing-start`, `missing-signature` and `invalid-order` are all reported as "unavailable".

**Evidence:** Every check in `oracle/contracts/kpi-001.json` and `kpi-002.json` passes under this reading in `tests/end-to-end/fabric-kpi.test.mjs`. Both contracts expect 0 for the field, so they do not distinguish this reading from the earlier one.

**Inference:** The contract does not define the field's composition. The KPI framework lists "missing dates" as an exclusion among published procedures reaching signature.

**Impact if false:** The reconciled exclusion count may disagree with the intended KPI definition.

**Validation:** The contract owner confirms the definition. Owner unknown; trigger: the next KPI contract revision.

### Typed Parquet keeps Fabric from reinterpreting values

**Status:** Mitigated; verified live on the synthetic data.

Fabric "Load to tables" cannot apply an explicit schema to CSV files. In the first live run, CSV inference loaded `instant`, `recorded_at` and `as_of` as `datetime2`, which dropped their UTC offsets. The source-digest and recompute checks then failed, so the run failed closed. The export now writes typed Parquet, which stores instants as text, hours as doubles and flags as booleans.

**Evidence:**

- The live recreate of 2026-12-05 passed every check, and its `observed_column_types` show `varchar` instants, `float` numbers and `bit` flags.
- Read-back values are coerced to the declared schema.
- The semantic model refuses to build if a numeric or boolean column was loaded as text.
- Reconciliation fails if a value changes, including an altered instant.

**Impact if false:** Fabric figures that differ from the source fail reconciliation. They are not reported.

**Validation:** Check `observed_column_types` in the live evidence on each `fabric:apply` run. Owner unknown; trigger: a Fabric load or Parquet library upgrade.

### A trial or F2 capacity in the tenant's home region is acceptable for synthetic data

**Status:** Conditional; residency not verified.

Fabric data resides in the region of the capacity it is assigned to. A trial capacity's region is set by Fabric, not by this repository. The current trial capacity (FTL4) is in West Europe, not the qualified Sweden Central region. Only synthetic data may be published.

**Impact if false:** Non-synthetic or regulated data would require a qualified, region-pinned capacity and a new decision. See the [Azure region and data boundary](../decisions/azure-region-and-data-boundary.md) decision.

**Validation:** The live evidence records the capacity region. Owner unknown; trigger: any proposal to publish non-synthetic data.

### Report licensing below F64

**Status:** Conditional.

Below F64, viewing Power BI items requires Pro or Premium Per User licensing, or a trial.

**Impact if false:** Report access is limited; the lakehouse and semantic model remain usable.

**Validation:** Recheck licensing when moving beyond a single synthetic workspace. Owner unknown.
