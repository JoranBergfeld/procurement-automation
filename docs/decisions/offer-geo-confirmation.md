# Offer geo-confirmation

**Status:** Synthetic implementation decision, 2026-12-05, made under delegated
authority for [#98](https://github.com/JoranBergfeld/procurement-automation/issues/98).
Validated against the isolated sandbox datastore only. GEO-001/002 contract
acceptance, legal timing and independent evidence remain open. Item 15 was added
on 2026-12-06 after the final deployed campaign; it is tested against a modelled
two-region datastore only and has not been deployed.

## Context

The [offer lifecycle decision](https://github.com/JoranBergfeld/procurement-automation/issues/50)
and the [specification](https://github.com/JoranBergfeld/procurement-automation/issues/57)
require that supplier submissions, revisions and withdrawals are acknowledged
only after geo-secondary confirmation within a timeout. A timeout is a failed
attempt even if confirmation arrives later, a replay keeps its original outcome,
a retry is a new action, and the deadline snapshot waits for pending outcomes.

The deployed store is one SQLite checkpoint in one Azure SQL row, replicated
asynchronously to a geo-secondary in a manual failover group. Until this
decision every offer action in that mode failed closed, because nothing
confirmed a specific commit on the secondary.

## Decision

1. **Two commits per offer action.** The first commit records the complete
   action as `pending-confirmation` and changes no accepted state. The second
   records the outcome. A supplier's next action on the same tender is blocked
   (`prior-action-pending-confirmation`) until the earlier outcome exists, so
   one supplier's actions are decided in commit order.
2. **The fence is specific to the commit.** After the first commit the runtime
   identity calls `sys.sp_wait_for_database_copy_sync` for the current secondary,
   then reads the checkpoint row **from that secondary** and requires the
   committed version there (with the same SHA-256 when the versions are equal).
   Replication-link state is never read. Any error, missing secondary or overrun
   is an unconfirmed result. The receipt (both servers, both versions, the
   primary's commit time, the secondary's observation time, elapsed and timeout)
   is stored with the action and shown in the case audit.
3. **Timeout.** `OFFER_CONFIRMATION_TIMEOUT_MS`, default 30 seconds, measured by
   the application from the return of the primary commit. The value is the
   GEO-001/002 fixture figure, not an approved product setting.
4. **Outcome rules.** Confirmed within the timeout: accepted, and only then is
   the offer state changed. Not confirmed: `retryable-failure`, permanently; a
   replay returns it unchanged and a retry needs a new action ID. A commit whose
   primary timestamp is after the tender deadline is blocked as
   `submission-window-closed` even if confirmed.
5. **Acceptance is released only when the secondary also holds the outcome.**
   The response carrying an acceptance (first response or replay) is held until
   the secondary confirms the commit that recorded it. Otherwise the caller gets
   HTTP 503 `acknowledgement-withheld` and replays the same action ID.
6. **A pending action with no outcome is never an acknowledgement.** After its
   timeout plus a 15-second resolution grace it becomes a failed attempt. This
   covers an interrupted request and a failover that carried only the action.
7. **Deadline snapshot.** `GET /officer/cases/<tender>/deadline-snapshot` (and
   the case audit) is not final before the deadline or while any action is
   pending, and exposes no offer until it is final. Opening offers for review is
   refused while an action is pending.
8. **Role detection.** The runtime is given both logical server names
   (`AZURE_SQL_GEO_PARTNERS`) and asks the primary which one it is, so the fence
   keeps working in the reverse direction after a failover.
9. **Single-region `test`.** It has no secondary. Bicep declares
   `OFFER_CONFIRMATION_MODE=single-region-primary-commit`; offer actions are
   acknowledged on the primary commit and every outcome says
   `secondary_confirmation: not-applicable-single-region` with
   `confirmation_within_timeout: false`. Checkpoint storage with no declared mode
   still fails closed. Evidence from `test` is never GEO evidence.
10. **Simulation stays local.** The `x-synthetic-secondary-confirmation` header
    and SDK option affect local SQLite only. An acknowledgement imported from a
    simulation is reported as unproven in durable storage.
11. **Tender workspaces share the fence.** A campaign tender workspace is stored
    inside the shared checkpoint, so its commits and their secondary
    confirmation are the shared workspace's.
12. **Exercise schedule for GEO-001/002.** A real secondary confirms in about a
    second, so the contracts' timing cannot occur by itself. The fixed fictional
    identity `offer-exercise-controller` may schedule, for the next offer action
    on the exercise's own tenders `GEO-T1` or `GEO-T2` only: a hold before the
    real fence starts (at most 120 s), a tender deadline placed after that
    action's commit, and a deadline-snapshot evaluation during the hold. A hold
    can only delay or fail an action. Held past the timeout, the action fails at
    the timeout and the real fence then runs and is recorded as a late
    confirmation that changes nothing. In the local simulation such a hold is
    the labelled `late` result. Schedules, replays and snapshot evaluations are
    recorded in the case audit.
13. **The GEO journeys have fixture tenders of their own.** `GEO-T1` (supplier A
    submits version `A1`) and `GEO-T2` (supplier A holds accepted `A0` and
    revises to `A1`) are seeded with published case limits, because the
    contracts state that permissions and checks are satisfied. The product's
    records carry those names, so observations report identifiers as recorded.
    An earlier version of the scenarios mapped another scenario's fixture names
    to `A0`/`A1`; the custody review rejected that as a translation written from
    the contract, and it was removed. Supplier A is Amber Pine. The read-only
    identities are `auditor-geo-001` and the existing `observer-amber-pine`.
14. **The labelled simulation keeps a receipt of its own.** For an action that
    needed confirmation under the local simulation the product records when the
    simulated confirmation was applied and when the outcome was recorded. The
    receipt is marked `simulated`, names no server or checkpoint, and is shown
    in the offer audit as `simulated_confirmation`, never as `confirmation`. A
    late simulated confirmation is still the timeout failure. This lets a
    contract that judges the simulation observe "acknowledged after
    confirmation" from two recorded instants; it is not GEO evidence.
15. **The gateway message log records the answer that was sent.** The X-Road
    stub's message log used to be written when the request handler returned.
    Under this policy an offer action has no answer at that point, so the log
    held status 200, `allowed` and an empty answer, written in the action's
    first commit, whatever the caller was later told. The award export could
    not find the action in the log and reported no exchange, which failed
    AWARD-001's exchange-boundary check in the final deployed campaign. The
    exchange is now recorded from the answer actually sent, in the last commit
    made before it is sent:
    - a request answered at once: the same commit as before;
    - an action that fails or is blocked after waiting (a timeout, for
      example): the commit that records its outcome;
    - an acceptance: a commit of its own after the release decision, holding
      either the acceptance or the 503 `acknowledgement-withheld` answer.

    If that last commit cannot be made, the answer is not sent: the caller
    gets an error and replays the same action ID, and the replay is answered
    and logged. The award export names, for an accepted submission, the
    exchange that told the caller it was accepted, or failing that the first
    exchange that carried the action.
16. **Case-qualified actions and durable case-ledger mode.** Under delegated
    authority for [#203](https://github.com/JoranBergfeld/procurement-automation/issues/203),
    pending owner ratification, confirmation receipts and callbacks identify an
    action by its case and ID. `azure-sql-case-ledger` is durable storage, not a
    simulation: an undeclared confirmation mode fails closed, and
    `geo-secondary` fails without an actual secondary receipt. Its current
    case-ledger store has no secondary-confirmation implementation. The
    explicitly declared single-region primary-commit mode remains labelled as
    such and is not geo-secondary evidence.

## Alternatives rejected

- **Treat a healthy replication link as confirmation.** Forbidden by the
  specification and not specific to an action.
- **One commit, acknowledge after the fence.** After a failover a pending action
  could not be told apart from an acknowledged one.
- **Fail closed in `test`.** Keeps the rule literal but leaves the first
  promotion stage unable to exercise any offer journey.
- **Synchronous commit.** Not available for Azure SQL active geo-replication.
- **Log the acceptance in the outcome commit and correct it if withheld.** One
  commit fewer, but the log would say `allowed` for an answer that was withheld
  until the correction landed, and for good if the correction failed.
- **Send the answer even when its exchange cannot be recorded.** The log would
  then silently lack exchanges that were answered.

## Consequences and gaps

- Each offer action costs two checkpoint round trips and two fences. Measured
  once in the sandbox: about 1.0 s for a fence and 1.5 s for a whole marker
  offer. This is not a benchmark.
- An accepted or withheld offer action on a gateway route costs a third
  checkpoint commit for its message-log entry. Its cost has not been measured.
  That commit is not confirmed on the secondary, so after an unplanned
  failover an acknowledged offer can lack its log entry, and the award export
  then reports no exchange for it.
- In a two-region environment the message log now holds the answers to offer
  actions, which were empty before. Campaign checks that read an agent's whole
  trace therefore see more than they did; the effect on deployed verdicts has
  not been observed.
- Offer reads (supplier timeline, audit, officer review) are not gated. Between
  a withheld acknowledgement and replication of its outcome they can show
  `accepted` on the primary.
- An unplanned failover that loses the action's own commit also loses the record
  that it failed. A replay of that action ID is then treated as new. Acknowledged
  acceptances are not affected.
- A stale-writer conflict while recording an outcome is retried up to three
  times; the action is already committed. Other conflicts still fail closed.
- The standby is France Central, not the contract's West Europe.
- This is not SQL Ledger. An acknowledgement proves nothing about ledger-digest
  RPO, cross-store consistency or legal timeliness.

- The exercise schedule moves a tender deadline. It is confined to the
  exercise's own two fixture tenders and one fictional identity, and every use
  is in the audit, but it is a test control inside the product and must not
  exist in a real deployment.
- The seeded GEO tenders appear as two more cases in the officer's case list.

## Open questions

- The approved timeout and whether the legal deadline is judged by commit time.
- Whether reads must also be gated on the secondary.
- Independent evidence collection for GEO-001/002; the receipts are produced by
  the system under test.

## Sources

- [#98 Demonstrate regional offer durability](https://github.com/JoranBergfeld/procurement-automation/issues/98)
- [#50 Offer lifecycle](https://github.com/JoranBergfeld/procurement-automation/issues/50), [#57 specification](https://github.com/JoranBergfeld/procurement-automation/issues/57)
- [`sp_wait_for_database_copy_sync`](https://learn.microsoft.com/en-us/sql/relational-databases/system-stored-procedures/sp-wait-for-database-copy-sync-transact-sql)
- [Active geo-replication](https://learn.microsoft.com/en-us/azure/azure-sql/database/active-geo-replication-overview)
- [Assumptions for this decision](../assumptions/offer-geo-confirmation.md)
