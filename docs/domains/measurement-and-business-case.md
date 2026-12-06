# Measurement, KPIs and business case

**Status:** implemented for synthetic mode only; [real mode](../../README.md#operating-modes) is under construction and refused at startup. The KPI, outcome, business-case and programme-cost calculators, the campaign report and the Fabric analytics estate all run on synthetic tenders. The TED baseline ingester reads public data, but publishing it to Fabric is blocked. No real buyer or supplier effort has been measured, no **no-agent counterfactual** exists, and no return (ROI, payback or NPV) has been established. Several supporting decisions were delegated and are pending owner ratification.

## Why this domain

The programme exists to test one business question: compared with post-reform procurement *without* agents, does agent-to-agent procurement free buyer capacity and shorten procedures? The [business case model](../business-case-model.md) is a planning thesis and an illustrative model, not a validated investment case. This domain keeps that question honest:

- It turns workspace records into KPIs that can be recomputed and that state their **measurement coverage**. Nobody types the numbers into a spreadsheet.
- It keeps apart the value types the glossary distinguishes. **Freed officer capacity** is not a **realised cash saving**. A **contract-price saving** is tracked but never forecast as a benefit. Supplier effort is reported but is not part of the **government financial view**. See the [spec (#57)](https://github.com/JoranBergfeld/procurement-automation/issues/57), the [KPI framework (#8)](https://github.com/JoranBergfeld/procurement-automation/issues/8) and the [business-case model (#9)](https://github.com/JoranBergfeld/procurement-automation/issues/9).
- It does not credit agents with the effects of the legal reform of 1 November 2026. The only valid comparator is post-reform procurement without agents ([measurement plan, #54](https://github.com/JoranBergfeld/procurement-automation/issues/54)).
- It produces the inputs for the rollout decision. The [business-case validation](../decisions/business-case-validation.md) concluded **"further controlled work"**. The evidence supports neither rollout nor stopping, because the outcomes have not been measured, not because they were negative.

## What this domain really is

This domain is a set of pure calculators, plus adapters that feed them evidence and publish the results. Every calculator:

- takes an explicit `asOf` cutoff and ignores evidence recorded after it;
- requires timestamps that carry a UTC offset ([`isKpiTimestamp`](../../procurement-system/src/officer-workspace/kpis.ts));
- returns `"unknown"`, `null` or an `"n/d"` ratio when evidence is missing, never zero;
- stamps each result with a `scope` (`synthetic-local-only` or `synthetic-controlled-implementation`) and a `calculationVersion`.

The main measures are defined in the [GLOSSARY](../../GLOSSARY.md) and the KPI framework:

| Measure | Definition in code | Source of evidence |
|---|---|---|
| Buyer and supplier effort | Sum of active hours each actor declares, counted once the actor declares effort complete. `measured` and `stubbed-estimate` hours stay separate | `effort_reports`, `effort_completeness` |
| Observed effort | Time the browser page was visible and focused, recorded in 1–60 s slices. A separate signal, not proof of work | `observed_effort` (off unless `OBSERVED_EFFORT_ENABLED=true`) |
| **Full-flow lead time** | Elapsed hours from case creation to the last required signature | `cases.created_at`, `award_signatures.signed_at` |
| **Publication-to-signature time** | First **platform publication** to signature, only where publication applies | `notice_events` |
| Competition and SME participation | Bidders per competitive unit and the share with exactly one bid. SME share keeps `unknown` separate | Submissions plus the product's SME status |
| Disputes, agent overrides, **guardrails**, **audit records** | Counts with applicability and coverage. The compliance assessment is always `unknown` | Review registers, agent runs, guardrail checks |
| **Programme cost** and **inference cost estimate** | Declared cost entries by category, plus agent runs priced by token count | Operator cost model, `agent_runs` usage |

There are two populations, and they are never mixed:

1. **Contract fixtures** (`KPI-001/002`, `OUTCOME-001/002`, `VALUE-001/002`) are closed, fictional records in [`kpis.ts`](../../procurement-system/src/officer-workspace/kpis.ts), [`outcomes.ts`](../../procurement-system/src/officer-workspace/outcomes.ts) and [`business-case.ts`](../../procurement-system/src/officer-workspace/business-case.ts). The oracle contracts check them (see [scenario oracle and campaigns](scenario-oracle-and-campaigns.md)).
2. **Campaign exports** are a manifest plus one SQLite workspace image per synthetic tender run, read by [`campaign.ts`](../../procurement-system/src/reporting/campaign.ts). Scripted and model-driven runs of the same tender are separate datasets and are never added together.

The code carries the effort-reduction cases (20 %, 35 % and 50 %) and adoption paths (3, 5 and 7 years) as **unweighted illustrative assumptions**, with `forecastOrExpectedReturn: false`. They are not forecasts.

## Flow

```mermaid
flowchart LR
  subgraph Workspace["Officer and supplier workspace"]
    E["Effort reports and completeness"]
    O["Observed effort (opt-in)"]
    T["Case, notice and signature events"]
    R["Bids, reviews, agent runs, guardrail checks"]
  end
  Camp["Campaign job: manifest + workspace images"]
  Workspace --> Camp
  Camp --> Load["loadCampaign: verify image SHA-256"]
  Load --> K["campaignKpis"]
  Load --> Out["campaignOutcomes"]
  Load --> BC["campaignBusinessCase"]
  Load --> PC["campaignProgrammeCosts"]
  Load --> SQL["Independent SQL recompute"]
  K --> Cmp{"Recompute agrees?"}
  SQL --> Cmp
  Cmp -- "no" --> Fail["Exit non-zero"]
  Cmp -- "yes" --> Files["kpis, outcomes, business-case, programme-costs JSON + summary"]
  Cost["Azure Cost Management actuals"] --> PC
  Model["Operator cost model"] --> PC
  Files --> Fab["Fabric lakehouse, model and report"]
```

Each Fabric publish rebuilds everything from source rather than updating it in place:

```mermaid
sequenceDiagram
  participant S as fabric-kpis.mjs apply
  participant C as Fabric capacity (F2)
  participant L as Lakehouse
  participant M as Semantic model and report
  S->>C: resume (if Azure capacity configured)
  S->>S: build tables from fixtures and campaign
  S->>L: upload Parquet, load tables
  S->>L: read back over SQL endpoint
  S->>S: reconcile contracts, digests, recompute
  S->>L: publish kpi_reconciliation
  S->>M: create or update model, refresh, check visuals
  S->>C: suspend
```

## Technical architecture

```mermaid
flowchart TB
  subgraph Calculators["Pure calculators (officer-workspace)"]
    kpis["kpis.ts"]
    outc["outcomes.ts"]
    bcase["business-case.ts"]
  end
  subgraph Reporting["Reporting adapters (src/reporting)"]
    camp["campaign.ts"]
    recomp["campaign-recompute.ts"]
    costs["programme-costs.ts"]
    views["views.ts"]
    fk["fabric-kpis.ts"]
    fc["fabric-campaign.ts"]
    fd["fabric-dashboard.ts"]
    ext["external-baseline.ts"]
    ted["ted-baseline.ts"]
    bcamp["baseline-campaign.ts"]
    fb["fabric-baseline.ts"]
  end
  effort["effort.ts (capture)"] --> camp
  kpis --> camp
  kpis --> fk
  kpis --> views
  outc --> views
  bcase --> views
  camp --> costs
  camp --> recomp
  camp --> fc --> fk
  camp --> bcamp --> ext
  ted --> ext --> fb
  fk --> fd
```

**Capture.** [`effort.ts`](../../procurement-system/src/officer-workspace/effort.ts) owns three tables:

- `effort_reports`: hours ≥ 0, kind `measured` or `stubbed-estimate`, and an optional `supersedes` link to the report it corrects;
- `effort_completeness`: whether an actor has declared their effort complete;
- `observed_effort`: 1–60 active seconds per row, kept for 12 months by `applyObservedEffortRetention`.

The routes are `POST /measurement/effort` and `POST /measurement/observed-effort`. Hours are never derived from timestamps or agent-run durations. Observed effort is a conditional implementation. Its lawful basis and privacy notice are assumed, because no legal review has taken place ([assumption](../assumptions/observed-effort-monitoring.md); the [decision amendment is pending ratification](../decisions/campaign-measurement-and-reporting.md)). Each case's workflow and buyer context come from `case_measurement_context` ([decision, pending ratification](../decisions/product-measurement-context.md)). The workspace UI itself is covered in [workspace and portals](workspace-and-portals.md).

**Calculators.** `calculateKpis`, `calculateOutcomes` and `calculateBusinessCase` are deterministic: the same evidence and cutoff always give the same result. [`views.ts`](../../procurement-system/src/reporting/views.ts) projects scoped product records into generic `kpi-view` and `audit-export` surfaces without selecting behavior by contract identifier. Missing source evidence stays unknown; the fixture boundary decision records the remaining campaign compatibility gaps.

**Campaign reporting.** [`campaign.ts`](../../procurement-system/src/reporting/campaign.ts) rejects any manifest without `synthetic: true` and excludes a run whose image digest does not match. It takes each run's agent arm (`off` or `assisted`) from the recorded assignment, not from the manifest flag. [`campaign-report.mjs`](../../procurement-system/scripts/campaign-report.mjs) writes `kpis.json`, `outcomes.json`, `outcomes-audit.json`, `business-case.json`, `programme-costs.json` and a Markdown summary. It exits non-zero if the SQL recompute disagrees. Campaign orchestration is covered in [scenario oracle and campaigns](scenario-oracle-and-campaigns.md).

**Costs.** [`azure-cost-actuals.mjs`](../../procurement-system/scripts/azure-cost-actuals.mjs) (`npm run costs:azure`) has read-only access to Azure Cost Management. It reads `ActualCost` for resource groups whose names contain `procurement`. [`programme-costs.ts`](../../procurement-system/src/reporting/programme-costs.ts) combines an operator cost model with inference telemetry. See the [programme-costs decision](../decisions/programme-costs.md) (pending ratification), the [assumptions](../assumptions/programme-costs.md) and the [operations guide](../operations/programme-costs.md).

**Fabric analytics.** [`fabric-capacity.bicep`](../../procurement-system/infrastructure/fabric-capacity.bicep) declares one F2 capacity in `swedencentral`, tagged `data: synthetic-only` and `authoritative: false`. [`fabric-kpis.mjs`](../../procurement-system/scripts/fabric-kpis.mjs) (`npm run fabric:apply` / `fabric:destroy`) rebuilds everything from code: the workspace (`procurement-kpis-synthetic` by default), the lakehouse (`procurement_kpis`), the semantic model and the report. It signs in through the Azure CLI's Entra session. [`fabric-report-visuals.mjs`](../../procurement-system/scripts/fabric-report-visuals.mjs) renders the report in headless Edge and checks what each visual shows. Fabric is rebuildable analytics, never the system of record ([decision](../decisions/fabric-kpi-reporting.md); the [assumption](../assumptions/fabric-kpi-reporting.md) is not confirmed by the contract owner). Provisioning and environments are covered in [deployment and operations](deployment-and-operations.md).

**External baseline.** [`ted-baseline.ts`](../../procurement-system/src/reporting/ted-baseline.ts) and [`ingest-ted-baseline.mjs`](../../procurement-system/scripts/ingest-ted-baseline.mjs) pull Estonian notices from the TED search API into a snapshot. The script refuses to write that snapshot inside the repository. [`external-baseline.ts`](../../procurement-system/src/reporting/external-baseline.ts) matches the notices against system cases. This is a partial implementation pending ratification: see the [decision](../decisions/public-data-no-agent-baseline.md), the [assumption](../assumptions/public-data-no-agent-baseline.md) and the [source assessment](../research/issue-149-comparator-sources.md). `fabric-kpis.mjs` refuses to run if a baseline is supplied, because the synthetic-only data gate (#154) blocks it. Replaying a real published procurement end to end is a separate, [partial decision](../decisions/published-procurement-replay.md); nothing has been replayed yet.

**Background research.** The illustrative inputs draw on the [procurement baseline](../research/procurement-baseline.md), [procedure cost](../research/procedure-cost.md), [competition evidence](../research/competition-evidence.md), [volume bands](../research/volume-bands.md) and [programme analogues](../research/programme-analogues.md) research, plus the [evidence pack](../business-case-evidence.md) and [case study 16](../case-study16.md). Their figures come from other programmes and sources; none of them measures this system.

## Deep dives

### 1. KPI calculation: effort corrections, coverage and elapsed time

[`calculateKpis(evidence, asOf)`](../../procurement-system/src/officer-workspace/kpis.ts) takes `Unit` records, where a unit is either a procedure or a call-off. It is the only place where KPI arithmetic happens: campaign reports, Fabric and contract views all call it.

- **Effort reports are only ever added, and corrections replace earlier reports.** `activeEffort` keeps reports recorded by the cutoff and validates each one: the ID must be unique, the hours non-negative, and the subject known (the `buyer`, or a supplier response that has started). A report can `supersede` an earlier report about the same subject. Each report can be superseded only once, a correction must be recorded after the report it corrects, and cycles are rejected. Only reports that have not been superseded count.
- **Effort counts only when complete.** For each subject, `effortFor` returns `observed` with hours only if the actor declared their effort complete by the cutoff. Otherwise it returns `partial` (some reports exist) or `missing`. `measuredHours` and `estimatedHours` stay separate, so a `stubbed-estimate` cannot pass as a measurement.
- **Elapsed time has explicit failure states.** Instead of a number, `elapsed` can return `not-applicable` (publication does not apply), `unknown-applicability`, `missing-start`, `missing-signature` or `invalid-order`. Signatures count only once `signatureCompleteAt` is reached, and the latest observed signature is used.
- **Roll-ups keep their denominators.** Units are grouped by workflow, and call-offs get their own `"<workflow> / call-off"` group. Each roll-up reports `eligible`, `observed`, `missing`, `partial`, `coverage`, totals, mean and median, plus a count for every exclusion reason.

The campaign adapter adds limitations it cannot remove, and lists them in `kpiLimitations`:

- Initiation is the moment the case was created; when the need actually emerged is not observed.
- The last signature is the officer's simulated award signature.
- A run's award stage uses seeded fixture offers.

See the [KPI evidence assumption](../assumptions/kpi-measurement-evidence.md) (unverified) and the [campaign measurement assumption](../assumptions/campaign-measurement.md).

### 2. Reconciliation: two independent computations and a Fabric round trip

The design assumes that any single computation can be wrong, so every published number is checked against a second path.

- **SQL recompute.** [`campaign-recompute.ts`](../../procurement-system/src/reporting/campaign-recompute.ts) recomputes the campaign KPIs with SQL run directly against the workspace images. It deliberately shares no code with `kpis.ts` or `campaign.ts`. `compareWithRecompute` compares the two results, and the report fails if they differ.
- **A source log protected by digests.** [`fabric-kpis.ts`](../../procurement-system/src/reporting/fabric-kpis.ts) flattens the evidence into `source_observations` rows. Each row has a SHA-256 `row_digest` over its canonical form. `kpi_manifest` records the row count and a `source_digest` computed over all the row digests.
- **Round trip.** The tables are loaded as Parquet with explicit types, so Fabric cannot reinterpret instants as timestamps. `readFabricTables` then reads them back over the SQL endpoint, and `reconcileFabricKpis` checks three things:
  - the contract's required and forbidden views;
  - `fabric-source-digest`: every row is intact and the count and digest match;
  - `fabric-recompute`: rebuilding `unit_metrics` and `workflow_rollups` from the observations read back gives identical rows.

  The results are published to `kpi_reconciliation` and shown on the report. The report also warns that the data is synthetic, that datasets must not be added together, and that a blank cell is never zero.
- **Rendered visuals.** `visualChecks` in [`fabric-dashboard.ts`](../../procurement-system/src/reporting/fabric-dashboard.ts) builds a DAX query for each visual. `fabric-kpis.mjs` runs it against the deployed model and compares the result with the local source. `fabric-report-visuals.mjs` then checks the rendered page.

Every publish rebuilds from the source log and then suspends the capacity, so it is billed only while a run is in progress. The decision records a live check of synthetic data on the Fabric trial capacity on 2026-12-06.

### 3. Business case and costs: what the code refuses to claim

[`campaignBusinessCase`](../../procurement-system/src/reporting/campaign.ts) and the fixture calculator [`calculateBusinessCase`](../../procurement-system/src/officer-workspace/business-case.ts) encode the [business case model](../business-case-model.md) as constraints, not as optimism:

- **Comparison only with a matched comparator.** The fixture calculator compares agent and no-agent hours only when workflow, buyer context, value band and period all match, the comparator is `post-reform`, and its `agentUse` is `none`. The campaign version compares `assisted` and `off` runs within the same synthetic campaign, and labels the result "not a post-reform Estonian comparator". Either way, the result is classified as `descriptive capacity, not cash`, and attribution is `not established`.
- **Finance stays unknown.** `freedHoursAutomaticallyCash` and `supplierEffortInGovernmentReturn` are `false`; ROI, payback and NPV are `unknown`. The 4 % discount rate and five-year horizon are a provisional assumption, pending confirmation by the funder. Prices are recorded, but `forecastPurchasePriceSavingsAsBenefit` is `false`.
- **Decision inputs are explicit.** `decisionInputs` lists four conditions a synthetic campaign cannot meet: representative evidence, a comparable no-agent comparator, an evidenced cash mechanism and complete programme costs. The `conclusion` is derived from the conditions not met, and `nationalExtrapolation.performed` is `false`. Guardrail breaches and failed audit checks are reported as stop signals to investigate, not as a decision to roll out or stop.

[`calculateProgrammeCosts`](../../procurement-system/src/reporting/programme-costs.ts) applies the same discipline to costs.

- **Categories.** There are six: build labour, run labour, Azure, licences, onboarding and training, and change management. A category is `declared-complete` only when all of these hold:
  - the operator has declared it complete, and records exist;
  - every Azure row carries both the `procurement-environment` and `cost-center` tags;
  - nothing arrives after the cutoff, and the period is closed.
- **Inference.** Each agent run is priced from the token counts the provider reports and a dated rate for each model binding. If usage, the cached-token count, the rate or retry usage is missing, that run stays unpriced.
- **Per-procedure cost.** The period's cost is divided equally among the cases created in that period. This figure is calculated only when the cohort, every category and the inference accounting are complete; otherwise the result reports `knownComponents` and `incomplete`.

The inference figure is an **inference cost estimate**, not an invoice. See the [business-case and counterfactual assumptions](../assumptions/business-case-and-counterfactual.md) (conditional).
