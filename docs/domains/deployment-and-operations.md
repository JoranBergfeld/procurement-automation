# Deployment, operations and recovery

> **Status:** synthetic mode only; [real mode](../../README.md#operating-modes) is under construction and refused at startup. Infrastructure-as-code, attested promotion, private journeys, health probes, alerts, monitoring drills and a planned SQL failover exercise are implemented and have run against the sandbox subscription. Front Door exposure, landing-zone-owned notification, an unplanned-outage recovery point, a production SLA and owner ratification of several decisions are still open. Availability, recovery time and recovery point figures are objectives, not demonstrated guarantees.

## Why this domain

A procurement system that agents and officers rely on has to be shipped, observed and recovered under the same rules as its business logic. If anyone could push an unreviewed image, change a resource in the portal or fail a database over without approval, the audit claims made by the other domains would be empty.

This domain therefore answers four questions:

- **What exactly is running?** One container image, identified by its digest, with verified provenance and SBOM attestations.
- **How does it reach an environment?** Only through the promotion order `test -> qualification -> prod-sim`, each step gated by a protected GitHub environment and a private journey.
- **How do we know it is healthy?** Content-free telemetry, scheduled synthetic probes, a regional health model and alerts with drill twins.
- **What happens when a region is lost?** A warm standby region, a manual SQL failover group and a recorded, approved recovery exercise.

The deployment envelope and its open qualification gates are in [azure-deployment-envelope.md](../decisions/azure-deployment-envelope.md) and the spec issue [#57](https://github.com/JoranBergfeld/procurement-automation/issues/57). Why the platform exists at all is in [successor-platform-purpose.md](../decisions/successor-platform-purpose.md) (pending owner ratification).

## What this domain really is

It is a release pipeline plus an operations toolkit, not a product feature. Nothing in it reads procurement content: pipelines, probes and telemetry work on synthetic data and a closed operational vocabulary.

- **Environments.** Three synthetic environments: `test` (single region, scale to zero), `qualification` and `prod-sim` (primary plus warm standby, one always-on replica). `prod-sim` is an isolated stand-in, not production. Every resource is tagged `data-classification: synthetic-only`, `real-ria-connection: false` and `not-production: true` ([main.bicep](../../procurement-system/infrastructure/main.bicep)).
- **Regions.** Sweden Central is primary. The envelope planned West Europe as standby, but SQL capacity there is `ProvisioningDisabled` for the sandbox subscription, so France Central is used until revisited ([azure-landing-zone-workarounds.md](../decisions/azure-landing-zone-workarounds.md); [azure-region-and-data-boundary.md](../decisions/azure-region-and-data-boundary.md) is a partial planning decision).
- **Release identity.** A release is an image digest plus an agent version. Tags are refused everywhere: in the `azd` preprovision hook, in Bicep and in the promotion code.
- **Shared resources.** The Premium container registry, the campaign evidence registry and Foundry model deployments are shared across environments and promoted through their own reviewed bundle ([shared-resource-deployment.md](../decisions/shared-resource-deployment.md), pending owner ratification).
- **Operations.** Application Insights and Log Analytics per region, alert rules, a workbook, a regional health model, health and monitoring drills, cost tags, gated daily cost alerts (disabled by default), and an Azure SRE Agent that may only investigate and write GitHub issues ([sre-agent-incident-reporting.md](../decisions/sre-agent-incident-reporting.md), interim and partly implemented).
- **Recovery.** A planned, approved failover exercise that produces evidence. Recovery is not automatic.

Business behaviour that runs inside these environments belongs to other domains, for example the officer UI in [workspace-and-portals](workspace-and-portals.md), the ledger in [ledger-and-evidence](ledger-and-evidence.md), sign-in in [identity-access-privacy](identity-access-privacy.md), model calls in [agent-runtime](agent-runtime.md) and campaigns in [scenario-oracle-and-campaigns](scenario-oracle-and-campaigns.md).

## Flow

Release promotion, from a manual start to `prod-sim`:

```mermaid
flowchart TD
    A["Maintainer starts attested-promotion.yml"] --> B["build job: docker build, push to shared ACR"]
    B --> C["Attest build provenance and SPDX SBOM"]
    C --> D["Digest reference registry/repo@sha256"]
    D --> E{"Protected environment approval"}
    E --> F["gh attestation verify: provenance and SBOM, signer workflow pinned"]
    F -->|failed| X["Record failure and stop"]
    F -->|verified| G["azd provision, phase datastore"]
    G --> H["Jobs: storage bootstrap, schema migration"]
    H --> I["azd provision, phase application"]
    I --> J["Jobs: runtime and migration datastore probes"]
    J --> K["Private journey job"]
    K -->|Succeeded| L{"Next environment?"}
    K -->|other status| X
    L -->|"test, qualification, prod-sim"| E
    L -->|none| M["Promoted; ledger kept as artifact"]
```

Regional recovery exercise, as run by `scripts/recovery-exercise.mjs --sql-failover`:

```mermaid
sequenceDiagram
    participant Op as Authorised operator
    participant Ex as Exercise orchestrator
    participant P as Primary region
    participant SQL as SQL failover group
    participant S as Standby region
    Op->>Ex: Business-owner approval recorded
    Ex->>SQL: show, primary must hold Primary role
    Ex->>P: Journey acknowledges a marker offer
    Ex->>P: Deactivate app revisions (outage)
    Op->>Ex: Failover initiated
    Ex->>SQL: set-primary on standby, no data-loss flag
    Ex->>S: Journey reads marker, acknowledges a new offer
    Ex->>SQL: set-primary on primary (failback)
    Ex->>P: Reactivate revisions, journey again
    Ex-->>Op: Event log and derived evidence
```

## Technical architecture

```mermaid
flowchart LR
    subgraph GH["GitHub"]
        WF["attested-promotion.yml"]
        PE["promote-environment.yml"]
        CI["image, literal, cost-tag, what-if checks"]
    end
    subgraph Shared["Shared resources"]
        ACR["Premium container registry"]
        EVR["Campaign evidence registry"]
        FDY["Foundry model deployments"]
    end
    subgraph Region["Per region: primary and warm standby"]
        CAE["Container Apps environment in VNet"]
        APP["Container app, internal ingress"]
        JOBS["Jobs: journey, campaign, health probe, drill"]
        KV["Key Vault, private endpoint"]
        LAW["Log Analytics and Application Insights"]
        AL["Alert rules and workbook"]
    end
    SQLFG["Azure SQL, manual failover group"]
    SRE["Azure SRE Agent"]
    WF --> ACR
    WF --> PE
    PE -->|"azd provision"| CAE
    ACR --> APP
    ACR --> JOBS
    APP --> SQLFG
    APP --> KV
    JOBS --> APP
    APP --> LAW
    JOBS --> LAW
    LAW --> AL
    AL --> SRE
    APP --> FDY
    JOBS --> EVR
```

**Infrastructure as code** ([procurement-system/infrastructure](../../procurement-system/infrastructure))

- [main.bicep](../../procurement-system/infrastructure/main.bicep) is the resource-group entry point, driven by [azure.yaml](../../procurement-system/azure.yaml). `azd` has no services: it never builds or pushes, and the image arrives only as the `PROCUREMENT_IMAGE_REFERENCE` parameter. Bicep calls `fail()` on a tagged reference, an image from another registry, a missing `frontDoorId` when the origin is enabled, or missing Entra settings in `entra` auth mode.
- `main.bicep` dispatches on `PROCUREMENT_SQL_IDENTITY_SPLIT` (`disabled` by default). `disabled` deploys [single-stage/main.bicep](../../procurement-system/infrastructure/single-stage/main.bicep), a frozen copy of the pre-split template, in one promotion job. `enabled` deploys [release.bicep](../../procurement-system/infrastructure/release.bicep) under the release identity and [data.bicep](../../procurement-system/infrastructure/data.bicep) into the `-data` group in a separately approved data job, so the release identity has no SQL reach ([ci-sql-identity-separation.md](../decisions/ci-sql-identity-separation.md), pending owner ratification; live cutover in #192).
- `deploymentPhase` splits a release: `datastore` provisions everything except app revisions and the journey and campaign jobs, so the schema can migrate (and wait for geo-replication) before any revision of the release exists; `application` then deploys the revisions.
- [modules/environment.bicep](../../procurement-system/infrastructure/modules/environment.bicep) loops over regions: a VNet per region with a Container Apps subnet and a private-endpoint subnet, a Log Analytics workspace (30-day retention), monitoring, Key Vault private DNS, cross-region VNet peering so either region reaches either SQL endpoint, and the storage jobs.
- [modules/region.bicep](../../procurement-system/infrastructure/modules/region.bicep) holds the Container Apps environment, Key Vault, the app (one replica maximum; `minReplicas` 0 in `test`, 1 elsewhere), the private journey and campaign jobs, a test-only monitoring drill job and the health-probe job on a five-minute cron. In `entra` mode the jobs use an internal harness port that is never external.
- [modules/datastore.bicep](../../procurement-system/infrastructure/modules/datastore.bicep) creates Entra-only SQL servers (no SQL passwords), Basic databases and, with two regions, a failover group with `failoverPolicy: Manual` on the read-write endpoint and the read-only endpoint disabled. Each region has a private endpoint.
- [modules/identities.bicep](../../procurement-system/infrastructure/modules/identities.bicep) creates runtime, journey, migration and deployment managed identities; the deployment identity trusts GitHub OIDC for this repository's environment subject. [modules/registry-access.bicep](../../procurement-system/infrastructure/modules/registry-access.bicep) grants AcrPull before any revision pulls.
- Each promotion merges the deployment tags onto its resource group and, when `releaseIdentityName` is supplied, its release identity through `Microsoft.Resources/tags` resources ([main.bicep](../../procurement-system/infrastructure/main.bicep)). [modules/cost-alerts.bicep](../../procurement-system/infrastructure/modules/cost-alerts.bicep) adds an opt-in daily cost job that publishes a `cost.daily` signal ([cost-check.ts](../../procurement-system/src/monitoring/cost-check.ts), query and summary in [cost.ts](../../procurement-system/src/monitoring/cost.ts)) and three log alerts (`cost-daily-threshold`, `cost-anomaly`, `cost-collection`) routed to the monitoring action group. `costAlertsMode` defaults to `disabled`; enabling it requires a currency and thresholds, and the collector needs an owner-granted Cost Management Reader role. Thresholds are provisional and nothing is live-verified ([cost-tags-and-alerts.md](../decisions/cost-tags-and-alerts.md), pending owner ratification).
- [modules/resource-names.bicep](../../procurement-system/infrastructure/modules/resource-names.bicep) with [resource-adoptions.json](../../procurement-system/infrastructure/resource-adoptions.json) derives names: fresh environments get a four-character suffix, while explicitly adopted resource groups keep their existing names ([resource-naming-migration.md](../decisions/resource-naming-migration.md), pending owner ratification).
- Shared and subscription-level templates: [shared-registry.bicep](../../procurement-system/infrastructure/shared-registry.bicep), [evidence-registry.bicep](../../procurement-system/infrastructure/evidence-registry.bicep), [foundry.bicep](../../procurement-system/infrastructure/foundry.bicep), [foundry-access.bicep](../../procurement-system/infrastructure/foundry-access.bicep), [shared-resources.json](../../procurement-system/infrastructure/shared-resources.json), [cost-anomaly.bicep](../../procurement-system/infrastructure/cost-anomaly.bicep) and [sre-agent.bicep](../../procurement-system/infrastructure/sre-agent.bicep). The SRE Agent's [tool guard](../../procurement-system/infrastructure/sre-agent/guard-tool-use.py) requires human approval for every Azure write, denies destructive, access and secret operations, fails closed on calls outside the monitored resource groups and limits GitHub writes to issues in this repository.

**Container image.** The [Dockerfile](../../procurement-system/Dockerfile) uses a digest-pinned `node:24-bookworm-slim` base. A build stage downloads the pinned eForms SDK, verifies its SHA-256 hashes and compiles its rules; the runtime stage installs production dependencies only and runs as `node` ([container-base-and-registry.md](../decisions/container-base-and-registry.md), pending owner ratification).

**Release code** ([src/deployment](../../procurement-system/src/deployment))

- [promotion.ts](../../procurement-system/src/deployment/promotion.ts) is the promotion state machine; [scripts/promote.mjs](../../procurement-system/scripts/promote.mjs) prints a dry-run plan unless given `--execute`. [scripts/preprovision-check.mjs](../../procurement-system/scripts/preprovision-check.mjs) is the `azd` hook that refuses non-synthetic environment names, unknown resource groups and non-digest images.
- [journey.ts](../../procurement-system/src/deployment/journey.ts) is the private journey job: it creates and reads back a synthetic case on the expected release, lists recovery marker offers and submits a new one through the offer confirmation boundary.
- [collector.ts](../../procurement-system/src/deployment/collector.ts) and [observer.ts](../../procurement-system/src/deployment/observer.ts) read ARM state, job logs and promotion ledgers read-only and derive the DEPLOY-001 contract selectors ([collect-deployment-evidence.mjs](../../procurement-system/scripts/collect-deployment-evidence.mjs)).
- [recovery.ts](../../procurement-system/src/deployment/recovery.ts), [regional-recovery.ts](../../procurement-system/src/deployment/regional-recovery.ts), [recovery-platforms.ts](../../procurement-system/src/deployment/recovery-platforms.ts) and [recovery-observations.ts](../../procurement-system/src/deployment/recovery-observations.ts) implement the recovery exercise; [recovery-exercise.mjs](../../procurement-system/scripts/recovery-exercise.mjs) drives it.
- In the app: [front-door-origin.ts](../../procurement-system/src/officer-workspace/front-door-origin.ts) (origin restriction), [recovery-probe.ts](../../procurement-system/src/officer-workspace/recovery-probe.ts) (the fictional `SYN-RECOVERY-001` tender) and [recovery-simulation.ts](../../procurement-system/src/officer-workspace/recovery-simulation.ts) (the controlled-clock exercise judged by contract DEPLOY-002).

**Monitoring code** ([src/monitoring](../../procurement-system/src/monitoring)): [telemetry.ts](../../procurement-system/src/monitoring/telemetry.ts), [probe.ts](../../procurement-system/src/monitoring/probe.ts), [health-drill.ts](../../procurement-system/src/monitoring/health-drill.ts), [drill-scenarios.ts](../../procurement-system/src/monitoring/drill-scenarios.ts) and [drill-verification.ts](../../procurement-system/src/monitoring/drill-verification.ts), driven by [health-drills.mjs](../../procurement-system/scripts/health-drills.mjs), [monitoring-drill.mjs](../../procurement-system/scripts/monitoring-drill.mjs) and [monitoring-noise-check.mjs](../../procurement-system/scripts/monitoring-noise-check.mjs). Operating notes are in [application-insights.md](../operations/application-insights.md) and [sre-agent-incident-response.md](../sre-agent-incident-response.md).

**Workflows** ([.github/workflows](../../.github/workflows))

| Workflow | Role |
|---|---|
| `attested-promotion.yml` | Manual. Builds and attests the image, then calls `promote-environment.yml` for `test`, `qualification` and `prod-sim` in order. A separate path builds, previews, retires and deploys the shared-resource bundle with distinct preview, deletion and deployment identities. |
| `promote-environment.yml` | Reusable. OIDC login, isolated `azd` environment, `npm run deploy:promote -- --execute`, and uploads the ledger even on failure. |
| `container-image.yml` | PR and push checks: Dockerfile digest pins, workflow contracts, resource names, image build without publishing. |
| `shared-resource-what-if.yml` | PR preview and daily drift check of shared resources. |
| `resource-literals.yml`, `cost-tag-checks.yml` | Fail on hard-coded live resource names ([check-resource-literals.mjs](../../procurement-system/scripts/check-resource-literals.mjs)) and on missing cost tags ([cost-tags-and-alerts.md](../decisions/cost-tags-and-alerts.md), partial, pending owner ratification). |
| `security-triage.yml`, `security-remediation.yml` | Weekly alert triage into issues; maintainer-started lockfile-only fixes as draft PRs. They never merge or dismiss ([security-maintenance.md](../security-maintenance.md); [security-maintenance-workflows.md](../decisions/security-maintenance-workflows.md), not yet run on GitHub). |

The pipeline identity and supply-chain design is in [cicd-pipeline-and-supply-chain.md](../decisions/cicd-pipeline-and-supply-chain.md) ([#37](https://github.com/JoranBergfeld/procurement-automation/issues/37)); the environment model in [#36](https://github.com/JoranBergfeld/procurement-automation/issues/36); regions in [#24](https://github.com/JoranBergfeld/procurement-automation/issues/24) and [#39](https://github.com/JoranBergfeld/procurement-automation/issues/39); the registry in [#45](https://github.com/JoranBergfeld/procurement-automation/issues/45).

**Ingress.** The app's ingress is internal unless `frontDoorOriginMode` is `enabled`, which makes it reachable at the environment boundary, not the public internet; it defaults to `disabled`. Front Door Premium, WAF, DNS and TLS belong to the landing-zone team, and the procurement side owns origin controls ([front-door-origin-handoff.md](../decisions/front-door-origin-handoff.md), a conditional design and not authorisation to expose; [research](../research/front-door-container-apps-private-link.md); [assumptions](../assumptions/front-door-origin.md)). When enabled, the app refuses any request whose `X-Azure-FDID` header names another profile or has several values. Requests without the header fall through to the synthetic access-key guard.

**Landing-zone constraints.** Sandbox policies force `publicNetworkAccess = Disabled` on storage, Key Vault and SQL, require Entra-only SQL and deny cross-subscription peering. The workarounds are recorded in [azure-landing-zone-workarounds.md](../decisions/azure-landing-zone-workarounds.md).

## Deep dives

### 1. Digest-only, attested, phased promotion

`promote()` in [promotion.ts](../../procurement-system/src/deployment/promotion.ts) first calls `assertPromotionOrder`, which rejects an empty or out-of-order environment list, and `parseImageReference`, which accepts only `registry/repository@sha256:<64 hex>`.

For each environment it then:

1. Runs `gh attestation verify oci://<digest>` twice, once for build provenance and once with the SPDX predicate, with `--deny-self-hosted-runners` and `--signer-workflow` pinned to `attested-promotion.yml`. Only that workflow's build job may sign a promotable image. Either failure records `verification-failed` and stops.
2. Sets `AZURE_SUBSCRIPTION_ID`, `PROCUREMENT_IMAGE_REFERENCE` and `PROCUREMENT_AGENT_VERSION` in the `azd` environment.
3. Provisions the `datastore` phase and reads `RELEASE_IMAGE` back from the deployment outputs. A mismatch with the requested digest stops the run (`release-image-mismatch`).
4. Starts the storage-bootstrap and schema-migration Container Apps jobs, then the bootstrap job again (`storage-grants`) so grants that name tables the migration just created apply before the application revision. It polls each execution every 10 seconds until it leaves `Running`, `Processing` or `Unknown`.
5. Provisions the `application` phase and checks `RELEASE_IMAGE` again.
6. Runs the runtime and migration datastore probes and then the private journey. Any status other than `Succeeded` stops the run; later environments are never touched.

Every step appends a `PromotionRecord` (`recorded_by: "promotion-pipeline"`, environment, step, outcome, image, time) to a JSONL ledger, which the workflow uploads even on failure. The observer later trusts only ledger records for the exact deployed digest and orders environments by when the active release reached them, so DEPLOY-001 evidence cannot be satisfied by an older image's verification. The phase split exists because Azure SQL DDL can only commit on the writable primary and, where a geo-secondary exists, every migration must confirm replication before the release that depends on it is deployed.

### 2. Regional health model, probes and drills

Telemetry is hand-built from a closed vocabulary in [telemetry.ts](../../procurement-system/src/monitoring/telemetry.ts): no automatic HTTP, database, console or generative-AI instrumentation; request labels reduced to a known top-level category; root trace contexts only; fixed outcomes instead of exception messages. Signals are `workload.heartbeat`, `agent.started`, `agent.timeout`, `monitoring.drill`, `component.probe` and `flow.probe`, plus the `agent.run` and `model.dependency` operations ([application-insights-and-alerts.md](../decisions/application-insights-and-alerts.md)).

The health-probe job ([probe.ts](../../procurement-system/src/monitoring/probe.ts)) runs every five minutes per region. It checks eight components (`container-app`, `sql`, `sql-failover-group`, `key-vault`, `evidence-registry`, `x-road`, `fabric-refresh`, `foundry`) and, where the app is always on, reads each core flow once as a fixture identity. Probes only read. A scale-to-zero app is not woken by the schedule; while awake it reads its own flows over loopback.

[health-model.kql](../../procurement-system/infrastructure/modules/health-model.kql) turns these signals into states per region, ignoring drill-marked telemetry and `/healthz`:

- A probed component is **unhealthy** at two failed probes in ten minutes and **degraded** at one. `not-configured` with no samples means **not-deployed**.
- `container-app` and `foundry` are decided by real traffic once there are at least 20 samples (all failed is unhealthy, over 10% failed is degraded); below that, the probe decides. A missing heartbeat on an always-on app makes it unknown.
- A flow (`create-approve`, `publish`, `submit-offer`, `clarify`, `negotiate`, `evaluate`, `award`) takes the worst of its dependencies and its own read probe. Without a probe sample it is **unknown**; unknown is never inferred healthy.
- The region takes the worst component or flow.

[monitoring.bicep](../../procurement-system/infrastructure/modules/monitoring.bicep) deploys scheduled-query alerts evaluated every five minutes with auto-mitigation, regional `health-unhealthy` (severity 2) and `health-degraded` (severity 3) rules, and test-only **drill twins** that run the same rule body over drill-marked telemetry, so a drill proves the logic without paging through the live rule. [health-drill.ts](../../procurement-system/src/monitoring/health-drill.ts) starts the probe job with `HEALTH_PROBE_FAULT`, then waits for the signal in Log Analytics, for the unhealthy alert to fire and for it to resolve, one drill at a time. `monitoring-noise-check.mjs` confirms healthy operation stays quiet. Notifications go to an interim action group until a landing-zone group is supplied. The model is a partial synthetic implementation ([regional-health-model.md](../decisions/regional-health-model.md); conditional assumptions in [regional-health-model.md](../assumptions/regional-health-model.md) and [regional-monitoring.md](../assumptions/regional-monitoring.md)).

### 3. The regional recovery exercise and what its evidence does not claim

`runRegionalRecoveryExercise` in [regional-recovery.ts](../../procurement-system/src/deployment/regional-recovery.ts) refuses to start without a recorded business-owner approval that precedes the action and an operator on the authorised list. It then:

1. Checks the designated primary SQL server holds the `Primary` role.
2. Runs the primary region's journey, which must acknowledge a marker offer on `SYN-RECOVERY-001` and report a consistent evidence check and a sampled case. Otherwise it stops with `aborted-before-outage` and nothing is failed over.
3. Injects an outage. On Container Apps this deactivates the primary app's active revisions ([recovery-platforms.ts](../../procurement-system/src/deployment/recovery-platforms.ts)). The isolated datastore validation group has no app tier, so the SQL failover is its only outage.
4. Runs `az sql failover-group set-primary` on the standby. `--allow-data-loss` is never passed, so this is a planned failover that synchronises first.
5. Retries the standby journey (by default six attempts, 15 seconds apart). It must read the earlier marker with verified evidence integrity, acknowledge a new one and report consistent evidence. On failure it **stops without tidying up**: SQL stays failed over and the primary tier stays stopped for investigation.
6. Fails back, reactivates the revisions and runs the primary journey again.

`buildRegionalRecoveryEvidence` derives the outcome (`restored`, `restored-with-evidence-gap` or `not-restored`), failover and failback durations, recovery time from outage to restored workflow, and whether the acknowledged offer survived. It is deliberately modest. Recovery time is reported against the 240-minute objective and recovery point against the 15-minute objective in [recovery.ts](../../procurement-system/src/deployment/recovery.ts), but the recovery point is only **sampled** (`no-loss-observed-in-planned-failover`), `unplanned_outage_recovery_point` is `not-established`, the ledger digest is `unverified` and `production_sla_proven` is always `false`. A real-clock drill is not bound to contract DEPLOY-002, which is judged only on the controlled-clock simulation in [recovery-simulation.ts](../../procurement-system/src/officer-workspace/recovery-simulation.ts); [recovery-observations.ts](../../procurement-system/src/deployment/recovery-observations.ts) lists such a drill as unjudged beside campaign evidence.

The exercise has run against the isolated datastore group and once against `qualification`. DEPLOY-002 and GEO-001/002 acceptance remain open ([regional-recovery-exercise.md](../decisions/regional-recovery-exercise.md); [assumptions](../assumptions/regional-recovery-exercise.md); [research on evidence consistency](../research/regional-failover-evidence-consistency.md)). Whether a reliability evaluator could judge such runs is assessed in [reliability-evaluator-capability-assessment.md](../research/reliability-evaluator-capability-assessment.md).
