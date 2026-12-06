# Ledger retention and case isolation

**Status:** Delegated implementation decision for [#202](https://github.com/JoranBergfeld/procurement-automation/issues/202), pending owner ratification. Owner and legal ratification is optional per #192 and is not an engineering acceptance gate; this record is not legal approval or permission to process real data.

The case-scoped synthetic store, additive migration v3 and an opt-in `azure-sql-case-ledger` server storage mode are implemented. In that mode each registered tender workspace is its own encrypted case partition, and the remaining officer workspace is the `shared-synthetic` partition. The `migrate-to-case-ledger` command copies a synthetic legacy image into partitions using the existing tender registry as the ownership map; it does not guess cases from table names or fixture references. This is a synthetic-only cutover path, not a production cutover.

## Context and decision

Append-only Ledger rows cannot be deleted to implement retention. Store encrypted content and integrity hashes in Ledger, and deletable data keys outside Ledger. Scope keys to a case and record type; use independently expiring key generations so deleting an older record's key does not destroy newer records of the same type. Authenticate the partition, record identity and type with the ciphertext.

Every replicated row must carry its case partition. SQL Row-Level Security must filter and block access using the connection's `SESSION_CONTEXT`; application-selected identifiers alone are not authorization. A scoped database operation must set and clear the context on the same checked-out connection. Missing context must deny access.

Do not keep decrypted content or keys in process-wide replica caches. The scoped path uses an in-memory SQLite cache rebuilt from primary rows and keys before each operation and closed after every operation. Key buffers are zeroed after use. A changed key set rejects an in-flight result and is checked again atomically with a write. Primary-only key reads refuse a geo-secondary that may still have deleted keys; backup/failover qualification remains open.

Use a separate `procurement_retention` role with key deletion and expiry-column read permissions, not general payload/key read permission. Runtime keys are inserted with the ciphertext in one transaction; runtime key updates/deletion are denied after administrative bootstrap. Bootstrap must be rerun after v3 to establish these intended grants; promotion reruns it after every migration (the `storage-grants` step). The migration identity needs function creation and database-level security-policy alteration in addition to its v2 grants. Binding the schema-bound policy also needs `REFERENCES` on the new tables and `SELECT`/`REFERENCES` on the predicate functions. Bootstrap grants `REFERENCES` on the `procurement` schema, denied on the checkpoint and migration ledger. The predicate functions live in `procurement_security`, a schema bootstrap creates owned by the migration identity, so the migration needs no `SELECT` on case data. Bootstrap must therefore also run before v3, or binding fails with SQL error 229. Bootstrap is safe to rerun: every grant, role and user statement is idempotent, including the retention job's role membership. No environment's live access is granted by this decision.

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
- **Synthetic expiry.** `CASE_LEDGER_SYNTHETIC_RETENTION_DAYS` is an explicit opt-in for tender and case partitions. It never applies to the shared partition.

### Case partitions (pending ratification)

- **One partition per case.** A case can live in its own `case_<reference>` partition. References must match `^[A-Z0-9-]{1,80}$`, so seeded references such as `SYN-LIMIT-001` qualify and lowercase legacy references such as `case-cedar-41` are refused.
- **Authoritative map.** The shared `case_partition_map` table records `case_reference → partition_id`, its status (`active` or `released`), and two lists: the shared authorization tables still holding the case, and any `unassigned_tables`. The shared `cases` row stays as a content-free stub (`need = case-ledger-partition`), so the organisation and account-grant lookups and foreign keys still resolve. `src/storage/case-partitions.ts` is the routing API for case-scoped handlers (`partitionOf`, `create`, `store`, `release`, `listCasePartitions`).
- **Legacy split.** `CASE_LEDGER_SPLIT_CASES` (comma-separated) splits named cases during `migrate-to-case-ledger`, and only before the shared partition is first seeded. A later request is refused rather than half-done. The split moves the `cases` row, every row keyed by that reference in a `case_reference`, `case_id` or `tender_id` column, and their foreign-key descendants (composite keys included, plus the undeclared relationships in `UNDECLARED_FOREIGN_KEYS`) to a fixpoint. Append-only rows such as evidence delivery events are moved with their parent, not erased: their hash chain is per request and travels intact, and shared keeps its delete triggers. Both sides then pass `PRAGMA foreign_key_check`. Authorization tables (`auth_case_owners`, `auth_case_assignments`, `access_assignments`, `access_case_resources`, `access_events`, `negotiation_case_access`, `offer_supplier_memberships`) stay shared. Any other text column still mentioning the reference, or holding a moved row's UUID primary key, marks the case `unassigned`, so it is not routable.
- **Minimal seed.** `initializeWorkspace(db, { fixtures: false })` persists seed suppression without marking fixtures as applied. New case partitions and split targets therefore hold no synthetic cases, tenders, offers, memberships or people, even if reopened with a synthetic profile. Already seeded workspaces cannot be reclassified as minimal. Previously created unclassified minimal partitions that marked skipped versions need explicit review before migration. Escalation and transparency fixtures seed once through versioned `seedOnce` entries, so reopening shared does not back-fill a moved case. See the [fixture boundary decision](fixture-seed-boundary.md).
- **Fail closed.** `store` re-reads the map for every operation and throws `UnknownCasePartition` (unmapped or released) or `IncompleteCasePartition` (unassigned tables). `create` returns `unsplit-case` for a case that already has shared content, instead of creating an empty partition for it. The shared server answers `409 case-partition-not-routed` for any request naming a partitioned case, until a route is integrated with that partition.

### Mandatory partitions, recoverable creation and authorisation shredding (pending ratification)

- **Mandatory partitions.** `requireCasePartitions` (or `CASE_LEDGER_REQUIRE_PARTITIONS=true` during `migrate-to-case-ledger`) irreversibly records `case_partition_policy`. Shared then accepts only content-free `cases` stubs, so every new case must get a partition. The officer `/cases` POST answers `409` instead of creating a shared case.
- **Storage guards.** Once a case is mapped, SQLite triggers in shared abort inserts and updates of its rows in every case-keyed table (`case-partition-not-routed`), whoever writes them. That includes inference-journal recovery and the X-Road adapter, which receive only the shared store and therefore fail closed rather than routing. For each relationship in `UNDECLARED_FOREIGN_KEYS`, every workspace (shared and partitions) aborts an insert or update of the child whose parent row is not in that same workspace (`undeclared-parent-missing`). Shared therefore refuses recipients or evidence events for a clarification or request that moved to a partition, while unsplit and in-partition writes proceed. The shared server also refuses `400` or `409` for a mapped case that appears only in a form, JSON (including escaped) or multipart body.
- **Reference data.** `system_limit_policies` is snapshot-copied into each new or split partition, because case limits name policies by text. Later changes in shared do not propagate.
- **Recoverable creation.** `create(root, reference, actor, content?)` seeds the partition before the shared map commits. A retry after a lost map commit resumes registration instead of orphaning the partition. Optional `content` is written in the seed. Before the map is published, it is checked with `verify` against the still-unmapped partition, rewritten once if needed, and otherwise refused with `case-partition-content-unverified`.
- **Authorisation shredding.** `shredCaseAuthorization(shared, partitions, reference)` requires a released case. In one shared commit it deletes the case's rows from every shared authorisation table and records their ledger row ids in `case_authorization_shred`. It then asks the backend to mark every key that encrypted any version of those rows, including their history and the deletion tombstones. The retention job deletes marked keys with expired ones. A retry finds keys that a lost request left behind. Both backends implement the request.
- **SQL key-shred requests (migration v5).** `procurement.case_key_shred(case_id, key_id)` records keys marked for deletion. It is under the same case RLS policy (filter and after-insert/update block predicates), so the runtime can request shredding only for its current case. The runtime is denied `UPDATE` and `DELETE` on it, so a request cannot be withdrawn. `requestShred` is idempotent and returns the number of requested keys still held; callers may retry until it reports 0. The retention role reads only `key_id` from it and from `case_data_key`, and `retain` deletes keys that are expired or requested. Bootstrap must be rerun after v5 to apply these grants; promotion does so in the `storage-grants` step, before the application revision, in both identity-split modes.
- **Scheduled retention (opt-in).** Setting `caseRetentionSchedule` (a five-field cron) on the data scope deploys the `id-retention` identity and a scheduled `sql-retention` job running `case-retention-job.ts` with synthetic-only settings. The retention client ID reaches only the bootstrap job, which creates its `procurement_retention` user. Empty (the default) deploys neither. No environment enables it yet.

### Shared-table inventory after a case is split and its authorisation shredded

| Remains in shared | Content | Shreddable |
|---|---|---|
| `cases` stub | reference, creator, created time | No (needed by foreign keys and lookups) |
| `case_partition_map` | reference, partition id, status, actor and times | No |
| `case_authorization_shred` | reference and row-id hashes | No |
| Authorisation tables | none for that case after shredding | Keys requested |
| `system_limit_policies`, other non-case tables | not case-specific | Not applicable |

The shared partition itself has no retention schedule.

### Known gaps

- The SQL inference call journal (`procurement.inference_call_journal.entry_json`) stores `caseReference` in plaintext in an append-only table, outside case keys. Deleting a case's data keys alone therefore does not erase that case's journal content. Case retention is not complete until journal content is encrypted under per-call keys that case retention erases, each bound to a case and expiry and covered by case-scoped RLS. It is a retention gap to resolve before real use.
- Observed-effort and other application-level record cleanup inside case partitions is owned by the routed handlers (#203); the storage layer supplies the durable `shred`.
- The storage guards cover inserts and updates in tables with a case key column and in the listed undeclared children. They do not cover deletes. Declared foreign-key descendants without a case column rely on foreign-key enforcement in shared.
- A split follows undeclared relationships only when they are listed in `UNDECLARED_FOREIGN_KEYS` (`clarification_recipients.clarification_id → common_clarifications.id` and `evidence_delivery_events.request_id → evidence_delivery_requests.request_id`). Any other shared text column holding a moved row's UUID primary key marks the case unassigned. An undeclared reference to a non-UUID key is not detected.

- The legacy checkpoint, the v2 workspace ledger and the migration source image remain append-only plaintext and cannot be shredded. This is tolerable only because the data is synthetic.
- After migration the legacy store is not fenced against writes; operators must stop image-mode servers or switch their mode.
- Releasing a tender deletes its registry marker, but a write that passed the marker check can still commit to the partition (a check-then-act race).
- A tender partition whose shared registry commit fails stays orphaned and its id cannot be reused. Case partitions resume registration instead.
- Superseded row versions keep live keys until their own expiry.
- Case-ledger mode has no geo-secondary write fence, so offer submission fails closed rather than claiming geo-confirmation.
- The Entra-authenticated server still uses only the shared partition; case-scoped Entra roles (#146) are not implemented. No officer, supplier or review route is integrated with case partitions yet (#203), so none is claimed isolated.
- A tender partition is seeded with the full synthetic `initializeWorkspace` baseline (many unrelated synthetic cases and offers), as image-mode tenders were. Isolation means no writes from other partitions, not a partition holding only one case. Case partitions use the minimal seed instead.
- Cases not named in `CASE_LEDGER_SPLIT_CASES` stay in the shared workspace. Splitting after shared is seeded is not supported yet.
- Authorization tables stay shared plaintext, including `access_case_resources.private_content`, until the released case is shredded with `shredCaseAuthorization`. Releasing a case unroutes it at once, but access revocation is not atomic with an in-flight write.
- Offer action identity moving to `(tender_id, action_id)` (#203) is compatible if the new tables carry `tender_id` or declare foreign keys; otherwise they surface as `unassigned_tables` and the case stays unroutable.
- `case-partitions-sql.test.mjs` runs a legacy split, case creation, release, `shredCaseAuthorization`, retention and native Ledger verification on a disposable local SQL Server 2022. No live Azure SQL split was observed.
- Revoking access does not fence an in-flight write that already passed authorization, and does not shred keys.
- Backup erasure is bounded by a declared window, not observed. Long-term retention being disabled is not verified.
- Enabling the retention schedule in an environment, authority retention/hold administration, backup/key custody, and live Azure qualification remain open. Optional owner ratification (#192) is also outstanding.

## Sources

- [#202](https://github.com/JoranBergfeld/procurement-automation/issues/202) is the canonical delegated direction and acceptance criteria.
- [System of record for real use](system-of-record-real-use.md), #153.
- [Procurement records and retention](../assumptions/records-and-retention.md).
