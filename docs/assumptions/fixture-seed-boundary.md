# Fixture seed boundary

**Status:** Conditional assumptions for the delegated synthetic #146
implementation, pending owner ratification. These are not verified facts,
approval for real data, or legal or compliance determinations.

## Evidence and assumptions

The [fixture boundary decision](../decisions/fixture-seed-boundary.md)
requires an explicit `synthetic` or `test` profile to apply synthetic seeds;
the default `empty` profile creates schema without applying them and refuses
workspaces that have recorded synthetic seed migrations. Synthetic deployment
templates select the synthetic profile.

1. **Existing synthetic workspaces may receive newly extracted seeds once.**
   A new migration inserts missing seed records without replacing existing
   rows. The absence of a record before its first migration does not prove
   whether someone intentionally deleted it. If this premise is false,
   migrating a legacy synthetic workspace can restore a previously removed
   grant or configuration once. Review the migration and its target before
   running it; subsequent initializations do not repeat an applied seed.
   Populated legacy workspaces without a recorded profile must be explicitly
   classified rather than opened under the default empty profile.
2. **The profile identifies the appropriate data boundary.** Setting a
   synthetic profile intentionally creates fictional cases, identities and
   configuration. If an operator chooses it for a workspace intended for real
   data, reports and access configuration may be contaminated. The profile
   is not a real-data safety or authorization control; the real-data release
   gates and #203 still apply.
3. **Legacy award scope requires evidence.** Values written by the former
   default do not prove which tender owned the affected rows. If an
   authorised review cannot establish the scope, leave them unscoped rather
   than attributing them to a guessed case. A resolution mechanism is not
   implemented.
4. **Campaign-wide gateway audit visibility is appropriate only for synthetic
   exercises.** The synthetic readers retain wildcard caller assignments to
   preserve existing observations. A caller can span multiple cases, so those
   grants are not case-level isolation and must not be treated as suitable
   authorization for real data.
5. **Synthetic source registers and declared measurement facts are fair
   stand-ins for operational records.** The seeded registers and facts are
   ported from the former fictional snapshots. Product code calculates the
   reports from them, but the records themselves are synthetic. Their
   applicability and completeness facts are declarations, not observations.
   If real registers record cases, comparators or effort differently, the
   generic calculators and projections need revalidation against those
   records before any operational use.
6. **The membership index is authoritative for partitioned registers.**
   A [partitioned report](../decisions/reporting-registers-across-partitions.md)
   reads only the partitions of cases listed in `reporting_dataset_cases`.
   Writes through the register input routes keep that index current. If
   records reach a partition by some other path without the case becoming a
   member, the report silently leaves them out. Detecting this would mean
   scanning every partition.
7. **The server's clock is an acceptable recording time.** The input routes
   set `recordedAt` from the server clock so that no record can be backdated
   into an earlier report. Clock skew between instances could misplace a
   record near a cutoff. If records come from source systems with their own
   trusted recording times, this choice needs revisiting.

## Validation

**Owner:** Project owner for ratification; the responsible migration and
record-custody owners are unknown. The project owner must also decide whether
the synthetic source registers and declared facts are adequate campaign inputs.

**Trigger:** Before migrating an existing workspace or promoting the changed
image; before any non-synthetic use; and when the award evidence or seed
configuration changes.

## Sources

- [#146 product/fixture decoupling](https://github.com/JoranBergfeld/procurement-automation/issues/146)
- [Fixture seed boundary](../decisions/fixture-seed-boundary.md)
- [Review and award contract tenders](../decisions/review-award-contract-tenders.md)
- [Personal-data release gate](../decisions/personal-data-release-gate.md)
