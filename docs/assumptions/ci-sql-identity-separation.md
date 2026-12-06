# CI and SQL identity separation assumptions

**Status:** Conditional; unverified in a live promotion.

## Assumptions

- An owner can provide a dedicated Entra security group with PIM-controlled
  just-in-time membership and connect to each private SQL primary to create
  the bootstrap database user. If not, bootstrap and promotion stop. Validation
  owner: system administrator; trigger: before the first approved cutover.
- The provider-scoped release role, together with the documented constrained
  RBAC and registry grants, is sufficient for both provision phases, job
  execution and evidence collection. This is an inference from the templates
  and workflow, not an observed successful deployment. If false, promotion
  stops; inspect the denied action before narrowly changing the role.
  Validation owner: system administrator; trigger: first gated promotion.
- The bootstrap identity's database-owner membership permits the existing
  bootstrap SQL, and runtime and migration grants remain sufficient after
  failover. If false, jobs fail or lose the intended separation. Validation
  owner: system administrator; trigger: approved promotion and failover test.

## Evidence and sources

The existing bootstrap creates contained users and grants their rights; the
compiled templates now pass a group to the SQL server and a separate identity
to that job. Neither observation verifies the live tenant's PIM, permissions,
or role propagation. See [the decision](../decisions/ci-sql-identity-separation.md)
and [#158](https://github.com/JoranBergfeld/procurement-automation/issues/158).
