# System of record for real use

**Status:** Delegated architecture decision for [#153](https://github.com/JoranBergfeld/procurement-automation/issues/153), pending owner ratification. Planning only: the relational store, migration and cutover are not implemented or deployed. This record is not approval to process real procurement data.

## Context

The current Azure SQL adapter stores the complete SQLite workspace image in one `varbinary(max)` checkpoint row. Each request loads and rewrites that image, and each process serializes its operations. The adapter is explicitly bounded to 16 MiB, was designed for low-volume synthetic use, and is not SQL Ledger. It cannot provide native relational concurrency or ledger-backed tamper evidence.

The checkpoint was a deliberate prototype boundary, not an accidental claim of production readiness. It reused the existing SQLite domain operations, kept each operation's state and audit changes in one replicated unit, and avoided coordinating writes across stores. The synthetic campaign decision also chose checkpoint-contained tender workspaces to avoid generalizing fixture-specific workflows or adding SQL schema and permission changes. Those choices made synthetic journeys durable and kept the first implementation small; their whole-image transfer, per-process queue, size ceiling and lack of ledger make them unsuitable for real use.

## Decision

1. **Do not treat the checkpoint as a real-use system of record.** Keep it only for the existing synthetic implementation until a replacement has passed the gates below. Do not increase replicas on the checkpoint design as a substitute for replacing it.
2. **Replace it with one native relational Azure SQL database created with Ledger enabled.** Store accepted case and offer actions and other immutable audit events in append-only ledger tables. Maintain current case, offer and workflow state in relational projections in the same database. A request that changes state writes its immutable event and projection changes in one database transaction; use stable action/event identifiers for idempotent retries and entity-scoped concurrency rather than a whole-workspace compare-and-swap.
3. **Preserve the offer acknowledgement fence.** For an offer action, bind confirmation to the committed action/outcome transaction, wait for that transaction to reach the current geo-secondary, and read the matching action/outcome there before acknowledging. Keep the existing timeout, replay and fail-closed semantics. A healthy replication link alone is not confirmation.
4. **Keep evidence outside the database and link it durably.** Where an event requires evidence, durably store the evidence first, then commit its protected reference and content hash with the event/projection change. The existing OCI campaign evidence store is not a legal or WORM evidence store. The digest destination and digest recovery objective remain unresolved under [#29](https://github.com/JoranBergfeld/procurement-automation/issues/29); do not claim a digest RPO or independent evidence protection until separately qualified.
5. **Use additive, primary-only schema evolution.** Evolve the relational schema with versioned, additive migrations run by the migration job, wait for geo-replication before deploying an application revision, and retain the constraints from [#38](https://github.com/JoranBergfeld/procurement-automation/issues/38). This work does not change the deployment identity or SQL grants; those belong to [#158](https://github.com/JoranBergfeld/procurement-automation/issues/158).
6. **Keep real-data onboarding separately blocked.** This record does not resolve the data-handling approval in [#154](https://github.com/JoranBergfeld/procurement-automation/issues/154), legal review, production qualification or any other approval.

## Why this requires a replacement database

Azure SQL's `isLedgerOn` database property is immutable after database creation. The existing checkpoint database was created without Ledger, so changing the existing resource in place is not a safe rollout. A target database must be provisioned side by side with Ledger enabled; the old database remains unchanged until migration and cutover gates pass. Do not deploy a template change that merely toggles Ledger on the existing database.

## Rollout plan

1. **Implement and test the relational application path** against local synthetic data and a non-production Azure SQL Ledger database. Replace the checkpoint adapter for the case, event and offer stores; ensure each request's event and projection updates are atomic. Preserve the existing offer fence semantics against an event/action identifier, and support more than one application replica.
2. **Resolve prerequisites before any environment change.** The owner approves this decision and the cutover window. The owner agrees the peak workload, transaction mix and latency/error thresholds; 9,137 published procurements in 2025 is the issue's annual-volume baseline, not a peak request rate. Resolve the digest destination and test the resulting verification path. Follow the attested-promotion gates; no direct deployment or identity/RBAC change is part of this decision.
3. **Provision a separate Ledger-enabled database and migrate only approved data.** Stop writes to the old store for a consistent export. Transform its checkpoint into relational rows using a versioned, repeatable migration; preserve source identifiers and event order. Compare table counts, relationships, and canonical content hashes before permitting cutover. Keep the old checkpoint unchanged and read-only during the validation window.
4. **Verify before switching traffic.** Run the geo-confirmation journey and the full SQL Ledger verification against the configured trusted digest locations. Record the observed results and missing evidence; a generated, unprotected digest is not independent tamper evidence.
5. **Load-test the agreed peak with more than one replica.** Exercise representative read/write mixes, concurrent cases and offers, retries, and deadline-time offer actions. Record throughput, latency, errors, database utilization and replica count. Do not infer the peak from annual volume or claim this gate passed until the owner has agreed the workload and the test has run safely.
6. **Cut over only after all gates pass.** Switch the application to the new database through the approved promotion, then keep the previous database read-only until the owner accepts the migration evidence. Before the new store accepts writes, traffic can return to the untouched source. After new writes begin, do not roll back to the old checkpoint without an explicit reconciliation plan; that would lose those writes.

## Consequences and gaps

- The target removes the single-row 16 MiB storage limit and global checkpoint write path, but it does not by itself prove national-scale capacity. The agreed peak load test is required.
- Enabling Ledger changes the database creation contract and requires a side-by-side database and controlled data migration. Existing environments cannot be converted by an in-place property change.
- The application still uses SQLite domain operations today. This decision does not claim that those operations have been ported, that Ledger is enabled, or that more than one replica is safe.
- Automatic SQL Ledger digests and their storage/recovery objective need separate qualification. The existing decision for #29 found no documented or SLA-backed 15-minute digest RPO.
- Owner ratification, approved-data handling, digest storage, live Ledger verification, the peak-load test, cutover and production qualification remain open.

## Evidence status

- The agreed-peak load test has not run. The peak and test thresholds are not agreed, and no deployment was performed.
- A `verify-ledger` command is implemented, but it has not run against a live Ledger-enabled database with qualified external digest storage.

## Sources

- [#153 Blocker: the system of record can't carry real use](https://github.com/JoranBergfeld/procurement-automation/issues/153)
- [#1 Map: Business case & KPIs for agent-to-agent procurement](https://github.com/JoranBergfeld/procurement-automation/issues/1), architecture decisions for #17, #18, #29 and #38
- [Offer geo-confirmation](offer-geo-confirmation.md)
- [Synthetic tender campaign](synthetic-tender-campaign.md)
- [Campaign evidence store](campaign-evidence-store.md)
- [Regional recovery evidence consistency](../research/regional-failover-evidence-consistency.md)
- [Schema migration before the application revision](migrate-before-revision.md)
- [SQL Ledger digest recovery within the 15-minute RPO](../research/ledger-digest-rpo.md)
- [#154 Real personal and bid data handling](https://github.com/JoranBergfeld/procurement-automation/issues/154)
- [#158 Reduce the CI deployment identity's access](https://github.com/JoranBergfeld/procurement-automation/issues/158)
- [Azure SQL Ledger database configuration](https://learn.microsoft.com/en-us/sql/relational-databases/security/ledger/ledger-how-to-configure-ledger-database)
- [Create and use append-only ledger tables](https://learn.microsoft.com/en-us/sql/relational-databases/security/ledger/ledger-how-to-append-only-ledger-tables)
- [Verify a Ledger database](https://learn.microsoft.com/en-us/sql/relational-databases/security/ledger/ledger-verify-database)
