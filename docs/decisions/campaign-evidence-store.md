# Campaign evidence store

**Status:** Synthetic implementation decision, 2026-12-06, taken under delegated authority. The registry is
deployed and its push, write-once and pull paths were verified with a developer sign-in. The managed-identity path
from the private job and the retrieval from a hosted runner have not run yet.

## Context

The specification requires campaign evidence to be stored in protected immutable storage outside the temporary
environment, written by the journey identity and not rewritable by the product runtime, with CI receiving only
content-free status and references.

A storage account with an immutability policy was the first design. It cannot work in the sandbox: a tenant-root
policy (`StorageAccount_PublicNetwork_Modify`, assignment `MCAPSGovDeployPolicies`, effect modify) forces
`publicNetworkAccess=Disabled` on storage accounts, so a GitHub-hosted runner could never read the evidence.

## Decision

Campaign evidence is one OCI artifact per campaign in a dedicated container registry,
`crprocevidysek22kr.azurecr.io` in `rg-procurement-evidence-synthetic`, deployed from
`procurement-system/infrastructure/evidence-registry.bicep`.

- The private campaign job pushes the files as blobs and then one manifest, tagged with the job execution name,
  into the repository `campaign-evidence/<environment>`. It authenticates as the journey managed identity through
  the registry's Entra token exchange. There are no keys and the admin user is disabled.
- The artifact is content-addressed. Its manifest digest fixes every file, so a later change is detectable. The
  client refuses to write a file twice and refuses to replace an existing tag.
- Journey identities hold `AcrPush`, which cannot delete. Release (CI) identities hold `AcrPull`. The product
  runtime, migration and deployment identities hold no role on the registry.
- The workflow pulls the artifact by tag, verifies every file against the manifest, records the manifest digest
  in its attested result, and uploads only content-free results. Evidence files never become workflow artifacts.

## Consequences and gaps

- This is tamper-evident and append-only by role. It is not a write-once-read-many lock: an Owner can delete the
  registry or an artifact, and a journey identity could push a different artifact under a new tag.
- Roles are registry-wide. One environment's journey identity can push into another environment's repository.
- No retention rule is enforced. The specification's 30-day default is not implemented; artifacts stay until
  someone removes them.
- The registry is reachable from the public internet with Entra authentication only, which is what lets both the
  private job and the hosted runner reach it.
- Evidence contains synthetic offer content and model transcripts. It is protected by registry access, not
  encrypted separately.

## Open questions

- Whether a locked manifest (`writeEnabled=false`) or repository-scoped permissions should be added.
- A retention and deletion rule for evidence, and who owns it.

## Sources

- [#57 specification](https://github.com/JoranBergfeld/procurement-automation/issues/57), State, evidence and
  measurement; Testing Decisions
- [Synthetic tender campaign](synthetic-tender-campaign.md)
- [CI/CD pipeline identity, access control, and supply-chain security](cicd-pipeline-and-supply-chain.md)
