# Procurement records and retention

**Status:** Conditional implementation assumption for #202, pending owner ratification; authority-specific schedule unconfirmed. Not legal approval.

## Assumption

Plan to preserve attributable material procurement interactions, decisions, signatures, and evidence under the applicable authority records schedule, with access controls. Do not retain all model prompts and completions by default. No single retention period is assumed for every record.

## Evidence and uncertainty

The research resolution found no general rule that every prompt or completion must be retained. It identified conditional minimums: at least six months for covered high-risk AI logs under the AI Act, subject to other applicable law; and at least three years after award for procurement documentation within Directive 2014/24/EU scope. Neither minimum establishes the authority's complete records schedule or applies universally.

## Synthetic retention interpretation

For synthetic crypto-shredding exercises only, a covered AI-log fixture may expire six calendar months after its recorded event; a procurement-document fixture may expire three calendar years after an explicitly supplied award date. These are minimum-based exercise assumptions, not approved maximum retention periods. Unknown types, unknown triggering dates, open cases without an award date, and held records have no automatic expiry. Do not assign the procurement period from insertion time.

Independently expiring keys are scoped to one case, record type and record generation. No decrypted payload or key is assumed safe to retain in a replica cache after expiry. SQL backups and geo-secondary lag can preserve historical keys; live deletion cannot establish backup erasure. Any eventual real-use key custody and recovery procedure must separately address that risk.

Confirming erasure on the geo-secondary rests on three inferences from Azure SQL's documented behaviour; none was observed on the deployed failover group. First, geo-replication applies the primary's committed transactions in commit order, so a secondary that no longer holds a key the primary deleted has also applied every earlier erasure. Second, a readable geo-secondary database reports `Updateability` `READ_ONLY` and the primary `READ_WRITE`, and `@@SERVERNAME` returns the logical server name that `AZURE_SQL_GEO_PARTNERS` lists. Third, the retention identity can connect to the secondary with the same grants. If any of these is wrong, the job reports the secondary as unconfirmed rather than confirmed, but a wrong first inference could still confirm too early. **Validation owner:** platform owner, identity unknown. **Trigger:** the first retention run against a deployed failover group, or any change to the replication topology.

The retention report assumes the declared point-in-time restore window (`SQL_BACKUP_RETENTION_DAYS`) matches the deployed database. The infrastructure does not declare it, so an undeclared window is reported as `unknown`. It also assumes long-term backup retention is disabled; this is unverified. A deleted key may remain restorable from backups until that window passes. Synthetic tender- and case-partition expiry (`CASE_LEDGER_SYNTHETIC_RETENTION_DAYS`) is an exercise setting only, not a records period.

Shredding a case partition is assumed to erase that case's content, but its authorization rows (owners, assignments, memberships and `access_case_resources.private_content`) and its stub/map row stay in the shared partition. They are not covered by the case's keys. A released case's authorization rows can now be deleted and their keys marked for the retention job with `shredCaseAuthorization`, on both the in-memory and SQL (v5) backends. We assume that release is the authority's trigger for doing so and that access-event audit rows may be shredded with the case; neither is validated against a records schedule. The `cases` stub and the map entry remain. New inference call journal entries are sealed under per-call keys that are erased on reconciliation, before a case is shredded, and by the retention run once their synthetic expiry passes ([journal retention](../decisions/inference-call-journal-retention.md)). We assume that legacy plaintext journal entries written before migration 6 are synthetic-only, because real-data mode was refused while that code ran. We also assume it is acceptable for erased keys to survive in backups until backup expiry. This is inferred from the current design. A shred fences the case's journal so that no new call can be journaled for it. The fence keeps a SHA-256 digest of the case reference indefinitely. We assume this is acceptable for the same reason as the stub and map entry, which keep the reference itself. Because references are guessable, the digest is pseudonymous, not anonymous. Not validated against a records schedule; owner unknown.

Journal entries and keys are under case-scoped row-level security ([#239](https://github.com/JoranBergfeld/procurement-automation/issues/239)); that is an implemented control, not an assumption. We assume the runtime sets the case session key correctly, as it does for case keys: a compromised runtime could bind any case. We assume every case a store holds has a row in that store's `cases` table, since the reconciler visits only those cases. Real-data mode stays refused. We assume real cases will run with partitions required. Without that, an unmapped call is recovered into the shared workspace, which has no retention schedule. The reconciler routes a call only by the owning store sealed in its journal entry, never by its case reference, because a tender store's reference can equal a mapped case's. Unlocated calls, including legacy plaintext entries, stay sealed and unrecovered until shredding or expiry erases them, or indefinitely for legacy entries, which have no key. We assume legacy plaintext entries are synthetic-only and few enough that rescanning them is harmless. The server binds each request's journal to its routing store, and case-ledger mode runs one reconciler per tender and case partition (#203). Calls begun before migration 7 have no store binding and stay unlocated. These are inferences from the current design. They are not validated against a records schedule.

## Impact and validation

Retention settings and access policy remain unapproved. Before production, the authority's legal/records owner must identify the applicable schedule, record classes, periods, and access rules. The owner and schedule are unknown.

**Validation owner:** Authority legal/records owner, identity unknown; product owner ratifies the delegated synthetic interpretation. **Trigger:** Before any real-data onboarding, schedule change or restoration of key-bearing backups. If minimum-based expiry is wrong, records could be destroyed too early; keep real-data mode refused and do not represent a synthetic expiry as compliance evidence.

## Sources

- [Estonian AI and procurement recordkeeping duties for agent interactions](https://github.com/JoranBergfeld/procurement-automation/issues/20)
- [Planning assumptions: AI classification, records and X-Road prerequisites](https://github.com/JoranBergfeld/procurement-automation/issues/23)
- [#202 delegated crypto-shredding direction](https://github.com/JoranBergfeld/procurement-automation/issues/202)
- [Ledger retention and case isolation](../decisions/ledger-retention-and-isolation.md)
