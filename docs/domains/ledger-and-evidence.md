# Ledger and evidence storage

Synthetic mode only; [real mode](../../README.md#operating-modes) is under construction and refused at startup. Checkpoint storage is implemented; SQL Ledger replication and case-scoped retention are opt-in implementations, not a qualified real-data cutover.

## Why this domain

A buying entity needs an attributable audit record, not just the latest screen state.
An accepted action must survive a restart with the state, evidence and recorded outcome
that justified it. A recovered decision must not silently become usable without its evidence.

The [state and evidence specification](https://github.com/JoranBergfeld/procurement-automation/issues/57)
requires atomic state/event acceptance, protected evidence references and idempotent outcomes.
The [platform decision](https://github.com/JoranBergfeld/procurement-automation/issues/18)
sets the target SQL architecture; the
[event model](https://github.com/JoranBergfeld/procurement-automation/issues/15)
defines logical facts and provenance, not one mandatory physical table.
The current storage adapters are an incremental implementation toward that target,
not proof that every specified event or evidential control is implemented.

This domain owns persistence and integrity boundaries. Procurement authority belongs to
[identity, access and privacy](identity-access-privacy.md); the meaning and completeness of
an audit record belong to [transparency and audit](transparency-and-audit.md).
Storage must preserve those facts without claiming that a hash establishes lawful authority.

## What this domain really is

The product runs its domain operations against SQLite. Storage adapters make that database
local, persist its entire image in Azure SQL, or replicate changed rows into SQL Ledger tables.
They do not rewrite the procurement workflow as native relational SQL operations.

Four things called evidence must remain distinct:

| Boundary | What it holds | Current limit |
|---|---|---|
| Workspace state | Procurement rows, domain audit tables and offer evidence snapshots | The checkpoint stores the whole SQLite image in one row |
| SQL Ledger history | Numbered changes and versioned row content | Implemented behind a storage switch; external trusted digests remain unresolved |
| Case-scoped encrypted state | Ciphertext in Ledger, deletable keys outside Ledger | Separate opt-in path; existing global rows are not migrated or assigned cases |
| Campaign evidence | Exported synthetic files and model transcripts | Content-addressed OCI artifacts, not a write-once retention lock |

The deployed synthetic design described in the
[system-of-record decision](../decisions/system-of-record-real-use.md)
remains checkpoint-authoritative until an explicit import and configuration switch.
That delegated revision awaits owner ratification, live Ledger verification and an agreed-peak
load test. The newer [case isolation decision](../decisions/ledger-retention-and-isolation.md)
is also partial and pending owner ratification.

[Runtime guards](../../procurement-system/src/officer-workspace/runtime-guard.ts)
refuse `DATA_HANDLING_MODE=real-data`.
Neither local tests nor a synthetic Azure exercise grant permission to process real bids.
The planned separate immutable procurement-document store and independently anchored digest
destination are not supplied by the campaign registry.

## Flow

The request boundary buffers the response until the selected store finishes its operation.
Only actions that request secondary confirmation take the additional fence.
The diagram shows implemented checkpoint and global Ledger paths, not the separate case API.

```mermaid
flowchart TD
    Request["Workspace request"] --> Buffer["Buffer HTTP response"]
    Buffer --> Load["Load checkpoint or catch up Ledger cache"]
    Load --> Domain["Run SQLite domain operation"]
    Domain --> Mode{"Selected store"}
    Mode -->|Checkpoint| Image["Commit full image with version check"]
    Mode -->|Ledger| Rows["Commit row changes and next chain head"]
    Image --> Fence{"Secondary confirmation requested"}
    Rows --> Fence
    Fence -->|No| Send["Release response"]
    Fence -->|Yes| Observe["Wait for copy sync and read secondary"]
    Observe -->|Confirmed| Outcome["Record outcome when required"]
    Observe -->|Timeout or failure| Withhold["Record failed outcome or withhold response"]
    Outcome --> Send
    Withhold --> Send
```

Case retention is a different path. It reconstructs only one partition and discards
decrypted state after each operation.

```mermaid
flowchart LR
    Scope["Validated case partition"] --> Primary["Read primary rows and keys"]
    Primary --> Decrypt["Decrypt into temporary memory database"]
    Decrypt --> Operation["Run domain operation"]
    Operation --> Check["Recheck live key set"]
    Check --> Encrypt["Encrypt changed row generations"]
    Encrypt --> Commit["Commit ciphertext and keys atomically"]
    Commit --> Discard["Close database and zero key buffers"]
    Expiry["Retention job"] --> Delete["Delete explicitly expired keys"]
    Delete --> Primary
```

## Technical architecture

| Component | Code and responsibility |
|---|---|
| Store contract | [workspace.ts](../../procurement-system/src/storage/workspace.ts): `run`, optional `commit`, optional secondary confirmation, and `close` |
| Runtime selection | [server.ts](../../procurement-system/src/officer-workspace/server.ts): `WORKSPACE_STORAGE=sqlite`, `azure-sql-checkpoint`, or `azure-sql-ledger` |
| SQLite setup | [initialize.ts](../../procurement-system/src/storage/initialize.ts): idempotent domain schemas and versioned synthetic seeds |
| Checkpoint | [checkpoint.ts](../../procurement-system/src/storage/checkpoint.ts) and [azure-sql.ts](../../procurement-system/src/storage/azure-sql.ts): temporary image, SHA-256 validation and SQL compare-and-exchange |
| Row replication | [ledger-store.ts](../../procurement-system/src/storage/ledger-store.ts), [changeset.ts](../../procurement-system/src/storage/changeset.ts), [azure-sql-ledger.ts](../../procurement-system/src/storage/azure-sql-ledger.ts): SQLite sessions, hash chain, snapshot reads and atomic SQL writes |
| Case storage | [case-ledger.ts](../../procurement-system/src/storage/case-ledger.ts), [azure-sql-case-ledger.ts](../../procurement-system/src/storage/azure-sql-case-ledger.ts), [case-ledger-schema.ts](../../procurement-system/src/storage/case-ledger-schema.ts): encryption, partition context and SQL Row-Level Security |
| Retention | [case-retention.ts](../../procurement-system/src/storage/case-retention.ts) computes conditional fixture expiry; [case-retention-job.ts](../../procurement-system/src/storage/case-retention-job.ts) invokes key deletion |
| HTTP durability | [http.ts](../../procurement-system/src/storage/http.ts): buffered answers, deferred outcome commits and secondary-gated release |
| Schema lifecycle | [bootstrap.ts](../../procurement-system/src/storage/bootstrap.ts), [migrations.ts](../../procurement-system/src/storage/migrations.ts), [command.ts](../../procurement-system/src/storage/command.ts): identities, checksummed migrations, probes and cutover commands |
| Integrity checks | [ledger.ts](../../procurement-system/src/storage/ledger.ts) verifies native Ledger; [evidence-consistency.ts](../../procurement-system/src/officer-workspace/evidence-consistency.ts) checks decision references against held snapshots |
| Exported artifacts | [evidence.ts](../../procurement-system/src/campaign/evidence.ts) and [oci.ts](../../procurement-system/src/campaign/oci.ts): local write-once files or OCI blob uploads, sealing and verified retrieval |

Migration 0 establishes `procurement.checkpoint` and `schema_migrations`; migration 1 adds the
authority flag. Migration 2 adds append-only `workspace_change` and updatable `workspace_row`
with a Ledger history table. Migration 3 adds equivalent case-partitioned tables plus the
ordinary, deletable `case_data_key` table and security predicates.
It rejects a Ledger-only database if that would make the key table undeletable.

The [datastore module](../../procurement-system/infrastructure/modules/datastore.bicep)
defines Basic-tier Azure SQL, local backup redundancy, Entra-only administration, disabled
public access, private endpoints and private DNS. With two regions it creates a manual
failover group; the read-write listener is the application endpoint.
[datastore-validation.bicep](../../procurement-system/infrastructure/datastore-validation.bicep)
adds isolated networks and runtime, migration and deployment identities.
Its default region parameters are Sweden Central and West Europe; deployed adoption overrides
and historical drills are not evidence that every environment uses those defaults.

[datastore-runner.bicep](../../procurement-system/infrastructure/datastore-runner.bicep)
defines a one-shot, managed-identity Container Instance in a delegated subnet.
Its command allowlist and environment remain checkpoint-oriented: having cutover commands in
TypeScript does not mean this template exposes or schedules them.
The [migration-before-revision decision](../decisions/migrate-before-revision.md)
explains deployment ordering; the command logs applied versions and waits for geo replication
where a secondary is configured. See [deployment and operations](deployment-and-operations.md)
for the release pipeline rather than treating a migration as a complete deployment.

[evidence-registry.bicep](../../procurement-system/infrastructure/evidence-registry.bicep)
defines a dedicated ACR with admin and anonymous access disabled but public networking enabled.
Journey identities receive `AcrPush`; release identities receive `AcrPull`; product runtime
identities receive neither. These are registry-wide roles, not per-case authorization.
The [campaign evidence decision](../decisions/campaign-evidence-store.md) explains the
storage-account policy workaround and the remaining retention and immutability gaps.
Campaign generation belongs to [scenario, oracle and campaigns](scenario-oracle-and-campaigns.md).

## Deep dives

### 1. One commit boundary, two global storage formats

The checkpoint adapter serializes operations within a process, loads and validates the stored
image, initializes it, runs the handler, closes SQLite and submits the new image.
SQL updates succeed only when the expected version and `format_version=1` match.
Both the adapter and SQL constraint cap the image at 16 MiB.
Even a read may write audit records, so its response waits for compare-and-exchange.
Cross-process conflicts are rejected; serialization is not a distributed lock.

Ledger mode keeps a disposable local cache and catches up before every operation.
A SQLite session identifies touched primary keys, including trigger-produced changes.
Values are tagged to preserve integers, blobs and nulls; row IDs hash table name and key.
Normal changes carry the final state of touched rows, with null content representing deletion.
A schema change carries ordered DDL, every live row and SQLite sequence values.
Restoration temporarily disables triggers and foreign-key enforcement so replication does not
repeat effects already recorded by the originating operation.

SQL commits the append-only change and updatable rows together while locking the authority row.
The next sequence and previous digest must match; two writers, even for unrelated cases,
can conflict. Failed or uncertain writes mark the cache for repair before reuse.
Read-only operations with no schema, row or sequence changes append nothing.
The [load harness](../../procurement-system/src/storage/ledger-load-test.ts) exercises mixed reads,
inserts and hot-row updates; the
[recorded load assumptions](../assumptions/system-of-record-ledger.md) explicitly do not establish
Azure capacity or an agreed production peak.

Import verifies the checkpoint hash, creates the genesis and changes authority to 2 in one
serializable transaction. Old checkpoint writers then fail closed.
`ALLOW_LEDGER_CUTOVER=true` is required by the command.
Export requires `ALLOW_LEDGER_ROLLBACK=true`, rebuilds an image under the 16 MiB ceiling and
switches back only if the Ledger head has not moved.
History remains: append-only tables cannot be emptied, so a second import into the same pair
of tables is refused.

[Tender workspaces](../../procurement-system/src/storage/tender-workspaces.ts) are gzip-compressed
SQLite images inside the root workspace. Their operations share the root commit and fence;
in Ledger mode each image still replicates as a whole blob row.
The stored image hash is metadata, not a new SQL partition or an independent security boundary.
The adapter limits the number of synthetic images to 40.
User-facing workspace behavior is documented in [workspace and portals](workspace-and-portals.md).

### 2. Crypto-shredding without deleting Ledger history

The case adapter encrypts the complete row, including its primary-key values, using AES-256-GCM.
Authenticated additional data binds case, record type, row ID and key ID.
Each changed row generation gets a random key; ciphertext remains in Ledger while keys live
in `case_data_key`. Removing an old key need not remove a newer same-type record.
Record type here is the replicated table name; it is not automatically a legal records class.

SQL sets `SESSION_CONTEXT` on the connection executing the scoped transaction and clears it
before commit or after rollback. Filter and block predicates enforce the partition on current
rows, history and keys. Missing context denies ordinary scoped access; a failed request drops
the pool rather than returning a potentially scoped connection.
Reads require the writable primary, avoiding keys that may survive on a lagging secondary.
Trusted case selection still needs application authorization; setting a context is not proof
that its caller may access that case.

Every operation rebuilds a memory-only SQLite view, validates the live key set, and closes the
view afterward. Writes recheck that set atomically with insertion of ciphertext and new keys.
Deleted keys omit the corresponding rows from the restored projection; an in-flight operation
whose key set changed is rejected. Key buffers are zeroed after use.

The dedicated retention role can delete keys and read expiry, not read secrets.
Bootstrap must run again after migration 3 to apply the runtime key-update/delete denials and
retention grants. The retention entry point is synthetic-only and refuses `NODE_ENV=production`.
No scheduled job deployment or production HTTP routing to this adapter is implemented here.

The [records and retention assumptions](../assumptions/records-and-retention.md) remain conditional
and pending owner ratification. Fixture minimums are six calendar months for covered AI logs
and 36 months after an explicitly supplied award for procurement documents.
Unknown types, unknown triggers and held records do not acquire automatic expiry.
The default case retention callback expires nothing.
Live key deletion leaves hashes, metadata, backups and potentially geo-secondary keys;
it is not a legal erasure determination or a qualified recovery procedure.

### 3. Integrity evidence is not recovery or legal assurance

The application chain hashes ordered row representations and links changes by sequence.
`verifyLedgerChain` recomputes links and change digests, but does not reconstruct each historical
row set to recompute its `rows_sha256`.
Native verification instead checks SQL Ledger blocks using configured digest storage when
available, or a digest generated from the same database when no destination is configured.
The latter explicitly reports `independent_digest=false`.
The deployment probe reports `not-provisioned` or `failed` with a cause instead of silently
calling an absent or broken Ledger verified.

The secondary fence waits through `sp_wait_for_database_copy_sync`, then reads the current
secondary's checkpoint version/hash or Ledger head. An equal version requires the same hash;
a later version is treated as having included the earlier commit.
An unavailable, lagging or timed-out secondary cannot confirm.
HTTP continuations can persist the actual failed outcome; gated responses can be replaced by
503 before the answer is recorded and released.
The offer-specific policy belongs to [offers, review and award](offers-review-award.md).

The recovery consistency sweep examines accepted submitted offer versions, completed reviews
and officer assessments. It checks referenced snapshot presence and SHA-256 content, lists
missing or altered evidence, and repairs nothing.
It explicitly excludes Ledger digests, other stores and nested tender workspace images.
[Regional failover research](../research/regional-failover-evidence-consistency.md) records limited
planned synthetic drills, not forced-failover guarantees or legal acceptance.

OCI `put` rejects duplicate paths in an evidence set; `seal` checks that the tag does not exist,
then uploads a manifest whose digest fixes its layers.
Retrieval checks the requested manifest digest when supplied and every file's content digest.
These client checks do not make the tag check/upload atomic or prevent an administrator from
deleting artifacts. The registry has no enforced retention schedule.
Local directory evidence uses exclusive file creation and labels its protection as convention,
not independent custody.

The [digest RPO research](../research/ledger-digest-rpo.md) keeps the provisional 15-minute
digest target unverified; it does not derive an end-to-end guarantee from storage SLAs.
[HorizonDB research](../research/horizondb-azure-fit.md) likewise provides no basis to claim it
is a drop-in Ledger or regional-recovery replacement.
[Store tests](../../procurement-system/tests/end-to-end/ledger-store.test.mjs),
[SQL integration tests](../../procurement-system/tests/end-to-end/ledger-sql.test.mjs),
[case isolation tests](../../procurement-system/tests/end-to-end/case-ledger-sql.test.mjs) and
[consistency tests](../../procurement-system/tests/end-to-end/evidence-consistency.test.mjs)
exercise specific synthetic boundaries. SQL integration tests skip without a configured server;
their existence alone proves neither a live run nor production qualification.
