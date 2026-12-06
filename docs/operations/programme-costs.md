# Programme cost reporting

`npm run report:campaign` accepts synthetic campaign exports. Optional `--cost-model=<file>` adds a sourced cost model to the report; omit it to show observed inference usage and unknown prices. `--as-of=<offset-qualified timestamp>` defaults to the campaign export time. Outputs include `programme-costs.json` and a cost column next to effort in `summary.md`.

Keep actual cost inputs and outputs in authorized storage; do not commit confidential financial data, supplier information or procurement records to this public repository. `--costs` consumes the existing partial Azure totals for the business-case report; it is **not** a substitute for, or automatically merged into, `--cost-model`.

## Input contract

This example contains **illustrative parameters only**, not rates, invoices or a measurement. It deliberately declares incomplete coverage and uses a placeholder model binding; replace every example value with an authorized source before use.

```json
{
  "version": 1,
  "period": { "from": "2026-01-01", "to": "2026-01-31" },
  "currency": "USD",
  "environment": "test",
  "costCenter": "example-only",
  "entries": [
    {
      "id": "example-azure",
      "mode": "scripted",
      "category": "azure",
      "amount": 0,
      "currency": "USD",
      "source": "illustrative parameter, replace with authorized source",
      "recordedAt": "2026-02-02T00:00:00Z",
      "period": { "from": "2026-01-01", "to": "2026-01-31" },
      "classification": "parameter",
      "tags": { "procurement-environment": "test", "cost-center": "example-only" }
    }
  ],
  "rates": [
    {
      "id": "example-rate",
      "source": "illustrative parameter, replace with authorized rate",
      "currency": "USD",
      "period": { "from": "2026-01-01", "to": "2026-01-31" },
      "binding": {
        "provider": "azure-ai-foundry",
        "deployment": "example",
        "modelName": "example",
        "modelVersion": "example",
        "endpointHost": "example.invalid"
      },
      "inputPerMillion": 0,
      "cachedInputPerMillion": null,
      "outputPerMillion": 0
    }
  ],
  "coverage": [
    {
      "mode": "scripted",
      "completeCategories": [],
      "cohortComplete": false,
      "cohortSource": "not yet reconciled",
      "inferenceComplete": false,
      "inferenceSource": "not yet reconciled",
      "inferenceInAzure": "unknown"
    }
  ]
}
```

- The reporting period is inclusive UTC dates. Each entry must cover the entire period, specify an offset-qualified recording timestamp and use the report currency. Entries recorded after `--as-of` are not included and prevent their category from being marked complete at that cutoff. Use unique entry IDs. Azure credits may be negative. Other expenses may be classified `actual`, `estimate` or `parameter`; a source is mandatory. In particular, do not treat the illustrative zeroes above as real costs.
- Categories are `build-labour`, `run-operations-labour`, `azure`, `licences`, `onboarding-training`, and `change-management`. `completeCategories` asserts that all entries for each listed category and mode have been captured; even a known zero requires a sourced zero entry. Category coverage is operator-declared, not independently verified.
- For each Azure entry, the billing record must contain both `procurement-environment` and `cost-center` tags matching the requested scope. Tag keys are case-insensitive; values must match exactly. Untagged records are unallocated, and conflicting scopes are excluded. Resource tags alone do not prove billing allocation or completeness.
- `mode` must match the campaign mode. Split shared charges between modes using a sourced method before input; do not duplicate the whole charge across modes. `cohortComplete` declares that all cases created in the period for that mode are present; `cohortSource` identifies the supporting evidence. The report does not verify this assertion.
- Each rate is in the report currency per million tokens, with a unique ID, source, effective UTC period and exact recorded model binding. Input includes cached tokens; when available, cached tokens use `cachedInputPerMillion` and the remainder uses `inputPerMillion`. Set the cached rate to `null` only if unknown. Unknown cache usage or rate, unmatched or overlapping rates, missing token usage and unmeasured retry attempts prevent a complete inference amount. Exact matches price against the requested binding, while the served model remains unverified.
- `inferenceComplete` asserts that the government-agent workspace records cover all relevant inference attempts in the mode and period, supported by `inferenceSource`. The [inference call ledger](../decisions/inference-call-ledger.md) does **not** establish completeness: interrupted calls without usage, other callers, synthetic campaign actors and runs recorded before the ledger can leave gaps. Each unit's `inference` section reports `ledgerCalls`, `recoveredCalls` (calls from discarded operations or reconciled from the call journal, with run status `discarded` when no run record survived), `interruptedCalls` (calls journaled before a process stop with no outcome; priced as `usage-missing`, so the total stays unknown) and `runsWithoutCallRecord` (runs read from the older run record). An `inference.capture_lost` signal means a discarded call could not be recovered immediately; the call journal retries it. The `inference.journal.begin_failed`, `inference.journal.settle_failed` and `inference.journal.reconcile_failed` log events report journal faults. A `begin_failed` run never calls the model and fails as `model-unavailable`. Do not set it to `true` without independent reconciliation. Observed amounts remain token-based estimates even when coverage is declared complete.
- `inferenceInAzure` must be `included`, `excluded` or `unknown`. Add case estimates to Azure and other shared costs only when a source establishes that Azure excludes them. When included, case estimates are shown separately and not added again; when unknown, the complete combined cost is withheld.

## Interpretation and boundaries

The report allocates scoped period entries equally across cases **created** during that period, separately for each mode, then adds a workflow's direct inference estimates only when Azure excludes inference. Procedure and call-off groups remain distinct. The period is closed only from midnight UTC after its final day. A missing or mismatched image digest, reused image, outside-cohort inference activity, or incomplete coverage withholds the complete KPI. The JSON retains source entries, rates, coverage, unallocated records and known components for inspection.

These are synthetic product workflow records where available and declared fixture-case joins, not verified real procurement data. Missing product workflow remains unknown. Calculations use floating-point amounts and are not an accounting ledger. Rate-based inference is not an invoice, source completeness is not automatically reconciled, and these figures are not a national cost, ROI, payback or production-readiness assessment. See the [decision](../decisions/programme-costs.md) and [assumptions](../assumptions/programme-costs.md).
