# Real-data startup gate

**Status:** Delegated assessment for [#203](https://github.com/JoranBergfeld/procurement-automation/issues/203), coordinated with [#202](https://github.com/JoranBergfeld/procurement-automation/issues/202), [#152](https://github.com/JoranBergfeld/procurement-automation/issues/152) and [#146](https://github.com/JoranBergfeld/procurement-automation/issues/146), pending owner ratification. No guard is changed. Nothing is deployed, and no ingress is opened. This is not a legal, records or security approval.

## Context

Two different capabilities are easy to confuse:

1. **Real accounts, synthetic data.** People sign in with Entra and work on synthetic cases kept in encrypted case partitions (`WORKSPACE_STORAGE=azure-sql-case-ledger`, `AUTH_MODE=entra`).
2. **Real data.** Real procurement case content and personal data are stored (`DATA_HANDLING_MODE=real-data`), which needs production operation.

These startup guards currently fail closed:

| Guard | Location | Refuses |
|---|---|---|
| Data handling mode | `resolveRuntimeMode` in `procurement-system/src/officer-workspace/runtime-guard.ts` | `DATA_HANDLING_MODE` other than `synthetic-only`, `SYNTHETIC_ONLY` other than `true` and `REAL_RIA_CONNECTION` other than `false` |
| Production | `procurement-system/src/officer-workspace/server.ts` (module load) | `NODE_ENV=production` |
| Entra case ledger | `procurement-system/src/officer-workspace/server.ts` (`main`) | `azure-sql-case-ledger` storage with `AUTH_MODE=entra` |
| Case-ledger retention | `assertCaseLedgerSyntheticOnly` in `procurement-system/src/storage/case-retention-job.ts` | `NODE_ENV=production` and every mode the runtime guard refuses |
| Mock identities | `procurement-system/src/identity/config.ts` | Mock identities when `NODE_ENV=production` |
| Simulated X-Road confirmation | `procurement-system/src/officer-workspace/a2a-xroad.ts` | Simulated confirmation outside local synthetic SQLite, or in production |

The coordinator's direction is to keep real-data use off and fail closed by default. An explicitly gated mode may be enabled only when case isolation, journal and retention safeguards, authorization and fixture separation are demonstrably in place. Otherwise, report the remaining blockers instead of weakening the guards.

## Decision

Keep every guard above unchanged. Do not add a gated mode for either capability yet, because neither meets the coordinator's conditions.

**Gate 1, real accounts with synthetic data, would require removing the Entra case-ledger guard. It is blocked by:**

- **Partitioned reporting.** Entra reporting routes are denied. `partitionedSourceRegisterReport` (#237) needs an off-store continuation, because partition stores would deadlock inside the shared commit of `serveStoredRequest`. The #237 authorize-first contract must be wired before these routes are opened.
- **Cross-store atomicity.** Audit completion and revocation are checked in the shared store, and case mutations commit in the partition. These commits are not atomic, so a case write can commit with an incomplete audit attempt.
- **Partition agent execution.** Partition and tender reconcilers wait for the 15-minute lease, but the agent's 220-second timer does not cancel a hung call. A cross-instance completion fence or an enforced execution bound is needed before agents run against partitions; see the [inference call ledger](inference-call-ledger.md).
- **X-Road adapter.** It receives only the shared store, so it fails closed for mapped cases instead of routing them.
- **Observed effort.** SQL key-shred integration for observed effort and pre-existing history is incomplete.
- **Live qualification.** Entra sign-in against the real tenant, SQL case-ledger grants and migrations on the deployed database, and partition isolation under the deployed identity have only been exercised locally.

**Gate 2, real data, additionally requires:**

- Gate 1, complete and verified live.
- Journal entries and keys under case-scoped row-level security, with case-scoped recovery ([#239](https://github.com/JoranBergfeld/procurement-automation/issues/239)).
- An approved records schedule and retention periods. Synthetic expiry is not compliance evidence; see the [records and retention assumptions](../assumptions/records-and-retention.md).
- Backup and key custody, including erased keys that survive in backups until backup expiry.
- Fixture separation verified in the deployed configuration: no fixture seed, fixture header or mock identity is reachable (#146).
- An approved personal-data release gate and DPIA ([personal-data release gate](personal-data-release-gate.md)). Legal interpretations in this repository are assumed in lieu of legal review and are not approvals.
- Owner ratification of the pending decisions in this index.

## Consequences

- Synthetic Entra sign-in without the case ledger, and the case ledger with mock identities, keep working as before.
- No real case content can be stored. A misconfigured `DATA_HANDLING_MODE`, `NODE_ENV=production` or Entra case-ledger startup stops the process instead of degrading silently.
- Live checks for Entra and SQL are pending post-deployment verification and cannot be satisfied by code alone.
- When the Gate 1 blockers close, the next change should replace the Entra case-ledger guard with an explicit, synthetic-only opt-in that still requires `DATA_HANDLING_MODE=synthetic-only`. It should not remove the guard outright.

## Sources

- [Case-scoped authorization](case-scoped-authorization.md)
- [Ledger retention and isolation](ledger-retention-and-isolation.md)
- [Inference call journal retention](inference-call-journal-retention.md)
- [Real-data startup assumptions](../assumptions/real-data-startup.md)
