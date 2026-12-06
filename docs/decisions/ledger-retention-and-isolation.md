# Ledger retention and case isolation

**Status:** Delegated implementation decision for [#202](https://github.com/JoranBergfeld/procurement-automation/issues/202), pending owner ratification. Not legal approval or permission to process real data.

## Context and decision

Append-only Ledger rows cannot be deleted to implement retention. Store encrypted content and integrity hashes in Ledger, and deletable data keys outside Ledger. Scope keys to a case and record type; use independently expiring key generations so deleting an older record's key does not destroy newer records of the same type. Authenticate the partition, record identity and type with the ciphertext.

Every replicated row must carry its case partition. SQL Row-Level Security must filter and block access using the connection's `SESSION_CONTEXT`; application-selected identifiers alone are not authorization. A scoped database operation must set and clear the context on the same checked-out connection. Missing context must deny access.

Do not keep decrypted content or keys in process-wide replica caches. Read current key availability before recovering content. A retention run must delete expired keys and remove cached representations; a replica that cannot establish current retention state must refuse recovery, including after failover.

Retention periods and their triggering events remain conditional assumptions in [records and retention](../assumptions/records-and-retention.md). Unknown schedules must not silently become a universal deletion period. Holds and unresolved triggers prevent expiry; legal review does not block synthetic implementation but remains a real-use prerequisite.

## Consequences and acceptance gaps

Crypto-shredding preserves the Ledger history, not readable content. Metadata and hashes remain retained; this is not a legal determination that all personal data has been erased. Deleting live SQL keys alone does not prove their disappearance from backups, exports or a lagging geo-secondary. Recovery procedures must not reintroduce deleted keys; backup/key custody and independently verified deletion remain release gates.

Keep real-data mode refused. Neither this decision nor synthetic tests satisfy case-scoped Entra roles in #146, live SQL Ledger verification, qualified isolation or approved retention.

## Sources

- [#202](https://github.com/JoranBergfeld/procurement-automation/issues/202) is the canonical delegated direction and acceptance criteria.
- [System of record for real use](system-of-record-real-use.md), #153.
- [Procurement records and retention](../assumptions/records-and-retention.md).
