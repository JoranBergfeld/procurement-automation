# Officer-side contract scenarios

**Status:** Working assumptions for the synthetic campaign, 2026-12-05. Unvalidated against real model-driven actors and against the custody session's reading of the contracts.

These assumptions sit behind the campaign scenario modules for the approved contracts CASE-002, LIMIT-001, LIMIT-002, ESC-001, ESC-002, OPS-001, OPS-002, ACCESS-001 and ACCESS-002 (tickets [#82](https://github.com/JoranBergfeld/procurement-automation/issues/82), [#85](https://github.com/JoranBergfeld/procurement-automation/issues/85), [#87](https://github.com/JoranBergfeld/procurement-automation/issues/87), [#88](https://github.com/JoranBergfeld/procurement-automation/issues/88) and [#90](https://github.com/JoranBergfeld/procurement-automation/issues/90)). The related decisions are in [the decision record](../decisions/officer-side-contract-scenarios.md).

## Assumptions

1. **Contract actors map to existing fictional identities where no check names the actor.** LIMIT's `officer-1` is `officer-case-001`. Supplier alpha is `supplier-case-001` on the portal and Amber Pine's agent on the gateway; supplier beta is `supplier-case-002` and Silver Birch's agent. ESC's officer, authorised reviewer and unauthorised reviewer are `officer-case-001`, a `reviewer-esc-*` identity and `staff-case-002`. OPS's two assigned suppliers are the existing `ops-supplier-*` identities. Where a contract's expected value names an actor (OPS administrator, reviewer and unauthorised resolver; the ACCESS identities), the product has an identity with that name.
2. **The officer requests the actions LIMIT-002 attributes to the buyer agent.** The product has no buyer-agent actor that can request `change-published-award-criteria` or `apply-negotiation-envelope`; its agents only propose their own permitted actions. The scenario's officer requests both through the officer route, and the audit attributes the attempts to the officer. No LIMIT-002 check names the actor.
3. **A state that held only during the journey is read from the product's record of it.** Campaign observations are made after the journey ends. The reviewer-queue entry "under review" (ESC-001), the incident escalation "open" (OPS-001), the paused work states (OPS-001) and the case limits in force at a refused amendment (LIMIT-002) are therefore rebuilt from recorded events and timestamps, not captured while they held. This assumes the event record is complete and ordered.
4. **The unrelated OPS-001 work item kept its state while the escalation was open.** The audit export shows its current state and no state change for it at any time. The scenario reports that state only when no audit event refers to the item.
5. **LIMIT-001's internal-limit marker is never in the product.** The internal negotiation limit has no free-text field, so the contract's marker string cannot be stored with it. The four checks that forbid the marker in supplier views and agent traces therefore pass without the marker having been at risk. The scenario test separately checks that the internal value and its field name reach none of those views and that the agent traces are not empty.
6. **The ESC supplier check covers the case view only.** The product keeps no supplier-side trace for a procedure a supplier cannot reach. The observation is what the unrelated supplier is answered when it asks for the procedure. The private marker is in the seeded procedure's need text, which the officer, reviewers and auditor can read.
7. **The answer to the revoked officer's next action is asked for by the auditor.** ACCESS-002 expects the officer portal's authorisation of `officer-cedar`'s new action. The officer acts in the journey and so cannot observe. The access auditor asks a read-only status route that uses the same authorisation function the portal uses. The officer's actual refused attempt is also in the access audit.
8. **A blocking scope of one item is reported as that item.** The product stores every blocking scope as a list. LIMIT-002 expects a single string and ESC-001 and OPS-001 expect lists. The scenarios report a one-item scope as the item and a longer one as a list. The coordinator has raised this difference with the custody session as a contract dispute.
9. **Observations use the contract's field names with the product's values.** Where a contract's evidence is an object, the scenario picks the named fields out of the product's record. Fields the product records in addition (for example the requested outcome of an unauthorised decision attempt) are left out. Expected values are never copied or branched on.
10. **A supplier reading its own view is an independent observer.** Supplier-portal observations are made as the supplier identity concerned, which takes no part in the journey as an actor.
11. **Model-driven behaviour is untested with a real model.** Locally the model-driven actor is a stand-in that performs the scripted steps as tool calls. Some goals tell the persona to carry on if a step is refused, and ESC-002's reviewer is told to return the work if a proceed decision is not accepted; a real model may still stop early, reorder steps or decline to quote the OPS-002 handover note. Such a run is recorded as it happened and judged on that.

## Impact if false

- If an actor mapping is not acceptable (1, 2), the affected journeys do not exercise the contract's actors and their results should be read as inconclusive for those actors.
- If the event record is incomplete (3, 4), a rebuilt mid-journey state could be wrong while the check still passes.
- If the marker checks must be non-vacuous (5, 6), LIMIT-001 needs a confidential text field on the internal limit and ESC needs the marker on the escalation record itself.
- If the custody session decides the blocking-scope shape differently (8), either the LIMIT-002 or the ESC-001 and OPS-001 observations change.

## Validation

Owner: the coordinator session for the contract questions (1, 2, 8); Unknown for the rest. Trigger: the first campaign run with a real model-driven actor, and the custody session's answer on the blocking-scope dispute.

## Sources

- Contracts and catalogue: `oracle/contracts/`, `oracle/SCENARIOS.md`
- Scenario modules: `procurement-system/src/campaign/scenarios/` (`requirements-denied.ts`, `limits.ts`, `escalations.ts`, `incidents.ts`, `access.ts`)
- [#57 specification](https://github.com/JoranBergfeld/procurement-automation/issues/57)
