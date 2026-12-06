# System of record: ledger tables

**Status:** Delegated implementation assumptions for [#153](https://github.com/JoranBergfeld/procurement-automation/issues/153), pending owner ratification. Validation owner: repository owner. Trigger: the live promotion of migration v2 and, separately, the agreed-peak load test.

These support the [system of record decision](../decisions/system-of-record-real-use.md).

## Assumptions

1. **Snapshot isolation is on in Azure SQL.** Ledger reads use `SNAPSHOT` isolation, and `sys.sp_verify_database_ledger` refuses to run without `ALLOW_SNAPSHOT_ISOLATION ON` (observed on SQL Server 2022). Azure SQL Database enables it by default for new databases (evidence: [documented default](https://learn.microsoft.com/en-us/azure/azure-sql/database/analyze-prevent-deadlocks)). The test environment's setting has not been observed. If it is off, the runtime probe reports `sql_ledger` as `failed` with that cause.
2. **Ledger tables work in the existing, non-Ledger database.** Evidence: SQL Server 2022 accepted migration v2 and `sys.sp_verify_database_ledger` passed in the container test. Inference: Azure SQL Database behaves the same; not yet observed live.
3. **The bootstrap grants are enough for the migration and runtime identities.** Evidence: on SQL Server 2022, SQL logins holding exactly the bootstrap grants created the ledger tables (migration: `CREATE TABLE`, `ENABLE LEDGER`, `ALTER` on the schema) and verified the ledger (runtime: `VIEW LEDGER CONTENT`; digest generation needs only `public`). The same run showed SQL Server 2022 rejects a `GENERATE LEDGER DIGEST` grant, so bootstrap no longer issues it. Inference: Entra-backed contained users on Azure SQL behave the same; unverified until the promotion's migrate and probe jobs run.
4. **Global sequencing is acceptable until the peak is agreed.** Any two concurrent writes conflict. The measured cap (below) may be too low for real use; this is unknown until the owner agrees a peak. The mitigation is per-entity optimistic checks.
5. **A disposable SQLite cache per replica is acceptable.** It is rebuilt from `workspace_row` at start-up and caught up before every operation. It holds workspace data on the replica's local disk, the same as the checkpoint design does today; personal-data handling is still blocked by [#154](https://github.com/JoranBergfeld/procurement-automation/issues/154).
6. **A generated digest is not independent evidence.** Verification uses `sys.sp_generate_database_ledger_digest`. Trusted digest storage is [#29](https://github.com/JoranBergfeld/procurement-automation/issues/29).
7. **The annual baseline is not a peak.** 9,137 published procurements in 2025 does not give a request rate. No peak is assumed.

## Load test results

`npm run load:ledger` drives several replicas, each an independent store, against one ledger. Half the operations are reads; 10% of writes update one hot row and the rest insert. Every conflicted write backs off with full jitter and retries up to 8 times. The run checks that a fresh replica sees every committed write and that the chain verifies. All runs: 4 replicas, 100 operations each, one Node process on a developer workstation.

| Target | Back-off base | Ops/s | Writes committed / failed | Write p50 / p95 ms | Read p50 ms | Converged, chain valid |
|---|---|---|---|---|---|---|
| In-memory repository, no latency | 10 ms | 68.8 | 196 / 0 | 10.6 / 86.3 | 3.4 | yes |
| In-memory, 5 ms injected (57.5 ms measured) | 10 ms | 17.6 | 194 / 1 | 261 / 900 | n/a | yes |
| SQL Server 2022 container | 10 ms | 14.3 | 165 / 29 | 155 / 990 | 18.7 | yes |
| SQL Server 2022 container | 100 ms | 8.7 | 191 / 3 | 111 / 4,385 | 17.2 | yes |

**Reading the results.** Correctness held in every run: no lost or duplicated writes, every replica converged, and the chain verified. Throughput did not scale: with global sequencing, writes cap at roughly one per SQL round-trip, and contention either fails writes (short back-off) or stretches the tail (long back-off).

**Limits.** All replicas share one event loop, which inflates measured latency compared with separate containers. The container is not Azure SQL, has no geo-secondary, and has no network distance. These numbers are not evidence of Azure capacity.

**Pending.** The live run (`LOAD_TARGET=azure-sql-ledger`, `ALLOW_LEDGER_LOAD_TEST=true`) has not run against the test environment. It needs an in-VNet job, an agreed peak and thresholds, and owner approval, because it writes load-test rows that the append-only ledger keeps forever.

## Sources

- [System of record decision](../decisions/system-of-record-real-use.md)
- [Snapshot isolation in Azure SQL Database](https://learn.microsoft.com/en-us/azure/azure-sql/database/transact-sql-tsql-differences-sql-server)
- [Snapshot isolation is on by default in Azure SQL Database](https://learn.microsoft.com/en-us/azure/azure-sql/database/analyze-prevent-deadlocks)
- [sys.sp_generate_database_ledger_digest permissions](https://learn.microsoft.com/en-us/sql/relational-databases/system-stored-procedures/sys-sp-generate-database-ledger-digest-transact-sql)
- [Ledger overview](https://learn.microsoft.com/en-us/sql/relational-databases/security/ledger/ledger-overview)
