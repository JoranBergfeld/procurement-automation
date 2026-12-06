# EU data-zone model deployments

**Status:** Partial implementation under delegation for [#160](https://github.com/JoranBergfeld/procurement-automation/issues/160), pending owner ratification. No Azure resource or permissions were changed. The new deployments and removal of the legacy Global Standard deployment remain unverified and outstanding.

## Decision and rationale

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
- Removing the legacy deployment needs a separately reviewed **gated**
  deletion mechanism and appropriate scoped permission. The current pipeline
  uses incremental deployments and explicitly has no deletion permissions;
  this change does not bypass that boundary. Confirm all consumers have moved,
  authorize the deletion path, remove the old deployment through that path,
  and rerun `node scripts/check-model-inventory.mjs <subscription-id>` from
  `procurement-system`. Until then the audit fails and #160 remains open.
- Model SKU and account region do not establish end-to-end residency,
  legal approval, or production qualification. Naming and endpoint discovery
  remain with [#155](https://github.com/JoranBergfeld/procurement-automation/issues/155).

## Sources

- [#160](https://github.com/JoranBergfeld/procurement-automation/issues/160),
  [#157](https://github.com/JoranBergfeld/procurement-automation/issues/157)
- [Azure primary region and data boundary](azure-region-and-data-boundary.md),
  [Foundry inference assumptions](../assumptions/foundry-inference.md)
- [SRE Agent resource properties](https://learn.microsoft.com/en-us/azure/templates/microsoft.app/2026-07-01/agents)
