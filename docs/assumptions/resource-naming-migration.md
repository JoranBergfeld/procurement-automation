# Resource naming migration

**Status:** Conditional, unverified.

## Endpoint derivation

The application and campaign currently assume that the OpenAI and judge
endpoints belong to the same Foundry account and use the public Azure
`.openai.azure.com` and `.cognitiveservices.azure.com` hostnames. The existing
shared manifest and workflow defaults are evidence of the current synthetic
configuration, not proof this holds in another subscription or cloud.

If the assumption is false, derived endpoints can target the wrong account or
be unreachable; deployment and campaign execution must not proceed until
explicit endpoint configuration and access are verified. Validation owner:
the owner. Trigger: before promoting to a different Foundry account or Azure
subscription. See the [migration decision](../decisions/resource-naming-migration.md)
and [#155](https://github.com/JoranBergfeld/procurement-automation/issues/155).

## Fresh-name availability

The owner-selected four-character deterministic suffix is assumed to be
available in a new deployment's required global namespaces. The owner decision
settles suffix length, not availability or collision probability. Offline
snapshots verify shape and deterministic scope separation; they do not query
Azure name availability.

If a name is occupied, creation must stop rather than choose a random suffix or
reuse an unrelated resource. Validation owner: the owner. Trigger: before each
fresh shared-resource or environment promotion. Verify provider availability,
approve the scoped manifest and identity grants, and resolve any collision
through an explicit naming decision before deployment.

## Adoption boundaries

The adopted resource groups are assumed to retain their recorded environment
and regional topology until the owner approves a separate cutover. Live Azure
inventory and test what-if on 2026-12-06 support the pinned names; they do not
approve qualification/prod-sim recreation or new-subscription access. Changing
regions can change network names and invalidate this assumption. Validation
owner: the owner. Trigger: #140's recreation plan or a change to an adoption
record. Review a full what-if and recovery/cutover plan before any write.
