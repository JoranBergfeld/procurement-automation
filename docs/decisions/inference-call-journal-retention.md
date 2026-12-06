# Inference call journal retention

**Status:** Implemented under delegation for [#202](https://github.com/JoranBergfeld/procurement-automation/issues/202) and [#152](https://github.com/JoranBergfeld/procurement-automation/issues/152) in [#236](https://github.com/JoranBergfeld/procurement-automation/pull/236), **pending owner ratification**. Synthetic and test evidence only. The SQL schema, grants, trigger and retention queries were exercised against a disposable local SQL Server 2022 container, not the deployed Azure SQL database. Nothing was deployed.

## Context

The [inference call ledger](inference-call-ledger.md) writes a durable journal entry before every model call, so a call survives a crashed or discarded operation. The journal table `procurement.inference_call_journal` is an append-only SQL ledger table and cannot be shredded. [#236](https://github.com/JoranBergfeld/procurement-automation/pull/236) therefore seals each entry under a per-call key in the mutable table `procurement.inference_call_key` (migration 6). Erasing that key makes the entry unreadable.

Erasing the key on reconciliation alone left three gaps:

- a key could outlive its case's shredding;
- a key could outlive its retention expiry;
- the reconciler could leave a key unerased indefinitely, for example while the app was stopped or the call was unrouted.

The [#202 decision record](ledger-retention-and-isolation.md) treats case retention as incomplete until journal keys meet three conditions:

1. Each key is bound to a case and an expiry.
2. Keys are under the same case row-level security as `case_data_key` and `case_key_shred`.
3. `runCaseRetention` erases keys for expired or released cases, in the same run as case keys, batched so neither side starves the other.

## Decision

- **Binding (condition 1).** Each key row stores the call's `case_reference` and an optional `expires_at`. The expiry is the synthetic case-partition schedule (`CASE_LEDGER_SYNTHETIC_RETENTION_DAYS`) measured from the call's start. Unset means no expiry, as for case partitions.
- **Metadata only.** Before sealing, an entry is projected onto a fixed allowlist of call metadata:
  - for a started call: call, run, case, agent and version, requested binding, start time and instance;
  - for an outcome: served model, integer token counts and completion time.

  Unknown fields are dropped. Strings over 256 characters and non-integer counts are rejected before anything is written. Prompts, answers and documents therefore cannot enter the journal, and tests enforce this.
- **Erasure.** Erasure sets `secret` and `case_reference` to NULL and `erased_at` to the erasure time. A CHECK constraint requires the three to change together. The trigger `TR_inference_call_key_erasure_final` rejects any update that would restore an erased row or change its `erased_at`, so erasure is final and the count of erased keys can only grow. SQLite deletes the key row and truncates its WAL.
- **Released or shredded cases (condition 3).** `shredCaseAuthorization` erases every journal key for the case **before** it requests the shred of the case's keys. If the journal erasure fails, the shred is refused. The reconciler also erases the keys of any call whose partition is released. Retention cannot do this itself, because the retention role cannot decrypt the shared workspace's partition map to find released cases. It instead confirms these erasures (see below).
- **Case fence.** `eraseCase` first adds a permanent fence for the case to `procurement.inference_call_case_fence`, then erases the case's keys, in one transaction. `begin` reads that fence under `UPDLOCK, HOLDLOCK` in the same transaction as its key and entry inserts, and refuses a fenced case. The key-range lock serialises the two for the same case. A `begin` that locks first commits before the erasure reads the keys, so its key is erased with the case. A `begin` that locks second waits for the erasure and is then refused, so its model call is never made. SQLite gets the same ordering from `BEGIN IMMEDIATE`. The fence stores a SHA-256 digest of the case reference, not the reference. The trigger `TR_inference_call_case_fence_final` (51028) and a runtime `DENY UPDATE, DELETE` make the fence permanent. A shredded case is final, so a fence is never lifted.
- **Fence isolation.** The fence is under row-level security keyed on a narrow session context, `journal_case_reference`, rather than on the runtime's schema-wide grants. `begin` and `eraseCase` set that key to the call's case reference inside their transaction and clear it afterwards. The policy `procurement.call_journal_fence_isolation` filters fence reads to the digest of the bound case, and a `BLOCK AFTER INSERT` predicate refuses a fence row for any other case. A runtime bound to case A therefore cannot list other cases' digests or fence case B. Cross-case denial is tested on SQL Server. Only the fence is covered: journal entries and keys are not yet under case RLS (condition 2, below). The runtime sets the context itself, so this guards against misrouting and bugs, not against a compromised runtime.
- **Expired keys (condition 3).** `runCaseRetention` runs two parts in the same run:
  - case retention (`backend.retain`);
  - journal key retention (`sqlRetainJournalKeys`), which erases due keys in batches of 5,000 until none remain.

  The two run independently: a failure of one does not stop the other, and either failure fails the run. The retention role has column-limited grants. It may `SELECT` only `call_id`, `expires_at` and `erased_at`, and `UPDATE` only `secret`, `case_reference` and `erased_at`. The runtime is denied `UPDATE` of `call_id`, `created_at` and `expires_at`, so it cannot postpone an expiry.
- **Replica confirmation.** As for case keys (see the [#202 record](ledger-retention-and-isolation.md)), the run polls the secondary until no due journal key remains readable there. It also snapshots the primary's count of erased keys and waits until the secondary's count reaches it. Because erasure is final, that count covers shred-time and reconciliation erasures as well as expiry. An erasure committed after the snapshot is confirmed by the next run. The report adds `journal_keys` and, when confirmation applies, the erased counts on each side. When a journal and a secondary are configured but either erased-key count is unavailable, the secondary is reported as `confirmed: false` (`journal-erased-key-counts-unavailable`) and the job exits non-zero. Shredded and reconciled keys carry no expiry, so the expiry count alone can never confirm them. The same run also binds the reader to the failover group's actual geo-secondary and fences shredded case keys against the primary's list of deleted keys; both are described in the #202 record.
- **Bounded reconciler.** The reconciler pages through open entries in call-ID order, 500 at a time. Unrouted entries never block newer entries from recovery or erasure.
- **Unmapped cases fail closed.** Once partitions are required, a call whose case has no partition is left `unrouted` rather than recovered into the shared workspace. The shared workspace has no retention schedule, so a recovered row there would not be shredded with the case. Before partitions are required, legacy behaviour is kept and the gap is documented in the [inference call ledger](inference-call-ledger.md).
- **Tender partitions are never recovered into the shared workspace.** In case-ledger mode a tender's partition store runs outside the shared store's serialisation but shares the process journal and its instance. The shared reconciler used to treat a same-instance call as settled because the shared store serialises operations. For a tender case that is not in the shared case map, it could write an `interrupted` copy into the shared workspace and erase the key while the call was still live in the tender store. That copy sits outside every retention boundary, and the live call's own outcome could later be lost. The reconciler now recovers an unmapped case into the shared workspace only when the caller asserts `sharedStoreHoldsUnmappedCases`. The server asserts it only outside case-ledger mode. Otherwise the call stays sealed and `unrouted`, and its key is neither copied nor erased. A regression keeps a live call open in a separate tender store and checks that no shared row is written and the key survives both before and after the call settles. This is fail-closed, not a recovery route. Settled or interrupted tender calls stay sealed until case shredding, key expiry or partition release erases them. The durable route needs each journal entry to carry its owning store or partition, so that the owning store confirms or recovers it. That is #203/#239 work, and the real-data gate does not stand in for it.
- **Condition 2 is not met. This is an open gap, not an accepted deviation.** In this PR, neither journal entries nor their keys are under case-scoped `SESSION_CONTEXT` row-level security, and the crash reconciler still reads open calls across all cases. #202 requires case or tenant partitioning with that row-level security. Neither an agent nor ratification of this record can stand in for the missing control. Metadata-only entries and erasure of `secret` together with `case_reference` reduce what is exposed, but they do not isolate cases.

  [#239](https://github.com/JoranBergfeld/procurement-automation/issues/239) closes the gap after #232 lands. It brings journal entries and keys under case isolation, adds case-scoped recovery, and keeps the retention role narrowly scoped. The case-binding seam is coordinated with #202 and #203. Until #239 meets the criterion, real-data mode stays refused: `runtime-guard.ts` rejects `real-data` unconditionally, and this PR does not change that.

## Alternatives considered

- **Erase on reconciliation only.** Rejected. The reconciler may be stopped, defer another instance's calls, or leave unrouted calls open indefinitely.
- **Erase released cases inside the retention job.** Not feasible without giving the retention role the partition map's key, which would widen its access.
- **Put journal entries and keys under case RLS in this PR.** Sequenced into #239 because it depends on the #232 case binding and a per-case reconciler. It is required before real data, not optional.
- **Delete key rows instead of nulling them.** Rejected for SQL. A monotonic erased count needs erased rows to remain, and the runtime has no `DELETE` grant.
- **Fence in #202's case state (`case_key_shred`) instead of a journal table.** Not chosen now. That state is under case row-level security that the journal does not yet carry, and the shred is requested after the journal erasure. #239 can move the fence onto the shared case-state seam once journal access is case-scoped.
- **Keep the case reference in the fence, as the case stub does.** Rejected. A digest is enough to match a `begin`. Case references are low-entropy, so the digest is weak pseudonymisation, not anonymisation. It is no more revealing than the case stub and partition map entry that already outlive a shred.

## Consequences and residual gaps

- The owner must rerun bootstrap after migration 6 so the retention role receives its journal-key grants. Promotion reruns bootstrap after migrations, and the rerun is idempotent. Until then, journal key retention fails and so does the retention run.
- With `CASE_LEDGER_SYNTHETIC_RETENTION_DAYS` unset, keys never expire. They are still erased on reconciliation and shredding.
- A `begin` racing a shred of the same case is either erased with the case or refused; the case fence closes the earlier window. This was verified by interleaving two SQL Server connections and two SQLite processes. A refused call fails its agent run as `model-unavailable`. A fence depends on `eraseCase` running, so a shred that bypasses `shredCaseAuthorization` would leave the case unfenced.
- The fence keeps a SHA-256 digest of each shredded case's reference indefinitely. A guessable reference can be confirmed against it.
- The fence's row-level security trusts the runtime to set `journal_case_reference`, as `case_id` is trusted for case keys. A compromised runtime can still set any case's context. #239 must bind the fence to the same case context as journal entries and keys once those are case-scoped.
- In case-ledger mode, every tender call, completed as well as interrupted, now stays `unrouted` in the shared reconciler instead of being copied into the shared workspace. Its outcome is recorded only in the tender partition that made the call. Before this change, all such calls were eventually copied into the shared workspace, outside any retention boundary.
- In image mode (no case ledger), tender workspaces run inside the shared store, so liveness holds. Their calls are written to the tender's image, but the reconciler checks the root database, so a settled tender call can still be copied into the shared root. That pre-existing duplication is not changed here and is reported to #203/#239.
- Erased keys persist in the SQL transaction log, backups and point-in-time restore until backup retention expires, as for `case_data_key`.
- Legacy plaintext journal entries written before migration 6 cannot be shredded. They are assumed to be synthetic-only. Once partitions are required they stay `unrouted`.
- Unrouted calls are rescanned on every reconciler pass until they are erased or routed (#203).
- The erased-count confirmation assumes the runtime cannot delete key rows and that the trigger is present on both primary and secondary.

## Sources

- [#202](https://github.com/JoranBergfeld/procurement-automation/issues/202), [#152](https://github.com/JoranBergfeld/procurement-automation/issues/152), [#236](https://github.com/JoranBergfeld/procurement-automation/pull/236), [#239](https://github.com/JoranBergfeld/procurement-automation/issues/239), #232.
- [Inference call ledger](inference-call-ledger.md), [ledger retention and case isolation](ledger-retention-and-isolation.md).
- [Records and retention assumptions](../assumptions/records-and-retention.md), [programme cost assumptions](../assumptions/programme-costs.md).
