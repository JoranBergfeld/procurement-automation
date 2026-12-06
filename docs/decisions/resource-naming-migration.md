# Resource naming migration

**Status:** Partial implementation under delegation, pending owner ratification.
The [owner's four-character suffix decision](https://github.com/JoranBergfeld/procurement-automation/issues/155)
is not implemented yet. No Azure resource or grant was changed.

## Decision and context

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

1. Complete the fresh-resource naming and creation path, scoped identity
   grants, collision checks and a what-if that names every affected resource.
   The existing shared planner rejects creating accounts and registries; its
   guard must not be bypassed.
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

The four-character naming convention, fresh-subscription creation path, general
literal-name enforcement and full live migration remain open. Other hard-coded
resource-group and SRE references are not changed here. The CI check introduced
by this change covers only the touched deployment and campaign paths; it is not
a repository-wide naming policy. Azure-hosted promotion, deployment and
cross-subscription behavior have not been verified by this change.

## Sources

- [#155](https://github.com/JoranBergfeld/procurement-automation/issues/155),
  [shared-resource deployment](shared-resource-deployment.md), and
  [#140](https://github.com/JoranBergfeld/procurement-automation/pull/140).
