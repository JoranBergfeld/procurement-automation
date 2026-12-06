# Schema migration before the application revision

**Status:** Synthetic implementation decision, 2026-12-05, made under delegated
authority for [#86](https://github.com/JoranBergfeld/procurement-automation/issues/86).
Covered by deployment tests and a Bicep build only; no promotion has run it live,
including the first provision of an empty environment.

## Context

DEPLOY-001 (check `migration-is-primary-only-before-deployment`) expects
`deployment.migration.evidence.replication_wait_completed_before_deploy: true`:
every applied migration has completed its replication wait before the active
release's revision was created, and a release needing no new migration says so.

Until this decision one `azd provision` created the new revision first and the
migration job ran afterwards, so the selector could never be honestly true. The
collector also accepted any successful `schema-migration` ledger row for the
active image, although that row only names a job and an execution.

## Decision

1. **Two provision phases per stage.** Bicep has
   `deploymentPhase` (`datastore` | `application`, default `application`), set
   by azd from `PROCUREMENT_DEPLOYMENT_PHASE`. The `datastore` phase deploys
   everything except the regional application and its journey job: network,
   SQL, Container Apps environment, vault, identities and the SQL jobs, all with
   the new digest. ARM incremental mode leaves the running application untouched.
2. **Order.** Attestation verification, datastore provision, SQL bootstrap,
   migration (with `sp_wait_for_database_copy_sync` where a geo-secondary
   exists), application provision, permission probes, private journey. Both
   provisions use the same attested digest; each `provision` ledger row records
   its `phase` and the `release_image` azd reports, and a mismatch stops the
   stage. A failed or timed-out bootstrap or migration stops the stage before
   any new revision exists.
3. **No new grants.** The release identity uses the same `azd provision` and
   job-start rights; the migration and probe jobs keep their own identities.
4. **The migrate job states what it did.** Each successful run logs one
   `schema-migration` statement: image, applied versions, completion time and
   replication (`geo-secondary` with server and confirmation time, or
   `single-region`). The collector reads it per migrate-job execution from Log
   Analytics (30 days), matched by the execution's replica name.
5. **Evidence rule.** Per environment, the active release's successful ledger
   step before its first revision must name an execution that ran the active
   image, ended before that revision and logged a statement from the same
   image. Those statements' applied versions must equal exactly the migrations
   the database attributes to the active image. With a geo-secondary, the wait
   must be confirmed before the revision and every migration row confirmed
   before it.
6. **Single-region `test`.** It has no secondary, so no wait is required: its
   statement must say `single-region`, the observed environment must have one
   region and no geo partners, and its ledger rows remain unconfirmed. This is
   reversible: if DEPLOY-001 is read as requiring a secondary in every stage,
   `test` stays false until it gets one.

## Alternatives rejected

- **Trust the ledger row alone.** It names a job and execution, not what that
  execution applied or waited for.
- **Separate migration template or job outside Bicep.** Duplicates the job
  definitions and identities that Bicep already owns.
- **Mark single-region `test` false permanently.** Makes the selector
  unreachable for a topology the specification chose.

## Consequences and gaps

- Each stage runs two `azd provision` calls, so it takes longer.
- Between the phases the old revision runs against the new schema. Migrations
  are additive, so it stays compatible; a non-additive migration would need a
  separate expand/contract plan.
- Executions from before this change logged no statement, so the selector stays
  false until a new promotion.
- The statement is produced by the system under test; it is not independent
  evidence.

## Sources

- [#86 Attested synthetic promotion](https://github.com/JoranBergfeld/procurement-automation/issues/86)
- `oracle/contracts/DEPLOY-001.json`, `oracle/contracts/DEPLOY-79.md`
- [`sp_wait_for_database_copy_sync`](https://learn.microsoft.com/en-us/sql/relational-databases/system-stored-procedures/sp-wait-for-database-copy-sync-transact-sql)
- `procurement-system/README.md` (`deploy:promote`, known gaps, storage jobs)
