# System of record for real use

**Status:** Delegated architecture decision for [#153](https://github.com/JoranBergfeld/procurement-automation/issues/153), pending owner ratification. The first revision (PR #170) chose a side-by-side Ledger database with relational projections. This revision replaces that target with append-only and updatable **ledger tables in the existing datastore**, as the coordinator directed on #153, and implements it behind a switch. Nothing is deployed or cut over. This record is not approval to process real procurement data.

## Context

The original Azure SQL adapter stores the complete SQLite workspace image in one `varbinary(max)` checkpoint row. Each request loads and rewrites that image. It is bounded to 16 MiB, serializes writes per process, cannot run more than one writer safely, and is not SQL Ledger.

The checkpoint was a deliberate prototype boundary: it reused the SQLite domain operations unchanged and kept each operation's state and audit changes in one replicated unit. Any replacement that rewrites every domain operation as relational SQL is a large, risky port. Individual ledger tables do not need a Ledger *database*, because `isLedgerOn` only forces every table to be a ledger table. Append-only and updatable ledger tables can be created in the existing database by an additive migration.

## Decision

1. **Keep the SQLite domain operations; replicate their row changes into SQL ledger tables.** Every replica keeps a disposable local SQLite cache. Each operation runs in a SQLite session; the resulting changeset names the rows it touched. The store commits those rows (and, for schema changes, the full schema and all rows) as one numbered change.
2. **Two tables, added by migration v2** (`procurement-system/src/storage/migrations.ts`):
   - `procurement.workspace_change`, an **append-only** ledger table. One row per change: `sequence`, `previous_sha256`, `sha256` over the previous hash and the rows' canonical hash, the row count and, for schema changes, the schema. It carries no row content. SQL Ledger rejects updates and deletes.
   - `procurement.workspace_row`, an **updatable** ledger table with system versioning. It holds the current content of each row, keyed by a hash of table and primary key, and the sequence that last wrote it. A new replica restores from it without replaying history, and catch-up reads the rows written after its head. Its history table and the ledger views keep every earlier version.
3. **Sequence writes globally.** A change commits only if its `sequence` is head + 1. Append takes `UPDLOCK, HOLDLOCK` on the checkpoint row, checks the head, inserts the change and upserts the rows in one transaction. A stale writer gets the existing `Checkpoint conflict` error, which the HTTP layer already retries; it then catches up from the ledger and re-runs the operation. Reads use `SNAPSHOT` isolation.
4. **One authority flag, in the existing checkpoint row.** `checkpoint.format_version` is 1 while the checkpoint is authoritative and 2 while the ledger is. Ledger reads and appends throw `51010` unless it is 2; the checkpoint adapter refuses to write once it is 2. Either store fails closed rather than diverging.
5. **Offer fence on the ledger head.** In ledger mode the offer fence and the runtime probe confirm that the geo-secondary holds the committed ledger head, using the same timeout and fail-closed semantics as the checkpoint fence ([offer geo-confirmation](offer-geo-confirmation.md)).
6. **Grants stay least-privilege.** Bootstrap grants the runtime `SELECT, INSERT, UPDATE` on the `procurement` schema (no `DELETE`) and `VIEW LEDGER CONTENT`; any user may generate a digest, and SQL Server 2022 rejects a `GENERATE LEDGER DIGEST` grant, which would have failed the whole bootstrap batch. It grants the migration identity `ENABLE LEDGER` and keeps it denied the checkpoint, so it cannot read workspace data. This overlaps the bootstrap work in draft PR #172 for [#158](https://github.com/JoranBergfeld/procurement-automation/issues/158); whichever merges second must reconcile the grants. The deployment identity still gets no SQL admin.
7. **Additive, job-run migration.** Migration v2 only creates tables and runs through the existing migrate job ([migrate before revision](migrate-before-revision.md)). The datastore Bicep does not change and no environment is recreated.
8. **Evidence and digests stay unresolved.** `verify-ledger` and `verify-ledger-chain` run against a generated digest. The runtime probe that every promotion already runs also verifies the database ledger as the runtime identity and reports it as `deployment.datastore.sql_ledger`, so live verification needs no new job, runner mode or Bicep change. It reports `not-provisioned` before migration v2 and `failed` with the cause, rather than failing the probe. The trusted digest destination remains [#29](https://github.com/JoranBergfeld/procurement-automation/issues/29); a generated digest is not independent tamper evidence.
9. **Real-data onboarding stays blocked** by [#154](https://github.com/JoranBergfeld/procurement-automation/issues/154), legal review and production qualification.

## Rollout plan

The data change is additive, but the cutover changes which store is authoritative, so it is gated:

1. **Promote migration v2** through the attested-promotion workflow (datastore, bootstrap, migrate, app, probes). The application stays on `WORKSPACE_STORAGE=azure-sql-checkpoint`; the new tables stay empty. The migration probe must show v2 applied by the migration identity, and `deployment.datastore.sql_ledger` must show `verified` for the environment. This step creates the two ledger tables permanently: they cannot be dropped back to ordinary tables or emptied.
2. **Owner approves the cutover window**, peak workload and thresholds, and the live load test below has passed.
3. **Stop writes** (scale the application to zero or close the workspace).
4. **Import**: run the storage job in `import-checkpoint` mode with `ALLOW_LEDGER_CUTOVER=true`. It verifies the checkpoint's SHA-256, writes every row of the image as change 1, and sets `format_version = 2` in one serializable transaction. Re-running it after the switch only reports the existing genesis; it refuses to import over non-empty ledger tables.
5. **Verify**: run `verify-ledger-chain`, `verify-ledger` and `verify-persistence`.
6. **Switch** the application to `WORKSPACE_STORAGE=azure-sql-ledger` through a promotion, then run the probes and the offer geo-confirmation journey.

**Rollback:** run `export-ledger-to-checkpoint` with `ALLOW_LEDGER_ROLLBACK=true`, then switch `WORKSPACE_STORAGE` back. Export rebuilds the SQLite image from the ledger, checks the 16 MiB limit, writes it to the checkpoint, and sets `format_version = 1` only if the head did not move. No ledger writes are lost. Because append-only rows cannot be deleted, the ledger tables keep their history, and **a second import into the same database is not possible**. A second cutover would need new tables or a new database; that is a one-way door for this pair of tables.

## Consequences and gaps

- Removes the 16 MiB ceiling for live state (only an export back to the checkpoint is bounded). Lets more than one replica write safely, and makes every change tamper-evident through SQL Ledger and the hash chain.
- **Write throughput is capped by global sequencing.** Any two concurrent writes conflict, even on different rows. Measured on SQL Server 2022 with four replicas, writes cap at roughly one per SQL round-trip; see the load results in the [assumption record](../assumptions/system-of-record-ledger.md). Per-entity optimistic checks would remove this cap and are the first mitigation if the agreed peak exceeds it.
- Replica caches are consistent as of their last catch-up; every operation catches up first.
- `verify-ledger-chain` checks the chain fields only. It does not recompute each change's `rows_sha256` against the versioned row history.
- Tender images replicate as whole blob rows.
- `offer-fence-check` and `geo-scenario-check` remain checkpoint-only exercises and fail closed after cutover.
- **No per-record retention.** Append-only ledger rows and the history of updatable ledger tables cannot be deleted, so record content stored in them can never be erased by record type as the retention schedule requires ([#154](https://github.com/JoranBergfeld/procurement-automation/issues/154)). The adopted follow-up is crypto-shredding: the ledger keeps ciphertext and hashes, per-record keys live in a deletable non-ledger table, and a retention job deletes expired keys and purges replica caches. Tracked in [#202](https://github.com/JoranBergfeld/procurement-automation/issues/202).
- **No case or tenant isolation boundary.** Every replica caches the whole workspace and the domain queries span all cases. The adopted follow-up is a partition key on every replicated row, Row-Level Security on `SESSION_CONTEXT`, and per-tenant caches, also in [#202](https://github.com/JoranBergfeld/procurement-automation/issues/202). Real-data cutover stays blocked on both.

## Evidence status

- **Verified locally:** unit and integration tests, including the full import, two-replica race, chain verification, `sys.sp_verify_database_ledger`, rejected update, export and restore against SQL Server 2022 in a container.
- **Verified locally with least privilege:** against SQL Server 2022 with SQL logins holding the bootstrap grants, the migration grants created both ledger tables, the runtime's update to the append-only table was rejected (error 37359), and the runtime probe reported `not-provisioned` before the migration, `failed` while snapshot isolation was off, and `verified` both on empty tables and after a runtime write. This is not the Entra-backed identities.
- **Not verified:** live Azure SQL in the test environment. The test server is private and reachable only from in-VNet jobs. The next coordinator-dispatched promotion from main applies migration v2 and its runtime probe records the result; read-only checks on 2026-12-06 showed the latest promotion predates migration v2.
- **Not run:** the agreed-peak load test. The peak is not agreed.

## Sources

- [#153 Blocker: the system of record can't carry real use](https://github.com/JoranBergfeld/procurement-automation/issues/153)
- [System of record: ledger tables assumptions](../assumptions/system-of-record-ledger.md)
- [Offer geo-confirmation](offer-geo-confirmation.md)
- [Schema migration before the application revision](migrate-before-revision.md)
- [SQL Ledger digest recovery within the 15-minute RPO](../research/ledger-digest-rpo.md)
- [#154 Real personal and bid data handling](https://github.com/JoranBergfeld/procurement-automation/issues/154)
- [#158 Reduce the CI deployment identity's access](https://github.com/JoranBergfeld/procurement-automation/issues/158)
- [Ledger overview](https://learn.microsoft.com/en-us/sql/relational-databases/security/ledger/ledger-overview)
- [Create and use append-only ledger tables](https://learn.microsoft.com/en-us/sql/relational-databases/security/ledger/ledger-how-to-append-only-ledger-tables)
- [Create and use updatable ledger tables](https://learn.microsoft.com/en-us/sql/relational-databases/security/ledger/ledger-how-to-updatable-ledger-tables)
- [Verify a Ledger database](https://learn.microsoft.com/en-us/sql/relational-databases/security/ledger/ledger-verify-database)
