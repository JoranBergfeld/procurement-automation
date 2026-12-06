# CI and SQL identity separation

**Status:** Synthetic implementation for [#158](https://github.com/JoranBergfeld/procurement-automation/issues/158). The scope split and the data custodian are delegated decisions, **pending owner ratification**. Live cutover is an owner item in [#192](https://github.com/JoranBergfeld/procurement-automation/issues/192). No live environment has been changed or verified.

## Context

The owner directed that the CI deployment identity not be SQL administrator
and that migrations run in jobs. The first implementation removed the direct
grant: SQL servers take an externally managed Entra administrator group, and a
separate bootstrap identity runs the bootstrap job. The release identity still
deployed SQL servers, the SQL-capable managed identities and the jobs that carry
them. Anyone with those rights can obtain SQL access indirectly. They can
replace the administrator, attach a SQL-capable identity to a workload they
control, or change and start a job that carries one. The owner asked that the
deployment and release identities have no SQL data-plane access, directly or
indirectly.

## Decision

Each synthetic environment is split into two resource groups. Each is deployed
by a different identity, and no role crosses into the other group's SQL reach.

| Scope | Template | Deployed by | Holds |
|---|---|---|---|
| Release `rg-procurement-<env>-synthetic` | `main.bicep` | `id-procurement-<env>-release`, GitHub environment `<env>` | Network, Container Apps environment, journey identity and jobs, the opt-in cost identity and collector job, vaults, monitoring |
| Data `rg-procurement-<env>-synthetic-data` | `data.bicep` | `id-procurement-<env>-data`, GitHub environment `<env>-data` with required reviewers | Azure SQL, the runtime, migration and bootstrap identities, the SQL jobs, the officer-workspace app and its health probe |

- The release role (`release-role.json`) is an explicit allowlist. It has no
  `Microsoft.Sql`, no Container Apps app writes, and no federated credential,
  exec, auth-token, secret-listing, Dapr or storage-mount operations. It has no
  Azure RBAC writes and no data actions. It can be assigned only to release
  groups. It keeps identity assignment and job write and start, which are safe
  only because the release group holds no SQL-capable identity.
- The release identity's RBAC Administrator grants stay ABAC-constrained to Key
  Vault Secrets User and Monitoring Metrics Publisher in its group, and to
  AcrPull on the registry. None of these roles has a SQL-reaching operation.
- The data custodian role (`data-custodian-role.json`) holds the SQL and
  workload rights. It can be assigned only to `-data` groups. Its link role
  (`data-custodian-link-role.json`) lets data-scope workloads join the release
  network and environment, deploy the runtime grants module, and start the
  release journey job. It cannot change release resources.
- Promotion runs in two jobs. The release job (`--stages release`) provisions
  the release scope and writes the ledger. The data job (`--stages data`)
  waits for the `<env>-data` approval. It then provisions the datastore phase,
  runs bootstrap and migration, provisions the application and runs the
  journey. Migration still precedes the application revision.
- `tests/end-to-end/sql-access-boundary.test.mjs` checks each direct and
  indirect path against the roles, the delegable built-in roles and the
  compiled templates. A change that reintroduces a path fails the build.

### Changes from merging main, pending owner ratification

Main added a health probe (#162), cost alerts (#156) and resource-group tags.
Fitting them into the split needed three further delegated decisions:

- **The health probe moves to the data scope.** It carries the runtime
  identity, which is a SQL user. In the release group the release role could
  change or start it, which is an indirect SQL path. It now deploys next to the
  officer-workspace app in `data.bicep`, and uses the release journey identity
  only to pull its image.
- **The link role gains `userAssignedIdentities/assign/action`** in the release
  group. The data custodian needs it to attach the journey identity to the
  probe. It reaches only the journey and cost identities, neither of which is a
  database user.
- **The release role gains `Microsoft.Resources/tags/write`** for main's
  release-identity and resource-group tags. Tags carry no data access. The cost
  identity stays in the release group. Enabling cost alerts needs the owner to
  add Cost Management Reader to the release identity's RBAC Administrator
  allowlist; that role is read-only cost data and the boundary test checks it
  holds no SQL-reaching operation.
- The opt-in retention user (#215) is created by the data scope's bootstrap job
  only when `RETENTION_CLIENT_ID` is set, which no release-scope template does.

## Alternatives considered

- **Narrow the single release role further.** This was rejected. A principal
  that deploys SQL-capable identities and the jobs that carry them can always
  use them.
- **PIM-activated custodian instead of an environment approval.** This is
  stronger, but it needs tenant PIM configuration and is out of scope for the
  pipeline. It remains an owner option. An environment approval with required
  reviewers is the minimum control assumed here.
- **Owner-run data deployments only.** This was rejected because it removes
  the gated, attested promotion for the data scope.

## Consequences and limits

- The data custodian necessarily has SQL reach. The boundary is the approval on
  the `<env>-data` environment and the custodian's own credential. It is not
  a property of the code. Protect that environment's reviewers and workflow
  changes.
- The release identity can still affect availability, networking and
  telemetry in its group. It can delete the Container Apps environment or
  network, change private DNS, or rotate the synthetic harness key. None of
  these yields a SQL token. SQL connections use TLS with certificate
  validation, so a DNS redirect cannot capture tokens. A new private endpoint
  to the server needs approval on the server, in the data scope.
- Use of the officer-workspace API through the harness key or Entra sign-in is
  application access under the application's rules. It is not SQL data-plane
  access.
- Live environments must be moved before this is effective; see #192. The
  role definitions and assignments, the data groups, the custodian identity,
  the `<env>-data` environment and removal of the legacy
  `id-procurement-<abbr>-deployment` identity are owner actions.
- No effective-permission probe, live promotion or attempted release
  connection has been run.

## Sources

- [#158](https://github.com/JoranBergfeld/procurement-automation/issues/158), [#192](https://github.com/JoranBergfeld/procurement-automation/issues/192)
- [Assumptions](../assumptions/ci-sql-identity-separation.md)
- [CI/CD pipeline identity decision](cicd-pipeline-and-supply-chain.md)
- [Schema migration before the application revision](migrate-before-revision.md)
- [#153 SQL system of record](https://github.com/JoranBergfeld/procurement-automation/issues/153)
- `procurement-system/README.md`, Azure bootstrap and owner cutover