# Supplier-side campaign observations

**Status:** Implementation assumptions for the synthetic system, 2026-12-05; unvalidated unless stated.

## Assumptions

1. **Offer version identifiers and status are not sealed content.** The officer offer register shows, before opening,
   which supplier has a current offer, its version identifier and how each attempt ended. The approved contracts ask
   for exactly this on the officer portal (for example REV-001 `revision-is-current`, MATCH-001
   `authorised-officer-observation`). Whether a real procedure allows an officer to know before the deadline that a
   named supplier has submitted is not established. *Evidence:* the contract checks. *Inference:* that this is
   acceptable for a sealed procedure.
2. **`view-case` is the contract's `read-tender`.** The gateway's read-tender operation requires the `view-case`
   grant, and the access audit records the action as `view-case`. *Evidence:* the product code and
   `procurement-system/README.md`.
3. **The labelled simulation stands for geo-secondary confirmation in the REV wording.** A confirmation recorded as
   `positive-simulated` or `positive-geo-secondary` counts as the secondary's confirmation. The contract phrase
   `accepted-after-geo-secondary-confirmation` is reported only when the receipt's two instants also show the order.
   In a local run that receipt is the simulation's own labelled one, so the phrase then describes the simulation, not
   a geo-secondary. The raw observation keeps the product's own label.
4. **A late simulated confirmation is the contracts' "late confirmation".** Evidence that names the outcome after a
   late confirmation is read only when the product recorded `late-positive-simulated` for that action.
5. **Amber Pine on `SYN-LIMIT-002` can play the REV contracts' Pine & Paat OÜ on lot 7 and lot 8.** The fixture has
   the same shape (an accepted first version and registered later versions), not the same names.
6. **The event history stays correct when an offer action takes two commits.** The triggers record the status change
   and the change of current offer whenever they are committed. *Evidence:* the geo-confirmation timeout test
   (`tests/end-to-end/offer-geo-confirmation.test.mjs`) reads the history after a timed-out action, its replay and an
   accepted retry against the modelled geo datastore. It has not been observed in a deployed environment.
7. **Keeping the gateway's returned tender content in its decision log is acceptable** for a case-independent gateway
   auditor in a synthetic system.
8. **A baseline entry is enough for offers that predate the history.** Their original acceptance is not in the history.

## Impact if false

1. The officer register would have to be withheld until opening, and the officer-portal checks of SUBMIT-002,
   REV-001/002 and MATCH-001 could not be observed before opening.
2. The AGENT-001 audit check would compare different actions.
3. and 4. The REV and SUBMIT-002 observations would describe the simulation, not a geo-secondary; they must then be
   judged only where the simulation runs.
5. REV observations would not be evidence for the contracts' fixtures.
6. Current-offer observations in a deployed geo environment could be wrong or missing.
7. The log would need to keep a hash only, and the AGENT-001 content check would lose its text.
8. History checks on data that predates the module would be incomplete.

## Validation

Owner: Unknown. Triggers: review of the offer register by the product owner before any non-synthetic use (1, 7);
contract review of AGENT-001/002 and REV-001/002 (2, 3, 4, 5); the first campaign run in a deployed geo environment (6).

## Sources

- [Supplier-side campaign observations decision](../decisions/supplier-side-campaign-observations.md)
- Contracts `oracle/contracts/{AGENT,SUBMIT,REV,MATCH}-00{1,2}.json`
- [#57 specification](https://github.com/JoranBergfeld/procurement-automation/issues/57)
