# Ledger retention and case isolation

**Status:** Delegated implementation decision for [#202](https://github.com/JoranBergfeld/procurement-automation/issues/202), pending owner ratification. Not legal approval or permission to process real data.

The case-scoped synthetic API and additive migration v3 are implemented. The existing global checkpoint and v2 workspace ledger remain unchanged; their rows cannot safely be assigned cases by guessing from table names or fixture references. This is a partial implementation, not a production cutover.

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

TDD store/domain tests cover ciphertext recovery, expiry, independent same-type generations, stale resurrection denial and revocation of an in-flight read. A disposable SQL Server 2022 database exercised actual RLS filters/block predicates, ciphertext in current/history rows, a restricted retention login, key deletion and native Ledger verification after shredding. The generated digest is **not independent**; no live Azure SQL deployment, managed-identity grant probe, qualified external digest or deletion of backup/geo-secondary keys was observed.

Native Ledger verification still passes after deleting non-ledger keys. This is internal integrity evidence, not certification or legal acceptance. Trusted Entra case routing, a validated ownership map and migration for existing global rows, case-scoped offer geo-confirmation, scheduled deployment of the job, authority retention/hold administration, backup/key custody and owner ratification remain open. The new API is opt-in and does not route production HTTP requests.

## Sources

- [#202](https://github.com/JoranBergfeld/procurement-automation/issues/202) is the canonical delegated direction and acceptance criteria.
- [System of record for real use](system-of-record-real-use.md), #153.
- [Procurement records and retention](../assumptions/records-and-retention.md).
