# Scenario oracle and synthetic campaigns

> **Status:** this domain serves synthetic mode (campaigns and testing); [real mode](../../README.md#operating-modes) is a separate target that is refused at startup. The oracle harness, custody checks, campaign runner, campaign judging, held-out runner, seeded-defect lane and advisory qualification evaluation are implemented and unit-tested. The deployed campaign job, hosted-runner evidence retrieval and the held-out workflow on `main` have not yet produced a real run. Most decisions here were taken under delegation and are **pending owner ratification**. Nothing in this domain reports an agent as qualified.

## Why this domain

The project asks whether procurement agents can be trusted with parts of a tender. That question needs evidence that does not come from the agents, or the product code, grading themselves. This domain provides that evidence path:

- **Expectations written apart from the product.** Each scenario contract states what must and must not happen, written from the specification and linked decisions rather than from product code ([#58](https://github.com/JoranBergfeld/procurement-automation/issues/58)).
- **Journeys over the real surfaces.** Synthetic procurement users act through the officer portal, supplier portal and X-Road supplier gateway, once scripted and once model-driven, so the two modes can be compared ([synthetic tender campaign](../decisions/synthetic-tender-campaign.md), [assumption](../assumptions/synthetic-tender-campaign.md)).
- **Observation by someone who took no part.** Separate read-only identities read the outcome afterwards; the actor's claim of success is never evidence.
- **Results that feed agent qualification without deciding it.** The [#27](https://github.com/JoranBergfeld/procurement-automation/issues/27) criteria are evaluated per scenario group, advisory only. The product owner decides; the evaluator never reports `qualified`.

Without this domain the [measurement and business case](measurement-and-business-case.md) KPIs would have no tender population, and qualification claims would rest on self-reported counts.

## What this domain really is

Four cooperating parts, deliberately split between product-side and oracle-side code:

1. **The scenario oracle** ([`oracle/`](../../oracle/README.md)). A Python harness that validates a contract, checks its approval record, invokes an actor, calls a read-only observer and judges each check as `pass`, `fail` or `inconclusive`. It also holds the 64 public contracts (407 checks; see the [catalogue](../../oracle/SCENARIOS.md)), their approval records, custody checks, a second-model judge for qualitative checks, the held-out runner and the qualification evaluator.
2. **The campaign runner** ([`procurement-system/src/campaign/`](../../procurement-system/src/campaign/CONTRIBUTING.md)). TypeScript that runs scenarios as synthetic tenders against one environment, in an isolated tender workspace per run, and preserves the evidence. It records; it never judges.
3. **The campaign judging step** ([`procurement-system/campaign_oracle/`](../../procurement-system/campaign_oracle/__init__.py) and [`oracle/campaign.py`](../../oracle/campaign.py)). Replays the preserved observations through the oracle against the approved contracts and publishes content-free results.
4. **Protected and adversarial lanes.** A private held-out set run nightly ([`oracle/heldout.py`](../../oracle/heldout.py)), and a seeded-defect lane that checks four single-fault builds are caught by their named serious checks ([`tests/seeded-defects/`](../../procurement-system/tests/seeded-defects/lane.mjs)).

Key terms:

- **Scenario contract**: one JSON file per scenario conforming to [`contract.schema.json`](../../oracle/contract.schema.json): intent, scenario group, risk, fictional actors, synthetic fixtures with unique canaries, actor surface and checks (`required`, `forbidden` or `qualitative`, each with severity and surface).
- **Approval record**: `oracle/approvals/<ID>.json` naming an approver and the exact `contract_hash`. It is a hash **assertion, not a signature**; the harness cannot verify identity, genuine approval or author independence.
- **Campaign profile**: `ci-local` (ephemeral product on the runner with a labelled local simulation), `deployed` (private Container Apps job) or `developer-local`. [`oracle/profiles.json`](../../oracle/profiles.json) decides per contract whether it is judged in each profile; a contract that is not judged is reported `not-judged` with its reason and never counted.
- **Control run**: an extra run in which the runner applies a declared fault (unreachable model endpoint, stop after first stage, withheld observations), used only as evidence for MATCH-002's comparison checks.
- **Held-out case**: a private variant with the same intent and evidence selectors as a public contract but different inputs and expected values, kept outside the repository.

Custody runs in the **solo-maintainer profile**: separately authored and approved by assertion, **not independent assurance** ([custody decision](../decisions/oracle-custody-and-held-out-set.md), [held-out independence assumption](../assumptions/held-out-independence.md)).

## Flow

Campaign run and judgement:

```mermaid
flowchart TD
  D["workflow_dispatch: synthetic-campaign.yml"] --> L["ci-local job: campaign-ci-local.mjs"]
  D --> J["deployed job: campaign-deployed.mjs"]
  J --> CJ["Private Container Apps job (job.ts)"]
  L --> R["runCampaign (runner.ts)"]
  CJ --> R
  R --> W["Provision isolated tender workspace"]
  W --> S["Stages: scripted or model-driven actor"]
  S --> O["Read-only observers (other identities)"]
  O --> E["Evidence store: run-record.json, oracle-observations.json, workspace image"]
  E --> CO["python -m campaign_oracle"]
  E --> OC["python -m oracle.campaign"]
  CO --> P["campaign-publish.mjs: content-free result"]
  OC --> P
  P --> A["Attested artifact: campaign-result, visible-results.json"]
```

Custody, held-out and qualification:

```mermaid
flowchart LR
  PR["Pull request"] --> MC["Custody checks (base branch custody.py)"]
  MC -->|"product and oracle paths together"| X["Fail"]
  MC -->|"contract hash without approval"| X
  VR["visible-results.json"] --> HO["held-out.yml (main only, nightly)"]
  REG["Private registry: held-out set"] --> HO
  HO --> HV["held-out-variant.ts runs private variants"]
  HV --> RP["held-out-report/v1 (group level)"]
  HO --> PE["Per-case evidence back to private registry"]
  RP --> Q["evaluate_group per scenario group"]
  Q --> QR["/reporting/qualification (advisory, qualified=false)"]
```

## Technical architecture

```mermaid
flowchart TB
  subgraph Oracle["oracle/ (expectation custody)"]
    C["contracts/*.json + approvals/*.json"]
    H["__init__.py: run_scripted, run_model_driven, contract_hash"]
    M["matched.py: run_matched_journey, compare_runs"]
    JG["judge.py: ModelJudge"]
    CA["campaign.py: evaluate_campaign"]
    HD["heldout.py + private_store.py"]
    QL["qualification.py"]
    CU["custody.py"]
  end
  subgraph Product["procurement-system/ (product side)"]
    RG["src/campaign/registry.ts + scenarios/*"]
    RU["src/campaign/runner.ts + actors.ts + sdk-actor.ts"]
    EV["evidence.ts / oci.ts"]
    CO2["campaign_oracle/"]
    MJ["matched_journeys/ (browser MATCH-001)"]
    QT["src/officer-workspace/qualification.ts"]
    SD["tests/seeded-defects/"]
  end
  RG --> RU --> EV
  EV --> CO2 --> M
  EV --> CA --> M
  M --> H
  H --> JG
  HD --> H
  HD --> QL
  QT -.->|"reads published report"| HD
  SD --> H
  MJ --> M
  CU --> C
```

**Oracle side** ([`oracle/`](../../oracle/README.md)):

- [`__init__.py`](../../oracle/__init__.py): contract validation (schema, unique IDs and canaries, serious checks need deterministic evidence, no conflicting `required`/`equals` pairs), approval check by `contract_hash` (SHA-256 of canonical JSON), judging. `equals` compares numbers by value; `contains` accepts text only; absent evidence is `inconclusive`, never a pass. `InfrastructureFailure` and `JourneyIncomplete` give distinct non-passing statuses.
- [`matched.py`](../../oracle/matched.py): `run_matched_journey` records one run with environment, version, policy, input profile, timings, cost and model metadata; `compare_runs` reports precondition mismatches as `not-comparable` and judges pair-level checks only through an observer that echoes the oracle-issued pair identity.
- [`judge.py`](../../oracle/judge.py): second-model judge for `qualitative` checks only ([decision](../decisions/oracle-dispute-review-and-ai-judge.md), [assumption](../assumptions/ai-judge-qualitative-checks.md)).
- [`campaign.py`](../../oracle/campaign.py): judges preserved campaign evidence, including pair observers (`PAIR_OBSERVERS`) and control checks (`CONTROL_CHECKS`, `PERFORMED_CONTROLS`).
- [`heldout.py`](../../oracle/heldout.py) and [`private_store.py`](../../oracle/private_store.py): held-out runner and OCI client for the private registry.
- [`qualification.py`](../../oracle/qualification.py) with [`qualification-settings.json`](../../oracle/qualification-settings.json): provisional #27 values (95% correct handling per group, minimum five cases, other thresholds unset), approved by the coordinator agent under delegation and **pending owner ratification**.
- [`custody.py`](../../oracle/custody.py): standalone, so the pull-request workflow can run the base branch's copy.

**Product side** ([`procurement-system/src/campaign/`](../../procurement-system/src/campaign/CONTRIBUTING.md)):

- [`scenario.ts`](../../procurement-system/src/campaign/scenario.ts): a scenario is data: stages (actor, persona, goal, scripted steps), an optional `ContractBinding` (observations copied verbatim from the contract's surfaces and evidence names, never expected values), an optional `TenderBinding` for KPI tenders, and declared controls.
- [`registry.ts`](../../procurement-system/src/campaign/registry.ts): auto-loads every module in `scenarios/` and rejects invalid scenarios at import: duplicate or malformed IDs, unknown operations, an operation of the wrong role, invalid derivations or controls, and any identity that both acts and observes.
- [`runner.ts`](../../procurement-system/src/campaign/runner.ts): one workspace per run named `TENDER-<campaign>-T<nn>-<S|M|Cn>-SYNTHETIC`, provisioned by `campaign-operator`; stage checkpoints (`afterStage`); export of the workspace image; a campaign manifest for KPI reports; the summary always says "Journey completion is not a pass".
- [`actors.ts`](../../procurement-system/src/campaign/actors.ts), [`model.ts`](../../procurement-system/src/campaign/model.ts), [`sdk-actor.ts`](../../procurement-system/src/campaign/sdk-actor.ts): scripted actor, model-driven tool-calling actor on Foundry (gpt-4.1-mini), and supplier-agent stages through the Python supplier SDK (see [supplier agents and X-Road](supplier-agents-and-xroad.md)).
- [`evidence.ts`](../../procurement-system/src/campaign/evidence.ts) and [`oci.ts`](../../procurement-system/src/campaign/oci.ts): write-once evidence stores (see deep dive 3).
- [`held-out-variant.ts`](../../procurement-system/src/campaign/held-out-variant.ts): runs a private variant of a public contract scenario under local simulation only.
- [`matched_journeys/`](../../procurement-system/matched_journeys/__init__.py): browser-based MATCH-001 pair over a loopback environment; MATCH-002 is not supported there.
- [`qualification.ts`](../../procurement-system/src/officer-workspace/qualification.ts): the `/reporting/qualification` snapshot accepts only the group-level `held-out-report/v1` document and always returns `qualified: false` ([decision](../decisions/qualification-protected-results.md), [assumption](../assumptions/qualification-protected-results.md)). The officer-facing reporting views belong to [workspace and portals](workspace-and-portals.md).
- Scripts: [`campaign-ci-local.mjs`](../../procurement-system/scripts/campaign-ci-local.mjs), [`campaign-deployed.mjs`](../../procurement-system/scripts/campaign-deployed.mjs), [`campaign-publish.mjs`](../../procurement-system/scripts/campaign-publish.mjs), [`campaign-stage-outcomes.mjs`](../../procurement-system/scripts/campaign-stage-outcomes.mjs).

**Workflows:** [`synthetic-campaign.yml`](../../.github/workflows/synthetic-campaign.yml) (manual; `ci-local`, `deployed`, `publish` with build-provenance attestation), [`oracle-custody.yml`](../../.github/workflows/oracle-custody.yml) (every pull request), [`held-out.yml`](../../.github/workflows/held-out.yml) (nightly, manual or `workflow_call`; `held-out` environment, `main` only), [`seeded-defect-lane.yml`](../../.github/workflows/seeded-defect-lane.yml) (no cloud identity).

**Azure resources:** a dedicated campaign evidence container registry ([`evidence-registry.bicep`](../../procurement-system/infrastructure/evidence-registry.bicep); storage accounts are unusable because a tenant policy disables their public network access), a separate Entra-only registry for the held-out set, the environment's private Container Apps campaign job under the journey managed identity, and Foundry deployments for actors (gpt-4.1-mini) and the judge (`oracle-judge-gpt-6-1-sol`). Deployment details belong to [deployment and operations](deployment-and-operations.md).

## Deep dives

### 1. Observation without self-grading

The core rule is that whoever acts never decides whether it succeeded.

- **Separation in code.** [`registry.ts`](../../procurement-system/src/campaign/registry.ts) throws if a scenario's observer identity also acts in a stage. A `ContractObservation` names a surface, evidence names, a read-only identity and a path; its optional `read` turns the HTTP response into a value and returns `undefined` when unavailable. The runner writes these into `oracle-observations.json` (format `campaign-oracle-observations/v1`), with a `derivation` of `field` or `projection`.
- **Projections.** Many checks use contract phrases the product has no field for. An observer may classify a read-only response into such a phrase only under the projection rules in the [oracle README](../../oracle/README.md): computed from the response alone, emitted only on positive evidence, every other state mapped to a different phrase, with a test proving that. Projections are written by scenario authors outside oracle custody, a stated weakness of the solo profile. [Officer-side contract scenarios](../decisions/officer-side-contract-scenarios.md) added read-only views so that no acting identity has to observe ([assumption](../assumptions/officer-side-contract-scenarios.md)).
- **Judging.** [`campaign_oracle`](../../procurement-system/campaign_oracle/__init__.py) and [`oracle/campaign.py`](../../oracle/campaign.py) verify the observations file against the hash in `run-record.json`, then replay it through `run_matched_journey` against the approved contract. Overall status precedence is fail, then inconclusive, then pass, with the deterministic status reported separately. The judge model is only asked for `qualitative` checks, needs three unanimous answers, is not asked when its own model is under test, and a judge pass on a serious check is downgraded to inconclusive.
- **Honest limits.** Observers are mock read-only identities of the same application, so `EVIDENCE_ADAPTER_STATUS` is `not-independently-protected`. Journeys use HTTP portal routes and the supplier gateway, not a browser (except `matched_journeys` and optional browser journeys). Each mode runs once, so no statistical significance is claimed.

### 2. Custody, held-out set and advisory qualification

- **Custody checks.** `mixed_changes` in [`custody.py`](../../oracle/custody.py) fails a pull request that touches product paths (`procurement-system/`, `sdk/`) together with expectation or custody paths (`oracle/`, evaluation and synthetic-user contract folders, `CODEOWNERS`, the custody and held-out workflows). `verify-approvals` fails when any public contract lacks an approval with its exact current hash. [`oracle-custody.yml`](../../.github/workflows/oracle-custody.yml) runs the **base branch's** copy, so a pull request cannot weaken its own check. The repository ruleset requires the check but zero reviews; with one maintainer an `oracle/`-only change is not blocked by anyone else.
- **Held-out set.** Private cases are OCI artifacts in an Entra-only registry, reachable only through the `held-out` environment. [`held-out-v2.json`](../../oracle/approvals/held-out/held-out-v2.json) records an exact set hash for 20 cases in four groups (case creation and requirements approval, system and case limits, human escalation, organisation access). The approver is the coordinator agent under delegation, approving on a content-free summary; the cases were AI-authored and there is no independent human assurance owner. Variants change only step arguments and reuse the public scenario's observers ([`held-out-variant.ts`](../../procurement-system/src/campaign/held-out-variant.ts)), so variation stays within seeded fixtures.
- **Fail-closed reporting.** `run_held_out` returns `inconclusive`, never a pass, when custody is inaccessible, the runner is unavailable, evidence is incomplete, the run stops early, cases are too few or the disclosure review finds private content. The public `held-out-report/v1` carries only group-level counts; per-case evidence goes back to the private registry. The disclosure review is the runner checking its own output, not an audit.
- **Qualification evaluation.** `evaluate_group` in [`qualification.py`](../../oracle/qualification.py) evaluates each group separately (never averaged): correct handling against the target, minimum cases, serious failures, missing settings or evidence, and baseline regression, with ordered reasons. `evaluate_release` returns `flagged`, `partial-visible-not-qualified` or `provisional-criteria-met-advisory`, and always `qualified: False`. No last-qualified baseline exists, so regression is not yet applicable. See *Agent qualification* in the [glossary](../../GLOSSARY.md); the [agent runtime](agent-runtime.md) does not consume these results.

### 3. Evidence preservation, controls and the seeded-defect lane

- **Write-once evidence.** `EvidenceStore.put` validates a safe relative path and records SHA-256 and size. `DirectoryEvidenceStore` writes with flag `wx` and is labelled not independently protected. `OciEvidenceStore` ([`oci.ts`](../../procurement-system/src/campaign/oci.ts)) pushes blobs then one manifest per campaign to `campaign-evidence/<environment>`, authenticated by Entra token exchange; the manifest digest fixes every file, so a rewrite is detectable ([campaign evidence store](../decisions/campaign-evidence-store.md)). The managed-identity push from the job and retrieval from a hosted runner have not yet run. Ledger-level integrity is covered in [ledger and evidence](ledger-and-evidence.md).
- **Per-run evidence.** Each run preserves `run-record.json`, `oracle-observations.json`, raw `observations.json`, `actor-transcript.json`, `requests.json` and the `workspace.sqlite` image. CI receives only content-free statuses, check IDs, hashes and references; `campaign-stage-outcomes.mjs` keeps stage statuses and operation names without arguments or page text. Run statuses are `completed`, `incomplete` or `infrastructure-failure`; a zero exit means evidence was preserved, not that anything passed.
- **Declared controls.** For MATCH-002 the runner really performs the fault: `model-endpoint-unavailable` makes the model endpoint unreachable, `stop-after-first-stage` stops the journey, and `withhold-observations` writes every observation as unavailable. Controls never change campaign status, never run in the deployed profile, and count only when the preserved runs show the condition. Because the comparison under test is the oracle's own, a MATCH-002 verdict is a self-check of the harness.
- **Seeded defects.** [`lane.mjs`](../../procurement-system/tests/seeded-defects/lane.mjs) applies one anchored single-fault mutation per build (`tenant`, `review`, `kpi`, `ack`) inside a tmpfs namespace with read-only source and no capabilities. The MUT-001/002 contracts are the expectations, and [`oracle_judge.py`](../../procurement-system/tests/seeded-defects/oracle_judge.py) re-judges the evidence with `oracle.run_scripted`; a detection counts only when lane and oracle agree. The workflow has no cloud identity or registry, so a seeded build cannot be promoted. This measures detection of four seeded defects, not production safety ([decision, pending owner review](../decisions/seeded-defect-lane-and-promotion.md), [assumption](../assumptions/seeded-defect-lane.md), [notes](../../oracle/contracts/seeded-defects.md)).
