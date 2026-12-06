# Inference call ledger

**Status:** Implemented under delegation for [#152](https://github.com/JoranBergfeld/procurement-automation/issues/152), pending owner ratification. Synthetic and test evidence only; no live billable request or reconciliation is claimed. The SQL journal schema was exercised against a local SQL Server 2022 container, not against the deployed Azure SQL database.

## Context

The [programme-cost report](programme-costs.md) attributes government-agent inference to cases through the workspace `agent_runs` record. That record is written at the end of a run, inside the checkpoint operation that made the call. In the Azure SQL checkpoint store, an operation that throws after the call, or whose compare-exchange conflicts, discards all of its writes. The Azure SQL ledger store does the same: a failed operation or a rejected append is reverted from SQL before the next operation. The provider has already billed the call, but no case-attributed record remains. A process that stops between the call and the commit also loses the record.

## Decision

- Each provider call made through the shared agent runtime writes one `inference_calls` row as soon as the call returns or fails. The row holds a call ID, run ID, case reference, agent and version, requested binding, unverified served model, outcome (`answered`, `failed` or `interrupted`), provider-reported usage where available, and start and end times. A blocked run makes no call and writes no row.
- The row has no foreign key to the case, so it can be copied to another checkpoint independently of the case record.
- **Write-ahead call journal.** In the officer workspace server, the runtime first writes a durable `begin` journal entry for each call, then calls the model. If that entry cannot be written, the model is not called and the run fails as `model-unavailable`. After the call returns or fails, the runtime writes the `inference_calls` row and a best-effort `settle` journal entry with the outcome and usage. A failed settle is logged as `inference.journal.settle_failed` and does not fail the run.
  - Durable SQL storage modes use the append-only ledger table `procurement.inference_call_journal`, created by migration 4. The journal is never updated or deleted; a third `reconciled` entry closes a call.
  - SQLite mode uses a separate file, `<CASE_DB>.calls.sqlite`, with WAL and `synchronous=FULL`, so it survives a rollback of the case database.
- **Reconciliation.** At startup and every five minutes, the server opens up to 500 unreconciled journal entries inside one workspace store operation. For each entry:
  - If the workspace already holds the call, the entry is confirmed and the workspace row is left as is.
  - Otherwise, a recovered row is written with reason `process-interrupted`. It carries the settled outcome and usage, or outcome `interrupted` with unknown usage when the call never settled.
  - Then the entry is marked `reconciled`.
  - Recovery only adds or upgrades an `interrupted` row; it never replaces a row the operation itself recorded.
- **Lease.** Store operations are serialised within a process, so this process has no call in flight while reconciliation runs. Entries from other instances are deferred until they are 15 minutes old, which exceeds the agent execution bound of 220 seconds at the default timeout.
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
- Entries are reconciled in batches of 500 every five minutes, so a large backlog takes several passes. Another instance's recent entries wait for the 15-minute lease.
- If migration 4 has not run, `begin` fails and every agent run fails as `model-unavailable` until it does.
- A call made inside a SQL transaction that is rolled back, runs recorded before the ledger, and recovery whose checkpoint would exceed its size limit can still lose usage detail; the journal entry still carries the attribution and is retried on each pass.
- Deployment checks, CLI commands, the monitoring drill (which has no case) and tests that open either store without the journal do not record or recover calls. Synthetic campaign actor calls model people, not government inference, and are outside the ledger.
- Recovered calls stay in the workspace image and are retained like other run records. The SQL journal is append-only and grows with every call; its retention follows the database.
- This makes per-case attribution complete for every call made through the officer workspace server. It does not reconcile usage to provider billing, which remains an owner action before declaring capture complete.

## Sources

- [#152](https://github.com/JoranBergfeld/procurement-automation/issues/152), [programme costs](programme-costs.md), [Foundry agent runtime](foundry-agent-runtime.md).
- [Programme cost assumptions](../assumptions/programme-costs.md).
