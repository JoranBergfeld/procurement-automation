# CI and SQL identity separation assumptions

**Status:** Conditional; unverified in a live promotion.

## Assumptions

- **Scope of "deployment and release identity".** This means each
  `id-procurement-<env>-release` identity and the legacy
  `id-procurement-<abbr>-deployment` identity, which the templates no longer
  create and the owner removes. The data custodian is a separate, owner-gated
  identity that necessarily has SQL reach. Validation owner: repository owner;
  trigger: ratification of the decision.
- **Officer API use is not SQL access.** Calling the application through the
  harness key or sign-in is application access, governed by the application's
  rules and audit. Validation owner: repository owner; trigger: ratification.
- **Cross-group placement.** A Container App or job can live in a different
  resource group from its Container Apps environment and subnet, given
  `join/action` on them. This is inferred from the ARM model and has not been
  observed. If it is false, the data provision fails at the app or job.
  Validation owner: system administrator; trigger: first gated data promotion.
- **Role sufficiency.** The release, data custodian and link roles, together
  with the ABAC-constrained grants, are sufficient for their stages. This is
  inferred from the templates, not observed. If a role is short, promotion
  stops on a denied action; add only that action, and keep the proof test
  green. Validation owner: system administrator; trigger: first gated promotion.
- **Stable grant names.** The runtime grants module recreates the runtime's
  Key Vault and Application Insights assignments with the same deterministic
  names as before. If existing names differ, the cutover meets
  `RoleAssignmentExists`; remove the old assignment first (#192).
- **Data group naming.** Each data group is named `<release group>-data` and
  the template refuses any other. A new environment needs the role assignable
  scopes extended.
- **Environment approval as the control.** Required reviewers on `<env>-data`
  are an adequate gate for synthetic data until PIM is considered. Validation
  owner: repository owner; trigger: ratification or a move beyond synthetic
  data.
- **SQL administrator group and bootstrap grant.** An owner can provide a
  dedicated Entra group with PIM-controlled membership and grant the bootstrap
  identity database owner once. If not, bootstrap stops. Validation owner:
  system administrator; trigger: before the first approved cutover.
- **Bootstrap rights after failover.** The bootstrap identity's database-owner
  membership permits the existing bootstrap SQL, and the runtime and migration
  grants survive failover. Validation owner: system administrator; trigger:
  approved promotion and failover test.

- **Health probe placement.** The data custodian can deploy the probe next to
  the app with the release journey identity for image pull, through the link
  role's identity-assignment right. *Inference*, unverified until the first
  data-scope promotion. Owner: repository owner; trigger: #192 cutover.
- **Retention identity placement.** The opt-in retention identity
  (`id-retention`) and its scheduled job are created only by the data
  template, and only when `caseRetentionSchedule` is set (#202). *Evidence*:
  the boundary tests assert this on the compiled templates and fail if the
  release template sets `RETENTION_CLIENT_ID`. *Inference*: no environment
  enables it yet, so its live SQL grants are unverified. Owner: #202
  implementers; trigger: the first environment that sets the schedule.

### Rollout flag

- **Skipped modules are not evaluated.** ARM skips a nested deployment whose
  condition is false. It checks no permissions for it and evaluates none of its
  parameters or `fail()` calls. So `enabled` never checks the release role
  against `single-stage/` SQL resources, and `disabled` never trips
  `release.bicep`'s guards. *Inference* from the ARM conditional-deployment
  model; not observed. Owner: system administrator; trigger: first promotion
  in each mode.
- **Conditional outputs.** The dispatcher's `if`/ternary outputs read only the
  module that ran. *Inference*; ARM evaluates the branches lazily. If false,
  azd provisioning fails on output evaluation. Owner: system administrator;
  trigger: first promotion in each mode.
- **Unchanged resources in `disabled`.** Wrapping the frozen template in a
  module changes only the deployment hierarchy names (`procurement-<env>-<phase>`
  now has a nested `singleStage` deployment). Resource names and IDs are
  identical; `resource-naming.test.mjs` checks every adopted name through the
  dispatcher. *Not observed*: no what-if has been run against a live
  environment. Owner: system administrator; trigger: first `disabled`
  promotion after merge, or a read-only what-if before it.
- **Template size.** The compiled dispatcher embeds both templates, about
  1.6 MB compacted, below ARM's 4 MB limit. Further growth of either copy
  reduces this margin.
- **Skipped data job.** A job skipped by its `if` in the reusable
  `promote-environment.yml` does not fail the calling stage, so later stages
  still run in `disabled` mode. *Inference* from GitHub Actions semantics; not
  observed in a dispatch. Owner: repository owner; trigger: first dispatch
  after merge.
- **Frozen copy drift.** No change that an un-cut-over environment needs will
  land in `release.bicep` without being mirrored into `single-stage/`.
  *Assumption* about contributor discipline; nothing enforces it. Owner:
  repository owner; trigger: any infrastructure change before #192 completes.

## Evidence and sources

**Evidence:**
- The proof test checks the roles, the snapshot of the delegable built-in
  roles (read from the Sandbox subscription) and the compiled templates.
- The bootstrap creates SQL users only for the runtime and migration
  identities.

**Inference:** live RBAC behaviour, cross-group placement and role
sufficiency.

See [the decision](../decisions/ci-sql-identity-separation.md),
[#158](https://github.com/JoranBergfeld/procurement-automation/issues/158) and
[#192](https://github.com/JoranBergfeld/procurement-automation/issues/192).