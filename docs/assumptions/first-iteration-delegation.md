# First-iteration delegation

**Status:** Working assumptions made by the coordinating agent on 2026-12-05/06
while the repository owner was unavailable. None has been confirmed by the
owner. The decisions that rest on them are in
[Decisions made under the owner's delegation](../decisions/first-iteration-delegated-decisions.md).

## Assumptions

| # | Assumption | Why it matters | Evidence and uncertainty | Impact if false | Validation |
|---|---|---|---|---|---|
| 1 | "Clear all issues" means every open issue ends closed with a truthful comment, not that every acceptance criterion must be met first. | Several criteria need things an unattended synthetic run cannot supply: legal review, a second maintainer, a human language reviewer, a specialist accessibility audit. | The owner asked for the tracker to be cleared in one night and for decisions to be made without them. The specification plans a gap-finding round after this iteration. The owner did not say how to treat unmet criteria. | Issues were closed that the owner wanted kept open. Each can be reopened; the closing comment lists what is missing. | Owner, on reading the morning report. |
| 2 | The delegation covers approvals that the custody rules reserve for the owner: held-out sets, qualification settings and contract amendments. | Without them the oracle cannot judge the amended contracts and held-out evaluation stays inconclusive. | The owner said to make own decisions. They did not mention oracle approvals specifically. Every such approval is labelled as agent-made. | The labelled approvals are revoked and the affected results fall back to inconclusive. No product behaviour depends on them. | Owner ratifies or revokes each record under `oracle/approvals/`. |
| 3 | Accepting deployment cost covers new supporting resources and repeated runs, within the existing subscription. | Two registries, a judge deployment and a capacity increase were added, and the pipeline and campaign ran several times. | The owner said to deploy even though it incurs cost. No budget figure was given. Cost Management lags by a day or more, so the night's consumption was not visible when this was written. | Spending is higher than the owner intended. The added resources are listed and can be deleted. | Owner reviews Cost Management after 48 hours. |
| 4 | Approving environment gates in the owner's browser session is acceptable for all four environments, including repeated promotions of new commits. | Every promotion needs four approvals. | The owner asked for browser approval where pipelines need it. | None beyond the audit-trail point recorded in the decision record. | Owner. |
| 5 | The Sandbox subscription in the signed-in tenant is the intended target, and nothing outside the procurement resource groups may be changed. | The Azure CLI could reach other subscriptions. | The owner named the Sandbox subscription earlier in the same session. All commands were pinned to its id. | Unlikely; changes outside the procurement resource groups were not made. | Activity log of the subscription. |
| 6 | A separate agent session acting as dispute reviewer is an acceptable stand-in for the second person the custody rules call for, provided its rulings are labelled. | Contract amendments need someone other than the implementer to decide. | The solo-maintainer profile already accepts that separation of duties is not available. An agent session shares its model and instructions with the implementers. | The amendments lack independent review. This is stated in each record and in the known-gaps register. | A human reviewer re-reads the four amendments. |
| 7 | Scenario contracts that the owner approved before this run still express the owner's intent, so a failing or inconclusive verdict is reported rather than argued away. | It decides whether to change a contract or report a failure. | The owner approved 64 contracts by exact hash earlier. | A contract the owner would have amended is reported as failing. The failure is visible and the contract can still be amended. | Owner reviews the non-passing contracts in the closure record. |
| 8 | Model-driven results from one campaign per profile are illustrative, not statistical. | Model behaviour varies from run to run. | Across three pipeline campaigns the same contract passed in one run and was inconclusive in another. | A reader over-trusts a single pass. The closure record states the number of runs. | Repeat campaigns before any qualification claim. |

## Sources

- The owner's request of 2026-12-05 (session record).
- [Specification #57](https://github.com/JoranBergfeld/procurement-automation/issues/57).
- [Oracle custody and the private held-out set](../decisions/oracle-custody-and-held-out-set.md).
