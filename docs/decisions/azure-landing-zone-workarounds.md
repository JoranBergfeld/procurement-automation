# Azure landing-zone restrictions and workarounds

**Status:** Implemented workarounds for the synthetic controlled implementation
(2026-12-05/06). These record what the MCAPS Sandbox subscription enforced and
how the implementation worked around it. They are not a landing-zone design.
The requested landing-zone changes at the end are open requests to the platform
owner; none has been made.

## Context

The controlled implementation deploys to one subscription
(`Sandbox`, tenant `24eab5ed-cc38-4964-b9d4-e6c478353360`). The
[environment decision](https://github.com/JoranBergfeld/procurement-automation/issues/36)
treats subscriptions, hub networking, DNS, permissions and capacity as explicit
platform prerequisites, and the
[deployment envelope](azure-deployment-envelope.md) plans Sweden Central with a
West Europe warm standby. The owner delegated the choice of workaround whenever
the landing zone blocked a deployment.

## Enforcing policies observed

Read with `az policy state summarize` on 2026-12-05. Audit-only policies are
omitted.

| Assignment (scope) | Effect | What it does |
|---|---|---|
| `MCAPSGovDeployPolicies` (tenant-root management group) | modify | Forces `publicNetworkAccess = Disabled` on storage accounts, Key Vaults and Azure SQL servers; disables storage shared-key access and anonymous blob access; disables local authentication on Cognitive Services accounts. |
| `MCAPSGovDenyPolicies` (tenant-root management group) | deny | Azure SQL servers without Entra-only authentication; Azure OpenAI provisioned capacity; Sentinel commitment tiers. |
| `Enforce-ALZ-Sandbox` (`sandbox` management group) | deny | VNet peering to another subscription. |
| `Deploy-Diag-LogsCat`, `Deploy-MDFC-*`, `Deploy-AzActivity-Log` (`alz` management group) | deployIfNotExists | Adds diagnostic settings and Defender plans to new resources. |

The Foundry approved-model and eligibility deny policies are assigned only to
`rg-foundry-bootcamp-*` resource groups and do not apply to the procurement
resource groups.

## Restrictions that changed the implementation

| Restriction | Observed behaviour | Workaround chosen |
|---|---|---|
| Azure SQL regional capacity | `ProvisioningDisabled` for this subscription in West Europe, North Europe, Norway East and Germany West Central. | The warm standby is France Central instead of West Europe. Evidence reports the observed region and does not claim the planned topology. |
| Storage public network access | `az storage account update --public-network-access Enabled` succeeds but the modify policy resets the value to Disabled, so GitHub-hosted runners cannot reach blob storage. | Protected evidence and the private held-out set that must be reachable from GitHub Actions are stored as OCI artifacts in a dedicated container registry. Storage that is only used from inside an environment's VNet uses private endpoints. |
| SQL, Key Vault public network access | Forced to Disabled. | Private endpoints, private DNS zones and same-subscription VNet peering between the two regions; all database work runs in private Container Apps jobs. No workaround was needed beyond designing for private access. |
| Local authentication on Cognitive Services, shared keys on storage | Disabled by policy. | Managed identity and Entra-only authentication everywhere; no keys. This matches the specification. |
| Cross-resource-group deployments by per-environment identities | Nested deployments into the shared registry resource group fail without `deployments/write` there. | A custom role limited to deployments and registry metadata at `rg-procurement-shared-synthetic`. |
| GitHub OIDC subjects | The repository issues immutable subjects (`repo:Owner@id/name@id:environment:<stage>`); the `repo:owner/name` form fails with `AADSTS700213`. | Release identities trust the immutable subject. |
| Microsoft Fabric capacity | Only a trial capacity (FTL4, West Europe) is available; no paid capacity exists in the subscription. | KPI reporting uses the trial capacity with synthetic data only. The region differs from Sweden Central. |

## Platform limits met while running the campaign

These are service or tenant settings rather than landing-zone policy. They are
listed because each one changed what was built or what the evidence can show.

| Limit | Observed behaviour | Workaround chosen |
|---|---|---|
| Model deployment capacity | The actor deployment `gpt-4.1-mini` on `aif-procurement-syn-sgr7pk` had capacity 50 (thousand tokens per minute). The first pipeline campaign failed with HTTP 429. | Capacity raised to 500. A deployed campaign of 80 runs then made 615 model calls without rate limiting. |
| Foundry default content filter | A deliberately hostile supplier persona is refused by the provider (HTTP 400) before the product sees it. | Recorded as an inconclusive model-driven run (ESC-002). The filter was left on; no exemption was requested. |
| Power BI export to image | Disabled at tenant level, so a report page cannot be exported through the API. | The report is rendered in a headless browser from the embedded report, and the screenshot is inspected. It is kept outside the repository. |
| Container Apps job logs | Console logs reach Log Analytics several minutes after an execution ends. | Evidence collectors poll for the expected log statement instead of reading once. |
| GitHub sign-in assertion lifetime | The OIDC assertion a runner uses to sign in is valid for minutes. A token for a resource the CLI had not cached could not be obtained 22 minutes into a job. | The campaign workflow signs in again immediately before it retrieves evidence. |
| Persona model deployment | The pre-existing deployment used for personas is a global standard deployment, not an EU data-zone one. | Used for synthetic personas only. The second-model judge uses a separate EU data-zone deployment. |
| Two regions, one subscription | The Sandbox offers one subscription, so the two regions are peered inside it. | Same-subscription peering. Cross-subscription peering is denied and was not attempted. |

## Consequences

- The standby region and the Fabric region differ from the planned envelope.
  Any residency statement must use the observed regions. The approved
  DEPLOY-001 contract expects West Europe, so its topology check fails on the
  observed France Central standby; the contract was kept and the failure is
  reported as such.
- GitHub-hosted runners can reach only the container registries and Azure
  Resource Manager. Everything else is reached from private jobs.
- The workarounds add two container registries (held-out cases, campaign
  evidence) and several private endpoints to the running cost.

## Resources added during the unattended run

All in subscription `Sandbox`; all hold synthetic data only.

| Resource | Resource group | Purpose |
|---|---|---|
| Container registry `crprocheldoute8wtf0` (Basic) and managed identity `id-procurement-assurance-held-out` | `rg-procurement-shared-synthetic` | Private held-out cases as OCI artifacts, readable only by the assurance identity. |
| Container registry `crprocevidysek22kr` | `rg-procurement-evidence-synthetic` | Campaign evidence as content-addressed OCI artifacts. |
| Model deployment `oracle-judge-gpt-6-1-sol` (EU data zone, capacity 20) | Foundry account `aif-procurement-syn-sgr7pk` | Second-model judge for qualitative oracle checks. |
| Capacity change on `gpt-4.1-mini` from 50 to 500 | same account | Actor and agent inference for campaigns. |
| Role assignments for the journey and assurance identities on the Foundry account and both registries | as above | Managed-identity access; no keys. |
| A tenders job per region, and application containers resized to 1 vCPU and 2 GiB | each environment's resource group | Private campaign execution. |

## Requested landing-zone changes

For the platform owner to decide; none is required for the synthetic
implementation to run.

1. An Azure SQL capacity exception for West Europe in this subscription, or a
   decision that France Central is the standby region.
2. A paid Fabric capacity in Sweden Central if KPI reporting must stay in the
   primary region, or acceptance of the trial capacity for synthetic use.
3. Either self-hosted or VNet-injected GitHub runners, or an explicit exemption
   path, if protected evidence should live in immutable blob storage rather
   than in a registry.
4. A hub network, shared private DNS zones and a second subscription for
   production-like isolation remain platform prerequisites and are not provided
   by the Sandbox.
5. A decision on the model quota for this subscription: the campaign needs
   about 500 thousand tokens per minute on the actor deployment while it runs.
6. If the hostile-persona scenario must run model-driven, a reviewed content
   filter configuration for the actor deployment only. Leaving the default
   filter on is the safer choice and costs one inconclusive run.
7. Power BI export to image enabled for the reporting workspace, if a
   machine-produced report image is wanted as evidence.
8. An EU data-zone deployment for the persona model, replacing the global
   standard one, before any non-synthetic text is used.

## Sources

- `az policy state summarize --subscription fa68ebb3-c4c4-4b3f-8c91-cbef4c119d77` (2026-12-05).
- [procurement-system/README.md](../../procurement-system/README.md), deployment and datastore sections.
- [Azure deployment envelope](azure-deployment-envelope.md); [environment decision](https://github.com/JoranBergfeld/procurement-automation/issues/36).
- [Campaign evidence store](campaign-evidence-store.md); [Oracle custody and the private held-out set](oracle-custody-and-held-out-set.md); [Fabric KPI reporting](fabric-kpi-reporting.md).
- "Synthetic tender campaign" workflow runs 47585967805 (rate limited) and 47588977097 (sign-in assertion expired before retrieval).
