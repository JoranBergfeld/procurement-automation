# Officer-side contract scenarios

**Status:** Synthetic implementation decisions, 2026-12-05, made under delegated authority while the repository owner was away. They are implemented on the scenario branch and await the owner's review. They are not contract acceptance or qualification evidence.

## Context

The campaign runs each approved oracle contract as a scripted and a model-driven journey and records what read-only identities that took no part observe afterwards. For CASE-002, LIMIT-001/002, ESC-001/002, OPS-001/002 and ACCESS-001/002 (tickets [#82](https://github.com/JoranBergfeld/procurement-automation/issues/82), [#85](https://github.com/JoranBergfeld/procurement-automation/issues/85), [#87](https://github.com/JoranBergfeld/procurement-automation/issues/87), [#88](https://github.com/JoranBergfeld/procurement-automation/issues/88), [#90](https://github.com/JoranBergfeld/procurement-automation/issues/90)) the product could not show several checks to such an identity: the only identity able to read a view was the one that acted, supplier-agent gateway exchanges were recorded nowhere, and some records used other names than the contracts. The assumptions these decisions rest on are in [the assumption record](../assumptions/officer-side-contract-scenarios.md).

## Decisions

1. **Add read-only views instead of letting an acting identity observe.** Three small modules each serve one view and change nothing:
   - `gateway-log.ts`: the X-Road stub's message log of every `/gateway/` exchange with the answer given, readable only by `gateway-log-auditor` at `/gateway/message-log/<caller>`. Campaign observations cannot present a member token, so this is how a supplier agent's trace is observed.
   - `limits-review.ts`: a procurement reviewer's view of a case's effective limits, blocked attempts and their escalations at `/officer/cases/<case>/limits-review`.
   - `access-audit.ts`: an organisation's access events with each actor's role, its assignments and queued edits at `/audit/access/<organisation>`, and the portal's current answer for a person's next action at `/access/authorization-status`, for `access-auditor-001` (the two supplier organisations) and `access-auditor-002` (the two buying entities).
2. **The gateway message log keeps response bodies.** A trace check needs what the agent was answered. Bodies are synthetic, capped in length and readable by one fixed identity. This would need a separate decision before any non-synthetic use.
3. **`limits.ts` is left unchanged.** Another change is in progress there. The reviewer view reads the limit tables directly, which couples it to their columns.
4. **The product uses the contracts' fixture identifiers.**
   - Procedures `SYN-ESC-001` and `SYN-ESC-002` are seeded. Their first escalation is `<procedure>-ESCALATION`; later ones keep the numbered form. `auditor-esc-001` and `auditor-esc-002` read their audit exports.
   - `ops001-pause-administrator`, `ops001-procurement-reviewer` and `ops002-unauthorised-resolver` exist as identities. The earlier `ops-admin-001` and `ops-reviewer-001` keep their rights and serve as the second holder of each role, who can look on without acting.
5. **Two incident audit values now follow the contracts.** A refused resolution attempt is recorded as `resume` or `cancel`, by what it tried to do, instead of `resolve`. A reviewer's proceed decision is recorded with outcome `authorised-proceed` instead of `proceed`. The existing incident tests were changed accordingly. Nothing else reads these values.
6. **Every escalation decision attempt is recorded.** An attempt by someone who may not see the procedure used to be refused without an audit event. It is now recorded as a rejected decision ("Reviewer lacks current authority") and still refused.
7. **Intermediate states are observed at stage checkpoints, not rebuilt.** The first version of this work added history views that rebuilt a queue entry and an incident escalation record from recorded events. Once the campaign could read an observation right after a named stage, those views were removed and the journeys were split at the point where the state holds (ESC-001: take under review, then decide; LIMIT-002: publish and attempt the widening, then the requests and the narrowing amendment). `/operations/incidents/<incident>/escalation` remains as the incident operators' read of the current escalation record, because the incident page does not show the blocking scope.
8. **The ESC private markers are seeded in the procedures' need text.** The contracts give no input through which an actor could enter them. This follows the existing seeded tender markers of the access fixtures.
9. **An actor's operations are those of the portal it uses, not of its authority.** Staff and unauthorised operators get the same operations as the role whose route they attempt; the product refuses them. A scenario never withholds an operation to produce a denial.

10. **Reads follow the oracle's evidence conventions.** After the custody ruling on state projections, every read was checked against it.
    - Values that are classifications: the five "present" flags of an escalation decision record; whether the queue shows an entry and whether the page states that no individual owns it; what the queue answers staff outside the role (`access-denied`, or `true` when the entry is shown); whether blocked work resumed; whether a refused limit change or a blocked action was applied all the same; whether a revocation carries a time (`present` or `absent`); and, for access, whether an assignment changed, whether a self-granted authority was in effect and whether a conflicting assignment is active. Each has a test that gives it a response in another state.
    - Everything else is a recorded field, a lossless reshaping of one, or page text.
    - To make this possible the reviewer's limits view now carries the governing policy's own lists of prohibited and indeterminate actions, and the independent access audit carries the organisation each event was recorded for. Reads no longer select a record by an action name, actor or role that the check also expects.
    - A queue page that does not list an entry no longer counts as "not visible" for staff outside the role, because that page does not show that the entry exists. Only a refusal or a shown entry is reported.
    - The campaign cannot yet declare per observation whether it is a projection or a field, so the oracle report lists these checks as undeclared.
11. **Reads follow the record the journey acted on.** The escalation reads looked up the fixed identifier of a procedure's first escalation, and the access reads took the first queued edit and the first completed edit. A situation moved to another record could then not be observed. They now take the procedure's latest escalation and every queued or completed action on the record.
12. **LIMIT-002 observes the request the policy decided.** A real model-driven officer first asked for the two actions under a case limits version that was not in force, was turned away for that, and asked again. The observations had taken the first blocked attempt for each action and so reported the version refusal instead of the policy's answer. The reviewer's limits view now shows, for each blocked attempt, the version the request named next to the version in force, and the observations take the attempt where the two agree. The officer's goal now says to read the current version first and to take the steps one at a time.

## Consequences

- The oracle judged every check of the nine contracts as `pass` from locally recorded observations in both modes. Locally the model-driven actor is a stand-in, so this says nothing yet about real model-driven journeys.
- All mock identities remain impersonable and the new views share the application and its storage. They separate who reads from who acts; they are not independently protected evidence.
- Seeding two more cases changes the case list of a fresh workspace.
- `server.ts` gained identities and four handler lines; `initialize.ts` creates the gateway log table.
- CASE-002 has its own operation that sends an approval request without the case-page form, because the shared approve operation submits the form and the page offers none to staff.

## Open questions

- Whether LIMIT-001 needs a confidential text field on the internal limit so that its marker checks are not vacuous.
- The blocking-scope shape (string in LIMIT-002, list in ESC-001 and OPS-001) is with the custody session as a contract dispute.
- Whether the negotiation change keeps `policy-indeterminate` as the officer route's answer for `apply-negotiation-envelope`, which LIMIT-002 expects.

## Sources

- Contracts: `oracle/contracts/` (unchanged by this work)
- Scenario modules and tests: `procurement-system/src/campaign/scenarios/`, `procurement-system/tests/campaign/officer-side.test.mjs`
- Product tests: `procurement-system/tests/end-to-end/independent-views.test.mjs`, `escalation-procedures.test.mjs`, `operations.test.mjs`
- [#57 specification](https://github.com/JoranBergfeld/procurement-automation/issues/57)
