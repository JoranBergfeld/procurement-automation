# Inference call ledger

**Status:** Implemented under delegation for [#152](https://github.com/JoranBergfeld/procurement-automation/issues/152), pending owner ratification. Synthetic and test evidence only; no live billable request or reconciliation is claimed.

## Context

The [programme-cost report](programme-costs.md) attributes government-agent inference to cases through the workspace `agent_runs` record. That record is written at the end of a run, inside the checkpoint operation that made the call. In the Azure SQL checkpoint store, an operation that throws after the call, or whose compare-exchange conflicts, discards all of its writes. The Azure SQL ledger store does the same: a failed operation or a rejected append is reverted from SQL before the next operation. The provider has already billed the call, but no case-attributed record remains.

## Decision

- Each provider call made through the shared agent runtime writes one `inference_calls` row as soon as the call returns or fails. The row holds a call ID, run ID, case reference, agent and version, requested binding, unverified served model, outcome (`answered` or `failed`), provider-reported usage where available, and start and end times. A blocked run makes no call and writes no row.
- The row has no foreign key to the case, so it can be copied to another checkpoint independently of the case record.
- When the officer workspace server's checkpoint or ledger store discards an operation (`operation-failed`) or fails to commit it (`commit-failed`), it opens the discarded database read-only and copies every call missing from the latest committed workspace, by call ID, into a new commit. The ledger store keeps a copy of its local cache only when the failed operation changed `inference_calls`, or when its changes cannot be read. The copied rows are marked as recovered with the reason. Conflicts are retried up to three times. Other operation writes are still discarded; only the call record is preserved.
- When recovery itself fails, the store logs the error and emits the `inference.capture_lost` operational signal. Operational telemetry deliberately carries no case identifier, so that signal is evidence of a gap, not an attribution.
- The cost report reads the call ledger first and falls back to `agent_runs` only for runs without a call row, such as runs recorded before the ledger. A call without a run record is reported with status `discarded`. The report counts ledger calls, recovered calls and runs without a call row.
- Operator-declared `inferenceComplete` is still required for a complete inference total.

## Alternatives considered

- **Write calls outside the checkpoint, such as a separate table or operational telemetry.** This adds a second store, and telemetry would need to export case identifiers, which the existing design avoids.
- **Commit the checkpoint before each call.** This changes every handler's transaction semantics and doubles checkpoint writes.
- **Rely on `agent_runs` and reconciliation alone.** This leaves the known discard gap unattributed.

## Consequences and residual gaps

- A call can still be left unrecorded when: the process stops between the provider response and the commit; recovery fails, including when the recovered checkpoint would exceed its size limit; a call is made inside a SQL transaction that is rolled back; or the run predates the ledger.
- Deployment checks, CLI commands and tests that open either store without the hook do not recover calls.
- Synthetic campaign actor calls model people, not government inference, and are outside the ledger. The monitoring drill call has no case.
- Recovered calls stay in the workspace image and are retained like other run records.
- This makes per-case attribution complete for handled discard paths. It does not reconcile usage to provider billing, which remains an owner action before declaring capture complete.

## Sources

- [#152](https://github.com/JoranBergfeld/procurement-automation/issues/152), [programme costs](programme-costs.md), [Foundry agent runtime](foundry-agent-runtime.md).
- [Programme cost assumptions](../assumptions/programme-costs.md).
