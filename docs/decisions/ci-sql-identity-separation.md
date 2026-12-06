# CI and SQL identity separation

**Status:** Partial synthetic implementation for [#158](https://github.com/JoranBergfeld/procurement-automation/issues/158), pending owner ratification and live verification. It is not a production security boundary.

## Context and decision

The owner directed that the deployment identity not be SQL administrator and
that migrations run in jobs. The existing bootstrap job used the template
deployment identity as Entra SQL server administrator; the actual release
identity is a separate per-environment identity. Incremental deployments do
not remove old role assignments.

SQL servers now take an externally managed Entra administrator group. A
separate bootstrap managed identity runs the existing bootstrap job. The
owner must grant it `db_owner` on the database once through an activated
group member; bootstrap grants the existing runtime and migration permissions.
This keeps migration schema changes in the migration job and does not change
the system-of-record design, which belongs to #153. Bootstrap is powerful:
`db_owner` is needed for its user creation, permission grants and initial
schema; it is not a least-privilege result for that principal.

The template no longer grants the unused deployment identity Contributor,
RBAC Administrator or AcrPull. The operator bootstrap guide replaces the
release identity's Contributor with a provider-scoped custom role, and restricts
its RBAC delegation to the roles the environment actually assigns. Release
AcrPull stays because the workflow fetches OCI attestations from the registry.
The custom role is a proposed synthetic-environment role, not a measured
minimum. It has not been validated by a full promotion.

## Consequences and limits

- The owner must create the group, arrange PIM membership, configure the
  protected environment, grant the bootstrap database user, remove old
  assignments and inspect inherited permissions. The first promotion may stop
  after provisioning until the database grant exists.
- The release role can write SQL servers, managed identities and jobs. It
  may therefore replace the SQL administrator or indirectly use the bootstrap
  identity. No claim is made that a malicious release principal cannot obtain
  database access. Achieving that requires independently controlled resource
  provisioning and privileged-job execution, not just a role change.
- A successful promotion, effective-permissions probes, an attempted release
  connection, and independent review of the control-plane boundary remain
  outstanding. No Azure access, PIM configuration, or live promotion was
  changed or verified by this implementation.

## Sources

- [#158](https://github.com/JoranBergfeld/procurement-automation/issues/158)
- [CI/CD pipeline identity decision](cicd-pipeline-and-supply-chain.md)
- [Schema migration before the application revision](migrate-before-revision.md)
- [#153 SQL system of record](https://github.com/JoranBergfeld/procurement-automation/issues/153)
- `procurement-system/README.md`, Azure bootstrap and owner cutover
