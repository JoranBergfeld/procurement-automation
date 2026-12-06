# Ledger retention and case isolation

**Status:** Delegated implementation decision for [#202](https://github.com/JoranBergfeld/procurement-automation/issues/202), pending owner ratification. Not legal approval or permission to process real data.

The case-scoped synthetic store, additive migration v3 and an opt-in `azure-sql-case-ledger` server storage mode are implemented. In that mode each registered tender workspace is its own encrypted case partition, and the remaining officer workspace is the `shared-synthetic` partition. The `migrate-to-case-ledger` command copies a synthetic legacy image into partitions using the existing tender registry as the ownership map; it does not guess cases from table names or fixture references. This is a synthetic-only cutover path, not a production cutover.

## Context and decision

Append-only Ledger rows cannot be deleted to implement retention. Store encrypted content and integrity hashes in Ledger, and deletable data keys outside Ledger. Scope keys to a case and record type; use independently expiring key generations so deleting an older record's key does not destroy newer records of the same type. Authenticate the partition, record identity and type with the ciphertext.

Every replicated row must carry its case partition. SQL Row-Level Security must filter and block access using the connection's `SESSION_CONTEXT`; application-selected identifiers alone are not authorization. A scoped database operation must set and clear the context on the same checked-out connection. Missing context must deny access.

Do not keep decrypted content or keys in process-wide replica caches. The scoped path uses an in-memory SQLite cache rebuilt from primary rows and keys before each operation and closed after every operation. Key buffers are zeroed after use. A changed key set rejects an in-flight result and is checked again atomically with a write. Primary-only key reads refuse a geo-secondary that may still have deleted keys; backup/failover qualification remains open.

Use a separate `procurement_retention` role with key deletion and expiry-column read permissions, not general payload/key read permission. Runtime keys are inserted with the ciphertext in one transaction; runtime key updates/deletion are denied after administrative bootstrap. Bootstrap must be rerun after v3 to establish these intended grants. The migration identity needs function creation and database-level security-policy alteration in addition to its v2 grants. Binding the schema-bound policy also needs `REFERENCES` on the new tables and `SELECT`/`REFERENCES` on the predicate functions. Bootstrap grants `REFERENCES` on the `procurement` schema, denied on the checkpoint and migration ledger. The predicate functions live in `procurement_security`, a schema bootstrap creates owned by the migration identity, so the migration needs no `SELECT` on case data. Bootstrap must therefore also run before v3; the first test promotion failed with SQL error 229 because it lacked `REFERENCES`. This change does not deploy or grant live access.

Retention periods and their triggering events remain conditional assumptions in [records and retention](../assumptions/records-and-retention.md). Unknown schedules must not silently become a universal deletion period. Holds and unresolved triggers prevent expiry; legal review does not block synthetic implementation but remains a real-use prerequisite.

## Consequences and acceptance gaps

Crypto-shredding preserves the Ledger history, not readable content. Metadata and hashes remain retained; this is not a legal determination that all personal data has been erased. Deleting live SQL keys alone does not prove their disappearance from backups, exports or a lagging geo-secondary. Recovery procedures must not reintroduce deleted keys; backup/key custody and independently verified deletion remain release gates.

Keep real-data mode refused. Neither this decision nor synthetic tests satisfy case-scoped Entra roles in #146, live SQL Ledger verification, qualified isolation or approved retention.

## Observed evidence and remaining work

`case-workspaces.test.mjs` covers the server routing, cross-tender denial, idempotent legacy migration, image-mode refusal of migrated markers and opt-in synthetic expiry. `case-ledger.test.mjs` covers the secondary/backup erasure report. TDD store/domain tests also cover ciphertext recovery, expiry, independent same-type generations, stale resurrection denial and revocation of an in-flight read. A disposable SQL Server 2022 database exercised actual RLS filters/block predicates, ciphertext in current/history rows, a restricted retention login, key deletion and native Ledger verification after shredding. The generated digest is **not independent**; no live Azure SQL deployment, managed-identity grant probe, qualified external digest or deletion of backup/geo-secondary keys was observed.

Native Ledger verification still passes after deleting non-ledger keys. This is internal integrity evidence, not certification or legal acceptance.

### Routing, migration and erasure reporting

- **Trusted routing.** In `azure-sql-case-ledger` mode the server routes `/campaign/tenders/{id}/…` only to tenders registered by the campaign operator; the partition is chosen from that registry, not from a request field. Unregistered or cross-tender ids are refused. Image-mode servers refuse a migrated registry marker instead of reading it as an empty image.
- **Migration.** Migration requires `ALLOW_CASE_LEDGER_MIGRATION=true` and the synthetic-only guard. It verifies each legacy tender image digest, seeds one partition per tender, then seeds the shared partition with tender rows replaced by markers. It is idempotent: a seeded partition is reported as existing. Released tender ids are not reused because their partitions keep a head.
- **Erasure report.** The retention job reports expired keys remaining on the primary. It polls a configured geo-secondary (`AZURE_SQL_SECONDARY_SERVER`) until the expired keys are gone; with no secondary it reports `no-geo-secondary-configured` rather than a confirmation. It reports the declared point-in-time backup window (`SQL_BACKUP_RETENTION_DAYS`, 1–35, otherwise `unknown`). Long-term retention is reported as `must-be-disabled-unverified`. The job exits non-zero when erasure is unconfirmed or keys remain.
- **Synthetic expiry.** `CASE_LEDGER_SYNTHETIC_RETENTION_DAYS` is an explicit opt-in for tender partitions. It never applies to the shared partition.

### Known gaps

- The legacy checkpoint, the v2 workspace ledger and the migration source image remain append-only plaintext and cannot be shredded. This is tolerable only because the data is synthetic.
- After migration the legacy store is not fenced against writes; operators must stop image-mode servers or switch their mode.
- Releasing a tender deletes its registry marker, but a write that passed the marker check can still commit to the partition (a check-then-act race).
- If the shared commit fails after a partition is seeded, the partition is orphaned and its id cannot be reused.
- Superseded row versions keep live keys until their own expiry.
- Case-ledger mode has no geo-secondary write fence, so offer submission fails closed rather than claiming geo-confirmation.
- The Entra-authenticated server still uses only the shared partition; case-scoped Entra roles (#146) are not implemented.
- A tender partition is seeded with the full synthetic `initializeWorkspace` baseline (many unrelated synthetic cases and offers), as image-mode tenders were. Isolation means no writes from other partitions, not a partition holding only one case. Migration splits only registered tender workspaces. Officer cases in the shared workspace are not split into per-case partitions.
- Revoking access does not fence an in-flight write that already passed authorization, and does not shred keys.
- Backup erasure is bounded by a declared window, not observed. Long-term retention being disabled is not verified.
- Scheduled deployment of the job, authority retention/hold administration, backup/key custody, live Azure qualification and owner ratification remain open.

## Sources

- [#202](https://github.com/JoranBergfeld/procurement-automation/issues/202) is the canonical delegated direction and acceptance criteria.
- [System of record for real use](system-of-record-real-use.md), #153.
- [Procurement records and retention](../assumptions/records-and-retention.md).
