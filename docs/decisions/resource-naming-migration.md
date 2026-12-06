# Resource naming migration

**Status:** Naming and adoption implementation under delegation, pending owner ratification.
The [owner's four-character suffix decision](https://github.com/JoranBergfeld/procurement-automation/issues/155)
is implemented for fresh scopes. No Azure resource or grant was changed.

## Decision and context

Fresh workload names use `take(uniqueString(subscription().id, resourceGroup().id), 4)`.
The shared registry, evidence registry, Foundry account, project and model
deployment templates use the same four-character default. Compact vault and
registry prefixes meet provider naming rules; short job type prefixes
(`job-j`, `job-c`, `job-m`, `job-b`, `job-s`, `job-pr`, `job-pm`) keep every
Container Apps job within 32 characters. There is no random collision fallback:
that would break deterministic redeployment.

`procurement-system/infrastructure/resource-adoptions.json` explicitly adopts
the existing subscription/resource-group scopes. It pins test `zycb3j`,
qualification `pcx3je` / secondary SQL `dmo5ko`, and prod-sim `iy5p6g` /
secondary SQL `g6ggbp`, including the unsuffixed identity, app, job and network
names and AVM vault private-endpoint names. It separately pins the datastore
validation scope. A different subscription or resource group gets fresh names;
an adopted group cannot be provisioned as a different environment.
Do not edit an adoption entry to rename a live resource.

Application promotion defaults to the adopted resource group with owner
variables unset. `PROCUREMENT_RESOURCE_GROUP` can select an explicit fresh
`rg-procurement-<environment>-<suffix4>` group. Deployment outputs expose actual
resource names; the campaign CLI reads `CAMPAIGN_JOB_NAME` from the latest
successful deployment or accepts explicit `--resource-group` / `--job-name`.
The legacy job-name fallback is limited to the exact adopted CLI scope.

The shared-resource manifest remains the adoption guard for the existing
synthetic registries and Foundry account. Application promotion, campaign
workflows and the application template now derive those defaults from that
manifest instead of duplicating the current account names and endpoints.
Optional GitHub environment or repository variables
`PROCUREMENT_IMAGE_REGISTRY_NAME`, `PROCUREMENT_IMAGE_REGISTRY_RESOURCE_GROUP`,
`PROCUREMENT_EVIDENCE_REGISTRY_NAME`, and `PROCUREMENT_FOUNDRY_ACCOUNT_NAME`
select other already-provisioned resources. Leave them unset to retain the
current targets. The image registry values must agree between the protected
`build` and application environments; Foundry and evidence values must agree
between promotion and campaign runs. Existing access and region requirements
still apply. Changing these variables is not a shared-resource deployment and
does not grant access.

Direct azd deployments can override `PROCUREMENT_FOUNDRY_OPENAI_ENDPOINT` and
`PROCUREMENT_EVIDENCE_REGISTRY_LOGIN_SERVER`; unset or empty values retain the
manifest defaults. The product and judge endpoint hostnames are derived from
the same Foundry account. The separation of persona and actor deployments
belongs to [#160](https://github.com/JoranBergfeld/procurement-automation/issues/160).

## Migration sequence, not authorization to execute

1. Prepare the fresh-resource creation path, scoped identity
   grants, availability checks and a what-if that names every affected resource.
   The default shared adoption planner rejects creating accounts and registries;
   use the separate explicitly absent bootstrap manifest described in
   [shared-resource deployment](shared-resource-deployment.md#explicit-fresh-resource-bootstrap-157).
   Its code path does not authorize any live creation or cutover.
2. Coordinate the environment recreation with the address-plan work in
   [#140](https://github.com/JoranBergfeld/procurement-automation/pull/140).
   Qualification and prod-sim need new network resources; test needs its own
   assessed plan. Do not merge or deploy that PR as part of this change.
3. Before any owner-approved promotion, identify a new resource group and
   names, verify name availability and RBAC, preserve and test recovery of the
   SQL checkpoint and campaign evidence, and prepare new managed-identity,
   registry and Foundry grants. The owner must approve the what-if, downtime,
   data handling and cutover sequence.
4. Create only through the approved gated workflow; migrate and verify the
   synthetic data and image/evidence references, run the private journey and
   campaign, and switch the protected environment configuration only after
   verification. Keep the old resources available for an owner-approved
   rollback; do not delete them automatically.

## Remaining gaps

Fresh-subscription live creation, name availability, identity grants and
full live migration remain open. The gated shared
adoption planner still deliberately rejects new accounts and registries; the
explicit bootstrap path is implemented and offline-tested, not live-qualified.
New template defaults are not permission to bypass the adoption guard. Cross-subscription
behavior is tested by offline snapshots, not a live deployment. Environment
recreation and address changes remain with #140.

Literal names are now enforced. `scripts/check-resource-literals.mjs` scans
tracked workflows and infrastructure, script and source code (not docs or
tests). It fails on any subscription, resource group, suffix or resource name
recorded in `resource-adoptions.json`, `shared-resources.json` or
`sre-agent.parameters.json`, and on literal `/subscriptions/<id>`,
`rg-procurement-*-synthetic` and Azure service hosts. Exceptions need a reason
and an exact per-file count in `scripts/resource-literal-allowlist.json`; the
`Resource literal checks` workflow runs it on every pull request. Interpolated
conventions such as `rg-procurement-${environment}-synthetic` are not live
literals and are not flagged; they are listed below. Run against main before
this change, the guard reported 23 literals in 11 files. Owner scripts now
derive the subscription and environment resource groups from the adoption
manifest, the deployment collector takes an explicit resource group, the SRE
agent name moved into its parameters file, and the model inventory check reads
the retired account from the shared manifest. The guard does not prove a fresh
deployment works; that still needs a live run.

Deliberately retained names and references:

| Area | Retained reference and reason |
| --- | --- |
| Adoption manifests | Existing workload suffixes, validation SQL names, shared registry/account/project/model names and scope IDs pin live resources. |
| `foundry-access.bicep`, `evidence-registry.bicep` grants | Legacy environment resource groups and release/managed identity names remain in the owner-operated access helpers; the gated shared manifest passes `environments=[]`. Fresh access must be explicitly planned from deployment outputs. |
| `entra-app-registration.mjs`, SRE and validation runbooks | The subscription and resource groups now come from the adoption manifest; the `id-procurement-<abbreviation>-runtime` identity convention and Markdown runbooks remain owner-operated administration/recovery paths; no Entra or SRE migration is authorized here. |
| Allowlisted literals | `sre-agent/guard-tool-use.py` carries its subscription and monitored groups because the hook runs inside the agent without the repository (a unit test keeps the groups in sync). `sre-agent/issue-drill.ps1` keeps the Azure-generated agent endpoint and the drill's test resource group. |
| Deployment collector release identity | `id-procurement-<environment>-release` is the owner-created release identity convention used to find federated credentials. |
| `src/campaign/deployed.ts` | Pure API compatibility defaults remain legacy; fresh callers pass both explicit names, and the CLI resolves actual deployment outputs. |
| Provider child resources | Private DNS zone names, subnets, SQL database, secret, billing-feature and private DNS zone-group names are stable child/protocol identifiers. Role assignments and workbooks retain required GUID names. |
| AVM nested deployments | Provider module-generated deployment/child names remain stable; the vault private endpoint explicitly preserves its prior AVM name in adopted scopes. |

## Verification

Offline Bicep snapshots exercise the main template for fresh and all three
existing environments, another subscription with the same group name, fresh
shared templates, and the adopted datastore-validation scope. They assert
the actual predicted names, four-character suffixes and provider length rules.
Related deployment, workflow, shared-resource and campaign tests also pass.

Read-only Azure previews on 2026-12-06 at 11:55 UTC used the existing test
deployment configuration and placeholder secure values. The direct nested
environment preview succeeded with 16 `NoChange`, 27 `Modify`, 11 `Ignore`,
and **zero `Create`, `Delete` or `Unsupported`** resources. The top-level preview
also reported zero creates/deletes, but could not evaluate eight role assignments
whose principal IDs come from module references; it is not complete RBAC
assurance. Existing names, including both private endpoints, were preserved.
Provider-default, alert/workbook, and placeholder-secret differences are
modifications, not evidence of a live no-op or authorization to deploy.

After merging main's regional-health and EU-model changes, previews repeated
at 12:04 UTC also succeeded. The nested preview retained the same 16 no-change,
27 modify and 11 ignore resources, with zero deletes or unsupported resources.
Its only two creates are main's new `health-degraded` and `health-unhealthy`
alerts under the existing `procurement-tst-zycb3j` prefix; no alternate
four-character workload names are created in the adopted scope. The top-level
preview has the same two alert creates and eight unevaluated role assignments.
Existing actor-model settings were carried forward for the read-only nested
preview. The model/SKU changes belong to #160, not this naming change.

Equivalent read-only previews for the other promoted environments, after
merging main through #188, ran at 12:14 UTC (qualification) and 12:18 UTC
(prod-sim) from their latest successful deployments:

| Environment | Preview | Create | Modify | Ignore | NoChange | Unsupported | Delete |
|---|---|---|---|---|---|---|---|
| qualification | main | 4 | 67 | 13 | 12 | 12 | 0 |
| qualification | nested | 4 | 57 | 17 | 23 | 0 | 0 |
| prod-sim | main | 4 | 71 | 12 | 8 | 12 | 0 |
| prod-sim | nested | 4 | 61 | 16 | 19 | 0 | 0 |

In each, the only creates are main's primary and standby `health-degraded`
and `health-unhealthy` alerts under the existing `qual-pcx3je` or
`psim-iy5p6g` prefixes. None exists live yet, and main names them identically,
so they are not renames. No modified resource changes its `name`. The
unsupported entries are principal-reference role assignments that what-if
cannot evaluate, as in test; this is not complete RBAC assurance.

These previews and nested validation did not reach the `sql-datastore`
module. After merge, promotion run 47649629079 failed in single-region test:
selected SQL names are always passed, so `last(serverNameOverrides)` made the
inactive secondary database resolve to the primary database's ID, and ARM
preflight rejected the self-dependency. The secondary now uses the selected
standby name only with two regions. The opt-in Azure template test validates
`datastore.bicep` directly with adopted and fresh names for test,
qualification and prod-sim. Without the fix, the single-region test cases
reproduce the error; with it, all cases pass.

## Sources

- [#155](https://github.com/JoranBergfeld/procurement-automation/issues/155),
  [shared-resource deployment](shared-resource-deployment.md), and
  [#140](https://github.com/JoranBergfeld/procurement-automation/pull/140).
