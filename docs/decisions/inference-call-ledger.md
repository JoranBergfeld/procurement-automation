# Inference call ledger

**Status:** Implemented under delegation for [#152](https://github.com/JoranBergfeld/procurement-automation/issues/152), pending owner ratification. Synthetic and test evidence only; no live billable request or reconciliation is claimed. The SQL journal schema was exercised against a local SQL Server 2022 container, not against the deployed Azure SQL database.

## Context

The [programme-cost report](programme-costs.md) attributes government-agent inference to cases through the workspace `agent_runs` record. That record is written at the end of a run, inside the checkpoint operation that made the call. In the Azure SQL checkpoint store, an operation that throws after the call, or whose compare-exchange conflicts, discards all of its writes. The Azure SQL ledger store does the same: a failed operation or a rejected append is reverted from SQL before the next operation. The provider has already billed the call, but no case-attributed record remains. A process that stops between the call and the commit also loses the record.

## Decision

- Each provider call made through the shared agent runtime writes one `inference_calls` row as soon as the call returns or fails. The row holds a call ID, run ID, case reference, agent and version, requested binding, unverified served model, outcome (`answered`, `failed` or `interrupted`), provider-reported usage where available, and start and end times. A blocked run makes no call and writes no row.
- The row has no foreign key to the case, so it can be copied to another checkpoint independently of the case record.
- **Write-ahead call journal.** In the officer workspace server, the runtime first writes a durable `begin` journal entry for each call, then calls the model. If that entry cannot be written, the model is not called and the run fails as `model-unavailable`. After the call returns or fails, the runtime writes the `inference_calls` row and a best-effort `settle` journal entry with the outcome and usage. A failed settle is logged as `inference.journal.settle_failed` and does not fail the run.
  - Durable SQL storage modes use the append-only ledger table `procurement.inference_call_journal`, created by migration 4. The journal is never updated or deleted; a third `reconciled` entry closes a call.
  - **Sealed entries (#202).** Every new `started`, `answered` and `failed` entry is sealed with AES-256-GCM under a random 32-byte key held for that call alone. The seal is bound to the call ID and event. Before sealing, the entry is projected onto a fixed allowlist of call metadata. Unknown fields are dropped, and over-long or non-integer values are rejected, so prompts, answers and documents cannot enter the journal. `begin` seals before it writes, then writes the key and the sealed entry in one transaction, so it fails closed. Keys live in the mutable, non-ledger table `procurement.inference_call_key` (migration 6) or, for SQLite, in the same journal file with `secure_delete`. Each key row also holds the call's case reference, so the call can be erased when its case is shredded, and an optional expiry. `reconciled` markers are plaintext `{}`.
  - **Key erasure.** A key is erased in three situations. Erasure clears the secret and the case reference together and is final; see [inference call journal retention](inference-call-journal-retention.md).
    - When a call is marked `reconciled`, in the same transaction.
    - When its case is shredded, before the case's keys are requested.
    - When its expiry passes, by the case retention job.

    After erasure the entry cannot be read. A recovered call's attribution then lives only in a workspace `inference_calls` row. That row is shredded with the case only when it was written into the case's own partition. A row recovered into the shared workspace is not covered by any retention schedule; see the consequences below. Legacy plaintext entries written before migration 6 are still read so they can be drained, but are never written again.
  - SQLite mode uses a separate file, `<CASE_DB>.calls.sqlite`, with WAL and `synchronous=FULL`, so it survives a rollback of the case database.
- **Reconciliation.** At startup and every five minutes, the server pages through unreconciled journal entries, 500 at a time in call-ID order, inside one workspace store operation. Entries left open do not block later pages. For each entry:
  - If the workspace already holds the call, the entry is confirmed and the workspace row is left as is.
  - Otherwise, a recovered row is written with reason `process-interrupted`. It carries the settled outcome and usage, or outcome `interrupted` with unknown usage when the call never settled.
  - If its case partition has been released, the entry is closed and its key erased without recording the call, so the journal does not outlive the case's shredding. The call's attribution is lost (counted as `erased`).
  - If its case is mapped to an active partition, the entry is left open (`unrouted`, logged as `inference.journal.reconcile_unrouted`), because the shared store may not write that case's rows. The same applies to a case with no partition once partitions are required, so no new case row lands in the unretained shared workspace. Its key persists until the case is shredded, the key expires or reconciliation is routed to partitions.
  - An entry whose key is already erased is closed (`erased`).
  - Then the entry is marked `reconciled` and its key erased.
  - Recovery only adds or upgrades an `interrupted` row; it never replaces a row the operation itself recorded.
- **Per-store reconciliation (#203).** The server binds the journal to the store each request is routed to (`bindJournalToStore`): the shared workspace, a tender partition named by the tender header, or the case partition an Entra request was dispatched to. Every call is sealed with that locator. In case-ledger mode one reconciler runs per store: each registered tender partition and each routable case partition, then the shared workspace. Each recovers only the calls sealed as located in it (`reconcileLocatedInferenceCallJournal`), deciding the route from the shared map and tender registry before it opens the partition. A partition that becomes unavailable leaves its calls open. Unlocated calls, including legacy entries, stay sealed and open in every store. The Entra case-ledger executable still refuses startup, so this is exercised in tests only.
- **Lease.** Image-store operations are serialised within a process, so this process has no call in flight while the shared reconciler runs. Entries from other instances are deferred until they are 15 minutes old. Partition stores open a fresh workspace per operation and share no queue, so their reconcilers defer every entry, this process's included, for the same 15 minutes. The runtime's nominal 220-second timer at default settings emits telemetry; it does not cancel a hung token request or adapter, so the lease is an assumed bound, not an enforced completion fence.
- When the officer workspace server's checkpoint or ledger store discards an operation (`operation-failed`) or fails to commit it (`commit-failed`), it opens the discarded database read-only and copies every call missing from the latest committed workspace, by call ID, into a new commit. The ledger store keeps a copy of its local cache only when the failed operation changed `inference_calls`, or when its changes cannot be read. The copied rows are marked as recovered with the reason. Conflicts are retried up to three times. Other operation writes are still discarded; only the call record is preserved. The journal covers this path too if recovery fails.
- When discard recovery fails, the store logs the error and emits the `inference.capture_lost` operational signal. Operational telemetry deliberately carries no case identifier, so that signal is evidence of a gap, not an attribution.
- The cost report reads the call ledger first and falls back to `agent_runs` only for runs without a call row, such as runs recorded before the ledger. A call without a run record is reported with status `discarded`. An `interrupted` call is counted but priced as `usage-missing`, so the unit's inference total stays unknown. The report counts ledger calls, recovered calls, interrupted calls and runs without a call row.
- Operator-declared `inferenceComplete` is still required for a complete inference total.

## Alternatives considered

- **Write calls outside the checkpoint, such as a separate table or operational telemetry.** Telemetry would need to export case identifiers, which the existing design avoids. A separate durable journal is adopted only as a write-ahead record that is reconciled back into the workspace, so the workspace remains the single source for the report.
- **Commit the checkpoint before each call.** This changes every handler's transaction semantics and doubles checkpoint writes.
- **Rely on `agent_runs` and reconciliation alone.** This leaves the known discard and crash gaps unattributed.
- **Call the model when the journal is unavailable.** Rejected, because an unjournaled call could be lost. Agent runs fail closed instead, which favours cost attribution over availability during a journal outage.

## Consequences and residual gaps

- A call stopped after `begin` but before the request reached the provider is reported as `interrupted` even if it was never billed. This overstates attempts but never silently drops one.
- A call that returned but whose `settle` was not written keeps its attribution but loses usage, so it is priced as `usage-missing`.
- Each pass pages through every open entry in batches of 500, so unrouted entries are rescanned on every pass until they are erased or routed. Another instance's recent entries wait for the 15-minute lease.
- Before partitions are required, a call whose case has no partition is recovered into the shared workspace. That workspace has no retention schedule, so the row is not shredded with the case. This is assumed to apply only to legacy or synthetic single-store mode, on the assumption that real cases run with partitions required (`CASE_LEDGER_REQUIRE_PARTITIONS=true`), where such calls stay `unrouted`. Nothing in the code yet enforces that pairing.
- If migration 4 or 6 has not run, `begin` fails and every agent run fails as `model-unavailable` until it does.
- Erasing a key does not erase copies in the SQL transaction log, backups or point-in-time restore; they keep it until backup retention expires, as for `case_data_key`. SQLite filesystem remnants are possible despite `secure_delete` and WAL truncation. Call IDs, event types and timestamps stay plaintext; they are not case data.
- Legacy plaintext entries written before migration 6 remain in the append-only table and cannot be shredded. Real-data mode was refused while that code was deployed, so they are assumed to be synthetic-only.
- Calls located in an active case partition or a tender partition are reconciled by that store's reconciler. A call still in flight past the 15-minute lease could be closed as `interrupted`; if its operation then fails after it settles, its outcome and usage are lost. Open calls of a released partition, a shredded case or an expired key lose their cost attribution.
- A call made inside a SQL transaction that is rolled back, runs recorded before the ledger, and recovery whose checkpoint would exceed its size limit can still lose usage detail; the journal entry still carries the attribution and is retried on each pass.
- Deployment checks, CLI commands, the monitoring drill (which has no case) and tests that open either store without the journal do not record or recover calls. Synthetic campaign actor calls model people, not government inference, and are outside the ledger.
- Recovered calls stay in the workspace image or the partition they ran in and are retained like other run records. The SQL journal is append-only and grows with every call; its retention follows the database.
- This makes per-case attribution complete for every located call made through the officer workspace server, subject to the lease assumption. It does not reconcile usage to provider billing, which remains an owner action before declaring capture complete.

## Sources

- [#152](https://github.com/JoranBergfeld/procurement-automation/issues/152), [programme costs](programme-costs.md), [Foundry agent runtime](foundry-agent-runtime.md).
- [Programme cost assumptions](../assumptions/programme-costs.md).
