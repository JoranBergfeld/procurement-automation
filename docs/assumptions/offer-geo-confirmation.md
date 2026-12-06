# Offer geo-confirmation

**Status:** Conditional assumptions for the synthetic sandbox, 2026-12-05.
Assumptions 1, 5 and 7 were observed in the isolated sandbox datastore and in
the qualification and prod-sim runtime probes; none is validated for real use.

## Assumptions

1. **The fence is a real secondary confirmation.** `sys.sp_wait_for_database_copy_sync`
   returning 0, followed by reading the committed checkpoint version from the
   geo-secondary, is taken to mean the secondary holds that commit. *Evidence:*
   Microsoft documents the procedure as waiting until committed transactions are
   acknowledged by the active secondary; the sandbox run read the same version
   and hash from the France Central secondary. *Inference:* that this is
   sufficient for the specification's "geo-secondary confirmation".
2. **Thirty seconds is a placeholder timeout.** It is the GEO-001/002 fixture
   value. No decision sets a product timeout.
3. **The application's clock may measure the timeout.** The window starts when
   the primary commit returns to the application. The receipt also carries the
   primary's and the secondary's own timestamps so the interval can be recomputed.
4. **Commit time decides timeliness.** An action is pre-deadline when the
   primary's clock, read just after the commit returned, is not after the
   deadline. Whether a legal deadline is judged this way is unverified.
5. **The runtime identity may run the fence.** It needs no grant beyond its
   existing `SELECT`/`UPDATE` on the checkpoint, because contained users
   replicate to the secondary. Observed in the sandbox with the runtime managed
   identity over private endpoints.
6. **Acknowledging on the primary commit is acceptable in `test`.** The
   single-region environment exists for functional journeys, and its outcomes
   are labelled as not geo-confirmed.
7. **Both regions keep a private route to both SQL servers.** The fence reads
   the secondary directly. Observed for the sandbox runners; the shared
   environments use the same peering and private DNS design; their runtime
   probes confirmed the fence after the first promotion of this change.

8. **The simulation's two instants are an honest order.** The labelled local
   simulation is synchronous, so "confirmation applied" and "outcome recorded"
   are two readings of the same clock within one request and can be equal to
   the millisecond. They show the order the code applies them in, not a
   confirmation by any second system.
9. **The message log need not be as durable as the acknowledgement.** The
   commit that records a gateway exchange is not confirmed on the secondary.
   The log is taken to be an observation of what callers were told, not part
   of the acknowledgement. Unverified with the product owner.
10. **An error and a replay are acceptable when an exchange cannot be logged.**
    The offer is already accepted and confirmed; the caller gets an error
    instead of the acknowledgement and must replay the same action ID. This
    prefers a complete log over a first-time answer. *Evidence:* a replay
    returns the recorded outcome in the tests against a modelled datastore.

## Impact if false

- 1: an acknowledged offer could be lost in a failover; no offer acknowledgement
  could be relied on.
- 2, 3, 4: actions could be accepted or failed against the wrong window; the
  deadline snapshot could include or exclude the wrong actions.
- 5, 7: every offer action in a two-region environment fails closed as
  `retryable-failure`.
- 6: `test` evidence would be mistaken for regional durability.
- 8: an ordering check judged on the simulation would be read as more than the simulation's own bookkeeping.
- 9: after a failover, exports that rely on the log would under-report exchanges for acknowledged offers.
- 10: a supplier client that does not replay on an error would not learn that its offer was accepted.

## Validation

Owner: Unknown. Triggers: the first promotion of this change to qualification
(the runtime probe reports the fence result for each environment); approval of a
product timeout; legal review of deadline timing before any real use; for 9 and
10, the first deployed campaign after the message-log change and a decision on
what the log is evidence of.

## Sources

- [Offer geo-confirmation decision](../decisions/offer-geo-confirmation.md)
- [#98](https://github.com/JoranBergfeld/procurement-automation/issues/98), [#50](https://github.com/JoranBergfeld/procurement-automation/issues/50), [#57](https://github.com/JoranBergfeld/procurement-automation/issues/57)
