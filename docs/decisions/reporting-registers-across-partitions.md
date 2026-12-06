# Reporting registers across case partitions, and register input

**Status:** Delegated decision for
[#146](https://github.com/JoranBergfeld/procurement-automation/issues/146),
pending owner ratification. Implemented and tested locally on synthetic data in
[#237](https://github.com/JoranBergfeld/procurement-automation/pull/237). It is
not deployed, and the Entra route wiring is still open. It does not approve
real-data use.

## Context

Outcome and business-case reports are calculated from recorded source
registers (see [fixture seed boundary](fixture-seed-boundary.md)). Case-ledger
mode moves each case's content into its own partition
([#202](https://github.com/JoranBergfeld/procurement-automation/issues/202)).
Real accounts get case-scoped authorization
([#203](https://github.com/JoranBergfeld/procurement-automation/issues/203)).
Review of #237 found the following:

- A case split moved register records without their parents.
- Reports counted records by recording time only.
- The campaign projections hid malformed input.
- A report could leak a case whose grant was revoked while the report was
  being read.
- The product had no interface for writing registers.

## Decision

1. **Split.** A case's register records move to its partition. Case-free
   ancestors, such as the reporting dataset and the register header, are
   copied, not moved. The split never deletes them from shared and does not
   count them as moved rows. If an ancestor carries case content, the split
   stops.
2. **What shared keeps.** Shared keeps only three things: the case-free
   register header, the `reporting_dataset_cases` membership index, and
   programme-level records with no case.
3. **Partitioned report (`partitionedSourceRegisterReport`).** The report runs
   in these steps:
   1. In shared, it reads the header and the membership index, checks that
      every member is routable, and calls the route's `authorize(shared,
      members)` callback for the whole membership.
   2. It leaves shared, then reads each member's records from that member's
      partition and checks that each row belongs to its partition.
   3. It aggregates the records in memory.
   4. Before releasing the result, it re-enters shared and repeats step 1 as a
      fence.

   It fails closed in these cases:

   | Condition | Result |
   |---|---|
   | Authorization denied, at either pass | `denied` |
   | Case-keyed records still in shared | `case-content-in-shared` or `membership-incomplete` |
   | A member is unmapped or not routable | `case-partition-not-routable` |
   | A loaded row belongs to another partition | `partition-row-mismatch` |
   | Members, routes or header changed between passes | `membership-changed` |

   The route maps denied to 403, refused to 409 and not-found to 404. In the
   unpartitioned server, a register with a moved member returns 409
   `case-partition-not-routed`.
4. **Entra route.** #237 wires register reports into `createEntraServer`,
   after #241's partition routing. Its callback re-resolves the session on
   both passes and requires the reporting grant (plus `reporting-audit` for
   audit export) on `*` and on every member. Non-register reporting stays
   denied in Entra mode. Grant administration for Entra reporting grants has
   no UI yet (gap, pending owner ratification).
5. **Time cutoffs.** A record counts only when both its `occurredAt` and its
   `recordedAt` are at or before `as_of`. An SME status or a recommendation
   outcome is known only once its linked `sme-observation` or
   `recommendation-outcome` record is visible. Until then it reports unknown or
   pending.
6. **Projections.** The campaign projections in
   `src/campaign/reporting-projections.ts` are typed. Invalid input throws
   `ProjectionInputInvalid` and is not reported as missing evidence.
7. **Register input.** The product has two routes for writing registers. Both
   need the new grant `reporting-register-writer`:
   - `POST /reporting/registers` creates a register with its dataset. It needs
     a programme-level (`*`) grant.
   - `POST /reporting/registers/{id}/records` appends up to 500 records. These
     can be measurement facts, bids, SME observations, guardrail checks,
     audits, incidents and finance records.

   Appending works as follows:
   - The server sets `recordedAt` and the actor. It rejects an `occurredAt`
     later than that time.
   - Every case in a batch is authorized before anything is written.
     Programme-level records need the `*` grant.
   - Unknown cases are refused, and so are cases already moved to a partition,
     because shared must not receive their content.
   - Each record id is idempotent: resending the same content returns 200, and
     different content returns 409.
   - Cases named in appended records become dataset members.

   Writing directly into a case partition is not implemented. A test creates a
   case through `POST /cases`, writes outcome and business-case registers
   through these routes, and reads the calculated reports.

## Consequences and limitations

- The membership index is the authority on which cases a register covers.
  Records left in a partition whose case is not a member cannot be found
  without scanning every partition, so they are not reported. See the
  [assumption](../assumptions/fixture-seed-boundary.md).
- In case-ledger mode, unsplit synthetic seed registers fail closed and are
  not served from shared.
- No interface grants `reporting-register-writer` yet. Tests and the synthetic
  seed insert the grant directly. #203 owns the administration of real-account
  grants.
- The full independent campaign and deployment of these changes remain
  unverified. Deployment is frozen until the code is merged.

## Sources

- [#146](https://github.com/JoranBergfeld/procurement-automation/issues/146),
  [#202](https://github.com/JoranBergfeld/procurement-automation/issues/202),
  [#203](https://github.com/JoranBergfeld/procurement-automation/issues/203)
- [Fixture seed boundary](fixture-seed-boundary.md)
- [System of record for real use](system-of-record-real-use.md)
