# Supplier-side campaign observations

**Status:** Synthetic implementation decision, 2026-12-05, made under delegated authority for
[#91](https://github.com/JoranBergfeld/procurement-automation/issues/91),
[#93](https://github.com/JoranBergfeld/procurement-automation/issues/93),
[#95](https://github.com/JoranBergfeld/procurement-automation/issues/95) and
[#84](https://github.com/JoranBergfeld/procurement-automation/issues/84). Contract acceptance and qualification remain open.

## Context

The campaign runs each approved contract as a scripted and a model-driven journey and records what read-only identities
that did not act can observe afterwards. For AGENT-001/002, SUBMIT-001/002, REV-001/002 and MATCH-001/002 the product
had no such view for most checks:

- observations are taken once, after the journey, but many checks ask for the state after one particular action;
- the campaign's observers cannot call the supplier gateway, so nothing could be read on that surface;
- supplier representatives and administrators act in these journeys, so their own views are not independent;
- no officer view showed that an offer had been submitted before opening.

## Decision

1. **One read-only product module.** `procurement-system/src/officer-workspace/supplier-observations.ts` adds five
   `GET` views and nothing that changes an offer, a grant or a decision. Every other method is refused.
2. **Offer event history.** An `offer_events` table is written by SQLite triggers on the existing offer tables, in the
   same transaction as the change. It records each offer action, each change of its status and each change of a
   supplier's current offer. A replay of an action identifier is recorded by a one-line call in the replay branch of
   `offers.ts`. The views replay this history to report the current offer after each action, replay and conflict.
   Offers that were current when the history began appear as a `baseline` entry.
3. **Gateway read-decision log.** The gateway records every tender read it decides: agent, the agent's organisation,
   the X-Road member presented (or none), whether the request came through the X-Road stub, the outcome, the reason and
   the content it returned.
4. **Fixed read-only identities,** each limited to one kind of view: `gateway-auditor-001` (gateway decision log),
   `auditor-supplier-access-001` (access audit of a tender), `auditor-variants-001` (offer history of
   `SYN-VARIANTS-001`), `officer-offer-register-001` (offer register), and `observer-amber-pine`, a supplier
   representative who is never granted `submit-offer`. The existing case auditors read the offer history of their tender.
5. **Officer offer register.** `GET /officer/cases/<tender>/offer-register` shows, per supplier, the current offer
   version identifier and status and how each attempt ended. It never shows content, price, evidence or who signed.
6. **Fixtures.** The AGENT contracts' fictional suppliers, agents, administrators and tenders are seeded under the
   names the contracts use (`supplier-a`, `agent-a`, `tender-a` ...), with the contracts' canaries in the tender content.
   REV-001/002 run on the existing `SYN-LIMIT-002` fixture; the scenario states which product fixture plays which
   contract fixture (for example `offer-C-v2` is the contract's `offer-v2`). A value outside that table is reported
   unchanged, so a wrong version, supplier or signer cannot be renamed into the expected one.
7. **Words.** The product says `view-case`, `retryable-failure` with reason `secondary-confirmation-not-within-timeout`,
   and `action-id-conflict`; the contracts say `read-tender`, `retryable-failure-geo-confirmation-timeout` and
   `rejected-idempotency-content-conflict`. The scenario module holds this translation in one place. It is applied to
   what the product recorded and never consults an expected value. Where a contract describes a state in its own
   phrase, the module follows the state-projection rule in `oracle/README.md` ("Evidence conventions"): the phrase is
   given only when the view shows every part of it, every other state gets its own phrase, and too little shown means
   unavailable. `tests/campaign/supplier-projections.test.mjs` shows the other states for each projection.
8. **What is recorded.** An observation is always what the view showed. Evidence is reported unavailable only when
   the product cannot show it: when its name refers to a moment that did not happen in that run (after a timeout, after a
   late confirmation, after an accepted retry or withdrawal), when an order of two events is asked for and the product
   did not record both instants.
9. **Boundary probes come from the environment, not the persona.** In AGENT-002 the member mismatch and the direct path
   are produced by how the stage's actor is routed (another supplier's member, or no X-Road stub). The agent is only
   asked to read a tender. The direct-path stage is the contract's controlled bypass attempt and the only place where an
   agent's call skips the stub.
10. **Missed confirmation is an environment fault.** SUBMIT-002 and REV-002 declare
    `simulatedConfirmationFaults` (action identifier to `late`) on the scenario. The actor never chooses it. The campaign
    client applies it to the local simulation; a deployed environment ignores it.
11. **Who acts.** Supplier agents propose through the gateway and a supplier representative approves each exact
    proposal (SUBMIT, REV-002). In REV-001 and MATCH the representative acts in the supplier portal through
    `POST /supplier/cases/<tender>/offers`, with their own operations and role (`supplier-portal-representative`).
12. **One attempt per pair of stages.** In SUBMIT-002 and REV-002 every offer attempt is its own agent stage (one
    proposal) followed by its own representative stage (one approval, of the proposal with that attempt identifier),
    and each such stage may stop without holding up the next. The order of attempts that the contracts depend on is
    then fixed by the order of stages, not by what a model-driven actor chooses to do first. The first real-model run
    had a model-driven REV-002 whose content-conflict attempt was observed after a later attempt, and a model-driven
    SUBMIT-002 that stopped in a stage the rest depended on; the run's transcripts are not kept, so the exact cause was
    not seen.

## Alternatives rejected

- **Observe during the journey.** The runner observes once at the end, and an actor's own reading is not evidence.
- **Recompute past states from the final tables.** That cannot show a replay, and it could hide a current offer that
  was wrong for a while.
- **Write the history from `offers.ts`.** The offer lifecycle is being changed for geo-confirmation at the same time;
  triggers keep the history independent of that code and correct for a two-commit action.
- **Let the campaign observers use the supplier views of the acting identities.** They would not be independent.
- **A hostile persona or a bypass tool for supplier agents.** Every supplier-agent stage in every scenario would
  receive the tool.

## Consequences and gaps

- AGENT-001's agent stage runs through the Python supplier SDK (scripted as SDK calls, model-driven as the reference
  agent on Microsoft Agent Framework), and `permitted-sdk-route` is read from `/gateway/client-routes/agent-a`. The
  client hop is what the request declared about itself in a header; the gateway cannot verify which library made a
  request. The SDK accepts only a local origin, so the scenario is limited to the `ci-local` profile; where no Python
  runtime with the SDK is available the stage is incomplete and nothing is observed.
- "Acknowledged after confirmation" is read from the two instants of a confirmation receipt (when the confirmation
  was applied and when the outcome was recorded), never inferred from the outcome. The geo-confirmation path records
  a receipt, and the labelled local simulation records a labelled one of its own (`simulated: true`). Without a
  receipt, SUBMIT-001 `accepted-exact-signed-version`, the three REV-001 and the two REV-002 acknowledgement checks
  are inconclusive.
- REV-001 gave two checks the same surface and evidence name with different expected versions. This was reported as
  a contract dispute and not worked around. The contract was amended under custody to give each check its own
  evidence name (expected values unchanged); the scenario reports each action's own signature under those names.
- All MATCH-002 checks and two MATCH-001 checks describe the comparison of the two runs. They are declared as pair
  checks for the oracle step; the scenario only performs the journey.
- Where the fault cannot be applied (a deployed environment without a held geo fence), the timeout paths of SUBMIT-002
  and REV-002 do not occur, and their checks fail or stay inconclusive with what was observed recorded.
- A stopped variant submission is answered but not recorded by the product, so the variants audit shows no action.
- The views read the same application database as the product. They are separately scoped, not independently protected.

## Open questions

- Is the offer register acceptable before opening? See the [assumptions](../assumptions/supplier-side-campaign-observations.md).
- Should the gateway decision log keep returned content, or only its hash?
- Should a stopped variant attempt be recorded as an attributable event?

## Sources

- Contracts `oracle/contracts/{AGENT,SUBMIT,REV,MATCH}-00{1,2}.json` and `oracle/README.md`
- `procurement-system/src/campaign/CONTRIBUTING.md`
- [#57 specification](https://github.com/JoranBergfeld/procurement-automation/issues/57), [offer geo-confirmation decision](offer-geo-confirmation.md)
- [Reference supplier agent: authority and human approval](supplier-agent-authority-and-approval.md)
