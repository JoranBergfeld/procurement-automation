# Shared synthetic resource deployment

**Status:** Implemented in code under delegation for [#157](https://github.com/JoranBergfeld/procurement-automation/issues/157), pending the owner's ratification. No Azure resource, RBAC, Entra or GitHub environment was changed by this work. The workflow has not yet been run with its intended identities or approvals.

## Decision and rationale

The existing synthetic image registry, campaign evidence registry, and shared
Foundry account are adopted in place. `infrastructure/shared-resources.json`
names the current targets, the existing product and judge deployments, and the
new actor and persona deployments proposed by [#160](eu-model-deployments.md).
The new deployments have not been promoted. The manifest's current
names are an adoption guard, not a new naming convention;
[#155](https://github.com/JoranBergfeld/procurement-automation/issues/155)
owns the naming and recreation plan.

The templates use the interim cost-center and owner defaults from
[#156](https://github.com/JoranBergfeld/procurement-automation/issues/156).
Shared-resource overrides go in each reviewed manifest target's `costCenter`
and `owner` parameters so the values are bound to the attested bundle. The
protected variables used by application promotion do not override this bundle.

The owner dispatches the `shared` target of the existing attested-promotion
workflow from `main`. The already-protected `build` environment approves a
compiled bundle. GitHub provenance and an SPDX SBOM are attested for its exact
archive; the preview and deployment jobs verify both attestations, the signer
workflow, source commit, source ref and GitHub-hosted runner. A preview job
publishes a content-minimised what-if before the owner approves `shared`. The
deploy job recomputes the plan and requires it to match the reviewed plan,
then deploys the same compiled templates incrementally.

The planner refuses missing existing resources, unexpected affected resources,
unresolved ARM results and unmanaged Foundry model deployments. It does not
deploy role assignments: `pullDelegatePrincipalIds`, evidence `environments`
and Foundry `inferencePrincipals` are empty in the pipeline. Existing grants
are not removed. The existing `foundry-access.bicep` is not replayed; changes
to that access and to the evidence and registry grants are owner actions. This
avoids giving a workflow RBAC-administrator rights, but leaves access changes
outside the pipeline until the owner decides otherwise.

An independent preview identity runs what-if on same-repository pull requests
that change infrastructure or the shared workflows and on a daily schedule.
Fork pull requests in that scope fail explicitly because untrusted fork code
must not receive the Azure identity. A failure or an ARM-predicted change is
reported in the check and its artifact; the workflow never deploys.
The preview identity must not have resource-write or registry data access.
The protected held-out registry and its custody identity are not managed by
this pipeline, even though they share a resource group with the image registry.

## Fabric trial exception

For existing **synthetic reporting only**, the active West Europe FTL4 trial
is retained as an exception under delegation, pending owner ratification. It is
not the Sweden Central paid F2 resource in `fabric-capacity.bicep`, is not
created by this pipeline, and does not establish a residency, cost or
production approval. On 2026-12-06 the Power BI capacities API reported an
active FTL4 capacity in West Europe. Expiry, paid replacement and real-data
qualification remain owner decisions; see [Fabric KPI reporting](fabric-kpi-reporting.md)
and [the assumptions](../assumptions/shared-resource-deployment.md).

## Owner setup required before the first promotion

These are requests, not grants already made. The owner creates two distinct
user-assigned managed identities and federates them to the immutable GitHub
subjects below, with issuer `https://token.actions.githubusercontent.com` and
audience `api://AzureADTokenExchange`:

```text
repo:JoranBergfeld@6608305/procurement-automation@1456592023:environment:shared-preview
repo:JoranBergfeld@6608305/procurement-automation@1456592023:environment:shared
```

The owner creates `shared` with the repository owner as the sole required
reviewer, self-review allowed, administrator bypass disabled and only `main`
as its custom deployment branch. The owner must also disable administrator
bypass on the existing `build` environment, which allowed bypass when checked.
The workflow checks these settings on both environments before either shared
job runs.
The owner creates `shared-preview` separately, permits `main` and
`refs/pull/*/merge`, and does not configure a reviewer if scheduled checks are
to run unattended. The preview identity can read shared-resource metadata from
same-repository pull-request code, so these branches are a trust boundary.
Set the environment variables `AZURE_CLIENT_ID`, `AZURE_TENANT_ID` and
`AZURE_SUBSCRIPTION_ID` separately in each environment; the client IDs must be
the corresponding identities, not repository-wide fallback variables. GitHub
can fall back to repository variables when environment variables are absent,
so the owner must verify the scopes. The release rejects identical preview and
deploy client IDs before signing in, but cannot verify their Azure grants.

Grant the following at **each** of
`rg-procurement-shared-synthetic`, `rg-procurement-evidence-synthetic` and
`rg-procurement-foundry-synthetic` in the approved subscription:

| Principal | Role or actions | Scope |
|---|---|---|
| Preview identity | Built-in `Reader`, plus a custom what-if role with `Microsoft.Resources/deployments/whatIf/action` and `Microsoft.Resources/deployments/validate/action` | Each of the three resource groups |
| Deploy identity | Built-in `Reader`, plus a custom deployment role with `Microsoft.Resources/deployments/write`, `Microsoft.Resources/deployments/whatIf/action` and `Microsoft.Resources/deployments/validate/action` | Each of the three resource groups |

Additionally grant the **deploy identity only** these custom resource-scoped
actions (the `Reader` grants above supply reads):

| Existing resource scope | Actions |
|---|---|
| `rg-procurement-shared-synthetic` / `Microsoft.ContainerRegistry/registries/crprocurementsyndc66ej` | `Microsoft.ContainerRegistry/registries/write` |
| `rg-procurement-evidence-synthetic` / `Microsoft.ContainerRegistry/registries/crprocevidysek22kr` | `Microsoft.ContainerRegistry/registries/write` |
| `rg-procurement-foundry-synthetic` / `Microsoft.CognitiveServices/accounts/aif-procurement-syn-sgr7pk` | `Microsoft.CognitiveServices/accounts/write`, `Microsoft.CognitiveServices/accounts/projects/write`, `Microsoft.CognitiveServices/accounts/deployments/write` |

Use the full resource IDs under subscription
`fa68ebb3-c4c4-4b3f-8c91-cbef4c119d77`. These scopes deliberately do not give
either identity `Microsoft.Authorization/roleAssignments/write`, resource
deletion, registry data access or subscription-wide Contributor. The deployer
can change security-relevant configuration of its three resources and invoke
ARM deployments in their groups; the approval and branch controls are therefore
essential. The preview role uses `ProviderNoRbac` validation, but Microsoft's
general what-if permissions guidance also describes deployment-write
requirements. Its sufficiency for these nested templates is **unverified**:
the owner must test it with the preview identity, not broaden it silently.

The owner must also verify the pre-existing grants: `AcrPush` for each
environment's journey identity and `AcrPull` for each release identity on the
evidence registry; `Cognitive Services OpenAI User` for each runtime, journey
and release identity on the Foundry account; and the image registry's required
pull grants. Revoking other standing direct-write access, while preserving
approved break-glass access, is an owner action. Until that is done the claim
that these resources can be changed **only** by this pipeline is not enforced.

### Legacy model retirement setup

The [gated retirement](eu-model-deployments.md#legacy-model-retirement) of the
non-EU `gpt-41-mini` deployment needs a third protected environment and
identity. Shared promotion stays blocked at that step until both exist and the
owner approves it. Federate a separate user-assigned managed identity to:

```text
repo:JoranBergfeld@6608305/procurement-automation@1456592023:environment:shared-retirement
```

Create `shared-retirement` with the same protection as `shared`: the repository
owner as the sole required reviewer, self-review allowed, administrator bypass
disabled, and only `main` as its deployment branch. The workflow checks these
settings before the retirement job. Set `AZURE_CLIENT_ID`, `AZURE_TENANT_ID` and
`AZURE_SUBSCRIPTION_ID` in that environment. The job rejects a client ID equal
to the preview identity's, and the deploy job rejects one equal to the
retirement identity's.

| Principal | Role or actions | Scope |
|---|---|---|
| Retirement identity | Built-in `Reader`, plus a custom role with only `Microsoft.CognitiveServices/accounts/deployments/delete` | `rg-procurement-model-synthetic` / `Microsoft.CognitiveServices/accounts/aoai-procmatch-mtzvs` |
| Preview and deploy identities | Built-in `Reader` | The same account, so plans can inventory the reviewed retirements |

The retirement identity needs no deployment, what-if or role-assignment rights.
Remove its delete grant after the retirement has succeeded.

## Evidence and remaining gaps

- Read-only inventory on 2026-12-06 found Premium image registry
  `crprocurementsyndc66ej`, Basic evidence registry `crprocevidysek22kr`, and
  Foundry account `aif-procurement-syn-sgr7pk` in Sweden Central. The product
  `gpt-4.1-mini` and judge `oracle-judge-gpt-6-1-sol` deployments were both
  `DataZoneStandard`; the Global Standard persona is on a different account.
- Azure what-if against the compiled bundle targeted the existing names. Before
  the cost-tag change from #156, two plans matched and the evidence registry
  was `NoChange`. After merging that change, two fresh plans matched and
  predicted cost-center and owner tags on both registries and Foundry resources.
  They also predicted changes to the image registry's `properties.encryption` and
  `properties.networkRuleBypassAllowedForTasks`, removal of provider-returned
  Foundry project/account metadata and `properties.currentCapacity`. No
  registry task was listed. These predictions are not proof that a deployment
  is safe; the owner must inspect the full what-if and decide before approval.
- The scheduled drift job reports those predicted differences and therefore
  fails on the current baseline. ARM can report default or read-only values as
  deletions; none is silently suppressed. A failing check does not by itself
  establish actual drift.
- Preview/deploy role sufficiency, protected-environment access, attestation
  verification in GitHub and an approved live shared promotion remain
  unverified. The default adoption guard deliberately does not bootstrap
  missing registries or accounts. The separate offline-tested bootstrap path
  below still requires owner setup and live qualification.
- The SBOM describes the compiled archive; it is not proof that every
  transitive source of an Azure Verified Module is represented.

## Sources

- [#157](https://github.com/JoranBergfeld/procurement-automation/issues/157),
  [#155](https://github.com/JoranBergfeld/procurement-automation/issues/155),
  [#160](https://github.com/JoranBergfeld/procurement-automation/issues/160)
- [CI/CD identity and supply chain](cicd-pipeline-and-supply-chain.md);
  [Azure landing-zone workarounds](azure-landing-zone-workarounds.md)
- [Azure what-if validation levels and limitations](https://learn.microsoft.com/en-us/azure/azure-resource-manager/bicep/deploy-what-if)
- [GitHub deployment branch restrictions](https://docs.github.com/en/actions/reference/workflows-and-actions/deployments-and-environments)

## Explicit fresh-resource bootstrap (#157)

**Status:** Code implemented under delegation, pending owner ratification; no
Azure changes or live verification. This does not delay or alter application
promotion. The default `shared-resources.json` remains the live adoption
inventory and is not rewritten to permit recreation.

The owner prepares a separate reviewed JSON file in
`procurement-system/infrastructure/` and merges it to `main`. It uses the same
version-1 schema, plus `"bootstrap": { "subscription": "<lowercase UUID>" }`.
Every expected resource has `mustExist: false`, every name is explicitly pinned
in template parameters, all role-grant arrays remain empty, and retirements
must be empty. The three groups must use
`rg-procurement-shared-<suffix4>`, `rg-procurement-evidence-<suffix4>` and
`rg-procurement-foundry-<suffix4>`. Registry names use the template conventions
`crprocurementsyn<suffix4>` and `crprocevid<suffix4>`; the account uses
`aif-procurement-syn-<suffix4>` and each project/deployment ends in `-<suffix4>`.
The owner coordinates stable names with #155, checks global availability and
approves the subscription/scopes. No actual fresh names were chosen here.

Select that filename using the `shared-manifest` dispatch input on the existing
`shared` target (or the read-only what-if workflow). Only a JSON basename is
accepted; no external path or URL. The selected manifest, compiled templates
and planner are included in the same provenance/SBOM-attested archive.
Preview and apply still verify that archive, signer and source revision and
use the existing protected owner-controlled environments and distinct
identities. Scheduled drift and ordinary PR previews keep the adoption default.

Before what-if, bootstrap checks the pinned subscription and explicitly lists
resources in each pre-existing group. Inventory failure is an error, never
absence. Any expected resource already present stops bootstrap and requires a
new adoption manifest/review instead. The absent Foundry account is not queried
for deployments: its verified absence means its child inventory is empty.
Each expected what-if result must be `Create` with a complete `after` object;
empty or partial objects are rejected. Name/type must match the allowlist and
resource-specific review fields must be present, typed and resolved: registry
authentication/network settings; account local-auth, identity, network and
subdomain settings; project identity/metadata; deployment model, SKU/capacity
and upgrade/RAI settings; and synthetic-only tags on every resource.
Predicted values must also match the reviewed target parameters (including
model name/version, EU deployment SKU, capacity, location and account network
mode) and the templates' explicit fixed settings: disabled registry admin and
anonymous access, enabled Entra-only account authentication, system-assigned
identities, registry/network policy values, project metadata, model format and
upgrade/RAI policy, and template tags. A different typed value is not acceptable
merely because the owner could see its hash or approve the report. The planner
mirrors this explicit template contract; a template change requires reviewing
and updating that contract, not silently accepting new predictions.
The JSON and human-readable report expose allowlisted non-sensitive Create
settings and hash the full configuration, including other values omitted from
the summary. Repeated account/project resource IDs must have identical complete
Create predictions across all targets; conflicting settings stop planning and
apply before any write. No provider-field difference is silently ignored.
Apply repeats inventory and every what-if and compares
the full plan/bundle digest before any incremental deployment. Unexpected,
destructive, unsupported or contradictory results still stop the operation.

Resource-group creation, provider registration, name availability, quota,
access grants and cutover are deliberately not automated here. The existing
resource-scoped write grants cannot create resources. Under #192 the owner
must prepare the approved empty groups and assess narrowly group-scoped
registry/account/project/deployment write actions for the bootstrap deploy
identity, retaining the no-delete, no-role-assignment, no-data-access boundaries.
Do not silently broaden either identity or reuse subscription-wide Contributor.
After successful owner-approved creation, replace the bootstrap selection with
a reviewed adoption inventory; bootstrap is intentionally not rerunnable
against present resources. A partial failure also requires inventory and a
new reviewed adoption/creation plan, not an automatic retry or rollback.
The plan check is not an Azure transaction or exclusive-write lock.
Sequential Foundry deployments replay the same predicted parent configuration;
they are not allowed to change that parent differently for each model target.

Fresh second-subscription deployment, scoped RBAC sufficiency, owner gates,
live shared promotion, legacy retirement and Fabric exception ratification
remain #192 items. No acceptance of exclusive pipeline control or real Azure
behavior is claimed from fake-CLI tests.
