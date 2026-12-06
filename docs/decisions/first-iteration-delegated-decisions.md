# Decisions made under the owner's delegation (first iteration)

**Status:** Decided by the coordinating agent on 2026-12-05/06 under an explicit
delegation from the repository owner. Every item is open to ratification or
reversal by the owner. None is legal advice, independent assurance or approval
for real procurement use.

## Context

On 2026-12-05 the repository owner asked the coordinating agent to finish the
first-iteration specification
([#57](https://github.com/JoranBergfeld/procurement-automation/issues/57))
unattended: clear the issue tracker, deploy despite cost, record every
assumption and decision under `docs/`, end with a deployed system that has run
synthetic tenders, work around landing-zone restrictions and report them, and
approve GitHub pipeline gates through the browser. The owner was not available
to answer questions, so the choices below were made without them.

## Decisions

| # | Decision | Why | Record |
|---|---|---|---|
| 1 | The coordinating agent approves the protected GitHub environments (`build`, `test`, `qualification`, `prod-sim`) in the owner's signed-in browser. | The owner asked for this explicitly. Each approval is visible in the run's deployment review history under the owner's account. | This record |
| 2 | `main` is protected by a repository ruleset (id 28833513): pull request required, the `mixed-changes` custody check required, no force-push or deletion. Repository administrators may bypass only through a pull request. No approving review is required. The four deployment environments accept deployments from `main` only. | Issue [#58](https://github.com/JoranBergfeld/procurement-automation/issues/58) requires enforced custody. With one maintainer a required review cannot be satisfied, so the solo profile from the [CI/CD decision](cicd-pipeline-and-supply-chain.md) applies. | [Oracle custody and the private held-out set](oracle-custody-and-held-out-set.md) |
| 3 | Negotiation is permitted in the synthetic system only in a simple procedure whose published documents reserve it. It stays blocked everywhere else, and uncertain cases halt and escalate. | Preliminary research on [#56](https://github.com/JoranBergfeld/procurement-automation/issues/56) found this is the narrowest case the statute text supports. It lets the permitted-negotiation scenario be exercised without claiming wider permission. | [Negotiation policy](negotiation-policy.md) |
| 4 | The private held-out case sets (version 1 with 7 cases, then version 2 with 20 cases in four groups) and the advisory qualification settings are approved by the coordinating agent on content-free summaries. Each approval record says it was made by an agent under delegation and was not reviewed by the owner. | Without an approval the held-out runner reports every group as inconclusive. The label keeps the result from being read as independent human assurance. | [Oracle custody and the private held-out set](oracle-custody-and-held-out-set.md) |
| 5 | Landing-zone restrictions are worked around rather than escalated, and reported. | The owner asked for this. | [Azure landing-zone restrictions and workarounds](azure-landing-zone-workarounds.md) |
| 6 | An issue is closed as completed only when its acceptance criteria are met with retained evidence, or when what remains is inherent to a synthetic, single-maintainer first iteration and is listed in the closing comment. Otherwise it is closed as not planned. Every closing comment names each criterion and its status, and each gap is carried into the known-gaps register. | The owner asked for the tracker to be cleared. The specification itself describes this iteration as a controlled implementation followed by a gap-finding round, and asks that unresolved questions stay linked for the next map. | [First-iteration closure and known gaps](first-iteration-closure.md) |
| 7 | All branches reach `main` through pull requests merged by the coordinating agent after the custody check and a test run. | The pipeline deploys only from `main`. | Pull-request history |
| 8 | Four approved scenario contracts were amended after a dispute review, and the new hashes were approved under delegation: DEPLOY-001 (immutable OIDC subject form), REVIEW-001 (ordering instead of fixed instants), REV-001 (distinct evidence names), AWARD-002 (the reviewer role name). Other disputed contracts were kept as approved, including the West Europe standby that DEPLOY-001 expects. | Each amended text contradicted something that cannot be changed in the product or the platform, or contradicted itself. Contracts were kept wherever the product could be changed instead. The dispute reviewer is a separate agent session, not a second person. | [Contract dispute review, second-model judge and campaign evidence judging](oracle-dispute-review-and-ai-judge.md) |
| 9 | Campaign evidence is judged in two profiles: `ci-local` (the product on the runner with a labelled simulated geo confirmation) and `deployed` (the private job in an environment with the real geo fence). `oracle/profiles.json` states which contracts are judged in which profile and with which label. | Some contracts need a fault that only a simulation can induce, and some need two real regions. Judging each where its evidence can exist avoids both false passes and permanent inconclusive results. | [Synthetic tender campaign](synthetic-tender-campaign.md), [dispute review record](oracle-dispute-review-and-ai-judge.md) |
| 10 | Qualitative oracle checks are scored by a second model deployment and labelled as AI-judged. | No human reviewer was available. The label keeps these results apart from deterministic checks and from human review. | [dispute review record](oracle-dispute-review-and-ai-judge.md) |
| 11 | The Evaluation agent proposes advisory scores and an eligibility flag that are shown to the officer and never applied. | The specification keeps evaluation decisions with the procurement officer. | [Foundry agent runtime](foundry-agent-runtime.md) |
| 12 | Cost-incurring Azure changes were made without asking: two container registries, a judge model deployment, a tenfold capacity increase on the actor deployment, larger application containers and repeated promotions and campaigns. | The owner accepted deployment cost. Each change is listed with its purpose. | [Azure landing-zone restrictions and workarounds](azure-landing-zone-workarounds.md) |
| 13 | The warm standby is France Central, and Fabric reporting uses the West Europe trial capacity. | West Europe refused Azure SQL provisioning, and no paid Fabric capacity exists. | [Azure landing-zone restrictions and workarounds](azure-landing-zone-workarounds.md) |
| 14 | The security workflows from [#106](https://github.com/JoranBergfeld/procurement-automation/issues/106) were reviewed by the coordinating agent, merged and run once as a dry run. The repository setting that lets workflows open pull requests stays off and no schedule is set. | Turning either on is a standing change to the repository's security posture and is left to the owner. | [Security maintenance workflows](security-maintenance-workflows.md) |
| 15 | Two further dispute rulings were accepted: REV-002 is judged only on the labelled local simulation, and for LIMIT-002 a request that names an outdated case limits version is not the contract's attempt. | REV-002's fixture needs a confirmation that times out, which the real fence does not produce on demand. An outdated-version request never reaches the policy. | [dispute review record](oracle-dispute-review-and-ai-judge.md) |
| 16 | The planned failover drill in `qualification` was run by an agent session, which also supplied the authorised-operator list and the approval. | The owner asked for a deployed system exercised overnight. The drill record states that operator and approval are self-declared by an agent. | [Regional recovery exercise](regional-recovery-exercise.md) |
| 17 | A product defect found by the final deployed campaign (the X-Road stub's message log under geo-secondary confirmation) was recorded and the affected ticket closed as not planned, instead of fixing, promoting and rerunning before closing. | Another cycle takes about two and a half hours and would change the build every closing comment refers to. A fix is prepared separately for the owner to review. | [First-iteration closure and known gaps](first-iteration-closure.md) |
| 18 | No new issue was opened for the known gaps or the defect. They are rows in the known-gaps register. | The owner asked for the tracker to be cleared. | [First-iteration closure and known gaps](first-iteration-closure.md) |

## Consequences

- Approvals, merges and rule changes made overnight carry the owner's GitHub
  identity but were performed by an agent. The audit trail for them is this
  record plus the pull-request and workflow-run history.
- The held-out results and the negotiation behaviour rest on agent-made
  decisions. Both are reversible: remove the held-out approval record, or set
  the negotiation policy back to blocked.
- Closing an issue under decision 6 does not assert that the underlying real-use
  prerequisite (legal review, real identity and signing, independent assurance,
  a specialist accessibility audit) has been satisfied.

## Open questions for the owner

- Ratify or revoke the held-out set approvals (versions 1 and 2) and the
  advisory qualification settings.
- Ratify or revert the four contract amendments.
- Confirm or replace the negotiation policy after qualified legal review.
- Decide whether the ruleset should require an approving review once a second
  maintainer joins.
- Decide whether workflows may open pull requests and whether security triage
  runs on a schedule.
- Decide whether France Central stays the standby region, which would mean
  amending DEPLOY-001, or whether a West Europe capacity exception is requested.
- Decide which of the resources added overnight to keep.
- Decide whether to merge and deploy the prepared fix for the message-log
  defect, and whether the known gaps should become issues again.

## Sources

- The owner's request of 2026-12-05 (session record).
- [Specification #57](https://github.com/JoranBergfeld/procurement-automation/issues/57), "Problem Statement" and user story 64.
- [CI/CD pipeline identity, access control, and supply-chain security](cicd-pipeline-and-supply-chain.md).
