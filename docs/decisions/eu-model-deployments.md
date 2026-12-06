# EU data-zone model deployments

**Status:** Partial implementation under delegation for [#160](https://github.com/JoranBergfeld/procurement-automation/issues/160), pending owner ratification. No Azure resource or permissions were changed. A gated retirement path for the legacy Global Standard deployment is implemented but has not run. The new deployments and the deletion remain unverified and outstanding, and need the owner setup in [#192](https://github.com/JoranBergfeld/procurement-automation/issues/192).

## Decision and rationale

> **Superseded model choice:** [#207](https://github.com/JoranBergfeld/procurement-automation/issues/207)
> replaced `gpt-4.1-mini` with `gpt-5.4-mini` for the product, actor and
> persona deployments (`gpt-5.4-mini`, `campaign-actors-gpt-5-4-mini`,
> `journey-persona-gpt-5-4-mini`), pending owner ratification. See
> [Successor to gpt-4.1-mini](model-successor-gpt-5-4-mini.md). The data-zone,
> separation and retirement decisions below still apply. The model names below
> describe the original #160 state.

The owner's issue decision excludes Global Standard, even for synthetic data.
Use the existing Sweden Central shared Foundry account and its gated shared
promotion for separate pinned DataZoneStandard deployments: product
`gpt-4.1-mini`, campaign actors `campaign-actors-gpt-4-1-mini`, browser
personas `journey-persona-gpt-4-1-mini`, and judge
`oracle-judge-gpt-6-1-sol`. The two new deployments use the existing
`gpt-4.1-mini` version `2025-04-14`, with 500 and 30 thousand tokens per
minute respectively. They have separate rate limits but consume the same
subscription model quota. Once explicitly enabled, browser personas and campaign actors are separated
so their traffic does not share the product's deployment. The SRE agent
specifies OpenAI as its provider; its SKU is verified from Azure inventory,
not asserted as a configurable Bicep property.

The application promotion and campaign defaults use the **existing EU**
product deployment for actors and personas until the dedicated deployments
have been created. This preserves inference when application promotion runs
before shared promotion, including when owner variables are unset. It
temporarily retains shared quota; it is not completion of #160's isolation
criterion, and it never falls back to the legacy Global Standard deployment.
After shared promotion and verification, set the protected environment variable
`PROCUREMENT_CAMPAIGN_MODEL_DEPLOYMENT=campaign-actors-gpt-4-1-mini` and promote
the application. For runner-based actors and browser personas, dispatch the
campaign with `dedicated_models=true`. That input affects only `ci-local`;
the deployed profile uses its promoted job configuration. The local campaign
logs a warning when it uses shared product quota.
The inventory check is a point-in-time audit, not a continuous runtime
residency enforcement control; a configurable endpoint or later Azure change
can bypass an earlier result.

## Evidence and outstanding actions

- Read-only Azure inventory on 2026-12-06 showed the existing product and
  judge deployments as DataZoneStandard in Sweden Central. The SRE agent
  reported OpenAI, DataZoneStandard and Sweden Central. The separate legacy
  account `aoai-procmatch-mtzvs` still held `gpt-41-mini` as GlobalStandard.
- The model quota query reported 500 of 6,000 thousand tokens per minute in
  use for Sweden Central DataZoneStandard `gpt-4.1-mini`. This is not a
  reservation or a guarantee of available deployment capacity.
- The owner must configure the protected environments and identities from
  [shared-resource deployment](shared-resource-deployment.md), inspect the
  what-if, and approve a shared promotion. After it succeeds, promote the
  application with the explicit dedicated-model opt-in and verify both actor
  profiles and browser personas. Application promotion before that step keeps
  the existing EU deployment binding.
- Removing the legacy deployment uses a separate **gated retirement** step
  in the shared promotion, decided under delegation and pending owner
  ratification. See [legacy model retirement](#legacy-model-retirement). The
  deletion has not been run. After the owner approves it and the dedicated
  deployments are created, rerun
  `node scripts/check-model-inventory.mjs <subscription-id>` from
  `procurement-system`. Until then the audit fails and #160 remains open.

## Legacy model retirement

The shared manifest's `retirements` list names each non-EU deployment to
delete. Each entry is pinned to its resource group, account, deployment,
SKU, model and version. Its only entry is `gpt-41-mini` (GlobalStandard,
`gpt-4.1-mini` `2025-04-14`) on `aoai-procmatch-mtzvs`. Validation rejects
DataZoneStandard entries and entries on the managed Foundry account, so
EU deployments cannot be retired this way.

The shared plan inventories each entry and includes it in the reviewed plan
fingerprint. It refuses an entry whose SKU, model or version differs or
whose provisioning is not `Succeeded`. When an entry is present, the
workflow runs `shared-retire` before `shared-deploy`. This job needs approval
in its own protected `shared-retirement` environment and uses its own
identity. That identity must differ from the preview and deploy identities.
It verifies the bundle attestations and checks the approved plan's
subscription and input digest. It then rechecks the inventory against the
reviewed plan, deletes only the reviewed deployments, and verifies they
are absent. The deploy job refuses to run while a reviewed retirement is
still present. Deletion therefore precedes creation of the dedicated
deployments, as requested.

Consequences:

- While the entry remains and the legacy deployment exists, **every** shared
  promotion needs the retirement approval. The alternative is a reviewed pull
  request that removes the entry. A rejected or failed retirement stops that
  promotion before any deployment.
- Deletion is irreversible for that deployment. Recreating it needs a new
  decision, and Global Standard is excluded. No current code path names
  `gpt-41-mini`: since #186, consumers fall back to the EU product
  deployment. Ad hoc or external callers have not been audited.
- The preview and deploy identities also need read access to the legacy
  account to inventory it. This is described in
  [shared-resource deployment](shared-resource-deployment.md). Scheduled
  drift reports a difference while the legacy deployment exists.
- After a successful retirement, the entry stays in the manifest and plans as
  `absent`. This records that the deletion took place. Removing the entry
  later is a normal reviewed change.
- Model SKU and account region do not establish end-to-end residency,
  legal approval, or production qualification. Naming and endpoint discovery
  remain with [#155](https://github.com/JoranBergfeld/procurement-automation/issues/155).

## Sources

- [#160](https://github.com/JoranBergfeld/procurement-automation/issues/160),
  [#157](https://github.com/JoranBergfeld/procurement-automation/issues/157)
- [Azure primary region and data boundary](azure-region-and-data-boundary.md),
  [Foundry inference assumptions](../assumptions/foundry-inference.md)
- [SRE Agent resource properties](https://learn.microsoft.com/en-us/azure/templates/microsoft.app/2026-07-01/agents)
