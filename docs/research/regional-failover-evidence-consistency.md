# Research: evidence consistency after regional failover

- **Question (issue #28):** Does regional failover need an explicit check that procurement evidence referenced by recovered decisions is available and consistent with the recovered workflow state? If so, what should it cover, when should it run, and how should missing evidence be handled?
- **Access date for every source:** 2026-12-05. Microsoft Learn pages, page text read. Repository state at commit `c1d7453` plus the changes of the same branch.
- **Also used:** two planned failovers and failbacks of the isolated sandbox failover group on 2026-12-05 (section 5). A third, in the synthetic qualification environment on 2026-12-06, was added afterwards. They are three observations, not a measurement series.
- **Out of scope / not done:** no unplanned (forced) failover, no Blob Storage or SQL Ledger deployment, no measurement of replication lag, no legal assessment of what counts as evidence. The shared environments were not touched for the original research; the qualification drill of 2026-12-06 was run later on the coordinator's instruction.

## 1. Verdict

**Yes, an explicit check is warranted, but a small one.** It should compare each recorded decision's evidence references and content hashes against the evidence that is actually present after recovery. It does not need a cryptographic ledger scan, and it does not guarantee zero data loss: it detects a decision that outlived its evidence; it cannot bring the evidence back.

Two different situations need to be kept apart:

1. **What is implemented today.** Decisions and their supporting evidence live in the same replicated unit (one SQLite checkpoint in one Azure SQL row). They cannot diverge across stores, because there is only one store. The check is cheap insurance against a damaged or partially written state, and it is now implemented (section 6).
2. **What the deployment envelope plans.** Azure SQL for records and Blob Storage for evidence replicate asynchronously and independently. There a recovered decision can reference evidence that never reached the standby. The same check, pointed at the evidence store, becomes necessary before decisions are relied on. That store does not exist in this repository yet, so that part is a recommendation only.

## 2. Why the stores can disagree

- Azure SQL active geo-replication replicates the transaction log **asynchronously**: "transactions are committed on the primary database before they're replicated", and a secondary "might be slightly behind the primary" while staying transactionally consistent [S1].
- A **failover (no data loss)** completes "a full data synchronization step" before switching roles. A **forced failover** "immediately switches the geo-secondary to the primary role without waiting"; "any transactions committed on the primary but not yet replicated to the secondary are lost" [S1].
- Failover groups add listener endpoints and group management on top of geo-replication. With the customer-managed policy the operator decides when to fail over, and the documented potential data loss is "Yes" [S2].
- Blob object replication "asynchronously copies block blobs"; "the source account and destination account aren't immediately in sync". It supports block blobs only, and customer-managed failover is not supported for accounts in an object replication policy [S3]. Priority replication targets 99.0% of objects within 15 minutes for supported workloads on the same continent [S3].
- SQL Ledger verification answers a different question: whether ledger data matches stored digests. It says nothing about whether a blob referenced by a row exists in another account. Digest currency is covered separately in [ledger-digest-rpo.md](ledger-digest-rpo.md).

Consequence: after an **unplanned** failover the two stores recover to two different points in time. Four combinations are possible for a decision D that references evidence E:

| SQL has D | Evidence store has E | Result |
|---|---|---|
| yes | yes | consistent |
| yes | no | **a recovered decision without its evidence**: the case a check must find |
| no | yes | orphaned evidence; harmless, housekeeping only |
| no | no | both lost; bounded by the recovery point objective, not by this check |

After a **planned** failover SQL is synchronised first [S1], so the second row can only come from the evidence store lagging.

## 3. What the current design does and does not expose

Read from the code, not assumed:

- Offer evidence is snapshotted into `offer_submission_evidence` with a SHA-256 of its content in the same SQLite transaction that accepts the offer. Reviews and officer assessments store evidence references that point at those snapshots.
- The whole SQLite image is one row in Azure SQL with its own SHA-256, checked on every load. A torn or altered row fails closed (`Checkpoint integrity failure`).
- A supplier offer is acknowledged only after the geo-secondary holds the commit that contains both the offer and its evidence snapshot ([offer geo-confirmation decision](../decisions/offer-geo-confirmation.md)). So an acknowledged offer and its evidence reach the secondary together or not at all.
- At the point of use the product already refuses an offer whose evidence is missing or altered: review and award recompute the hashes and treat a mismatch as stale or blocked.
- Not covered by anything today: evidence held outside the checkpoint (there is none), SQL Ledger digests (not deployed), and the campaign's nested tender workspace images, which are opaque blobs inside the checkpoint.

So in the current design the failure in row two of the table cannot arise from replication. It can still arise from a defect, from manual repair, or from a restore that mixes states. Those are rare, but a failover is exactly when an operator needs to know.

## 4. Options considered

| Option | What it gives | Cost and limits |
|---|---|---|
| A. No check; rely on point-of-use refusal | Nothing new to run | A missing item is found only when someone opens that offer, possibly after a deadline-bound step |
| B. Reference-and-hash sweep after failover (recommended) | A list of decisions whose evidence is missing or altered, before work resumes | Reads references and hashes once; linear in the number of decisions; detects, does not repair |
| C. Write ordering: confirm evidence in both regions before the decision may reference it | Prevents row two instead of detecting it | Adds latency and a second confirmation path to every evidence write; this is what the offer fence already does for offers |
| D. Keep evidence in the same replicated unit as the decision | Divergence impossible by construction | The current prototype; bounded by the 16 MiB checkpoint, unsuitable for large documents |
| E. Full SQL Ledger verification on every failover | Integrity of ledger tables against digests | A different question; cost grows with ledger size; depends on digest storage that has no 15-minute commitment (see ledger-digest-rpo.md) |

B and C are complementary. C is right for the few actions that must never outlive their evidence (supplier offers). B covers everything else and is the only one that also catches non-replication causes.

## 5. Two live observations

On 2026-12-05 the isolated sandbox group (`rg-procurement-datastore-synthetic`, Sweden Central primary, France Central standby, Basic tier, manual failover group) was failed over and back twice with the new exercise:

- Planned failover took 82 s and 54 s, failback 80 s both times, all without data loss.
- In each run a marker offer acknowledged about half a minute before the failover was readable in the standby region with its evidence hash verified. A second offer was then acknowledged there with the confirmation running in the reverse direction.
- An ordinary record written about half a minute before each failover was present afterwards.
- In the second run the check of section 6 ran in each region: consistent before the outage (8 decisions), after failover (9) and after failback (10).

**Added 2026-12-06, qualification.** One planned failover (102 s) and failback (63 s) in the synthetic qualification environment, on a store that held campaign-era records: the check was consistent before the outage (22 decisions), after failover (23) and after failback (24). The marker offer and the sampled record, both written 622 s before the outage, were present afterwards. Evidence: [recovery drill QUAL-RECOVERY-DRILL-01](../evidence/controlled-implementation/recovery-drill-QUAL-RECOVERY-DRILL-01/summary.md).

This shows the single-store design behaving as section 3 predicts in a planned failover. It says nothing about a forced failover, and nothing about a second store.

## 6. Recommendation and what was implemented

1. **Run a reference-and-hash check after every failover and failback, before the standby is treated as authoritative for decisions.** Implemented as `GET /recovery/exercise/evidence-consistency` for the fictional recovery operator and observer. It covers accepted offer submissions, completed offer reviews and officer assessments, and reports each decision whose referenced evidence is missing or whose content no longer matches its recorded hash.
2. **Make it part of the recovery exercise.** Implemented: each regional journey runs the check and the exercise reports it under `recovery.evidence_consistency`. An inconsistent result after failover is an evidence gap, and the exercise then does not fail back, so the state can be examined.
3. **Handling of missing evidence.** Do not delete or silently void the decision. Report it, keep refusing to use the affected offer at review and award (already the case), and leave the decision to a human: restore the evidence from the other region or redo the decision. Automatic re-request of evidence from suppliers is out of scope ([#53](https://github.com/JoranBergfeld/procurement-automation/issues/53)).
4. **When a separate evidence store is introduced,** extend the same check to it: for each decision written inside a look-back window at least as long as the store's observed replication lag, confirm the referenced object exists in the recovered account with the recorded hash. For actions that must not outlive their evidence, confirm the object in both regions before the decision may reference it (option C).
5. **Do not present the check as a recovery guarantee.** It bounds how long an inconsistency stays unnoticed. The recovery point for unacknowledged records remains whatever asynchronous replication delivers.

Not implemented, and why: the check does not look inside tender workspace images, and there is no automatic block on resuming work after an inconsistent result outside the exercise. Both need a decision on who owns the resume step.

## 7. Cannot be established from this work

1. Behaviour in a forced failover, including how far the secondary is behind under load.
2. Anything about Blob Storage evidence: it is not deployed here.
3. Whether a reference-and-hash check satisfies any legal evidential requirement.
4. Cost at realistic volume. The implemented sweep was run on synthetic fixtures only.

## 8. Sources

- [S1] Active geo-replication: https://learn.microsoft.com/en-us/azure/azure-sql/database/active-geo-replication-overview?view=azuresql
- [S2] Failover groups overview and best practices: https://learn.microsoft.com/en-us/azure/azure-sql/database/failover-group-sql-db?view=azuresql
- [S3] Object replication overview: https://learn.microsoft.com/en-us/azure/storage/blobs/object-replication-overview (page dated 2026-09-10)
- Repository: `procurement-system/src/officer-workspace/evidence-consistency.ts`, `procurement-system/src/deployment/regional-recovery.ts`, [ledger-digest-rpo.md](ledger-digest-rpo.md), [Azure deployment envelope](../decisions/azure-deployment-envelope.md)
