# Agents-off comparison

**Status:** Partial synthetic implementation under delegation, pending owner
ratification. This is not an approval for real procurements or an established
comparison.

## Decision

New synthetic cases can record an agent-assisted or agents-off assignment at
creation. The officer can request independent random assignment with equal
probability, drawn on the server after input validation and recorded as
`randomised-50-50` in the same transaction as the case. A reason, responsible
human and time are recorded. The result cannot be changed through an exposed
route. The manual option remains `manual-non-randomised`; this method does not
claim that cases were matched.
Older creation clients retain their prior assisted behavior and are marked
`legacy-default`. Existing cases without an assignment remain unknown for
reporting rather than being backfilled as either arm.

An agents-off case starts with a human-authored requirements draft. The shared
government agent runtime refuses inference and application for that case, and
the supplier authorization boundary refuses registered agents, including the
local gateway and signed X-Road adapter. Human permissions remain unchanged.
These controls apply to the **case identifier actually presented** to each
boundary; they do not prove that an external supplier did not use an agent
outside the platform or use a human's credentials.

Campaign KPI exports additionally show recorded agent arms by persona mode,
with per-workflow sample counts and measurement coverage. A run is
unclassified if any linked fixture lacks an assignment, assignments conflict,
recorded agent activity is found in an agents-off run, or its activity
screening tables are missing. The older manifest
flag alone cannot establish a comparison. Existing persona-mode reports are
retained for compatibility. This screening does not prove complete monitoring
or establish comparability, matching or causality.

## Context and consequences

- [#13](https://github.com/JoranBergfeld/procurement-automation/issues/13)
  prefers randomisation only when lawful and feasible; otherwise cases should
  be matched with uncertainty disclosed. Following the owner's 2026-12-06
  direction not to block work on legal review, lawfulness and feasibility are
  assumed, not verified or approved; see the linked assumptions. Manual
  assignment is not the matching procedure.
- The random draw uses the platform's cryptographic random integer source.
  Assignments are independent, with no balancing or stratification. The
  selection of which cases enter randomisation is not protected against
  selection bias, and manual and legacy assignments can coexist with
  randomised ones. Arm reports do not currently separate these methods.
  Randomisation alone does not establish a comparable cohort or causality.
- Every case is still composed with separate, seeded limits and review
  fixtures. To let one assignment govern the whole workflow without waiting
  for [#146](https://github.com/JoranBergfeld/procurement-automation/issues/146),
  an officer links each tender identifier to the case it serves
  (`POST /cases/:ref/workflow-links`, audited). A linked tender inherits the
  case's assignment at the runtime, the supplier authorization boundary and
  offer review. A link is refused if the tender is already linked elsewhere,
  has its own assignment, or (for an agents-off case) already shows agent
  activity. Links cannot be removed through an exposed route. This is an
  interim binding; #146's authoritative case model should replace it.
- Binding is required before agents act. While a workspace holds any
  agents-off case, the runtime, supplier authorization boundary, offer review
  and requirements agent refuse agents (`unlinked-workflow`) on any reference
  with no assignment of its own or through a link, because it may serve that
  case. A refused attempt is not agent activity, so the tender can still be
  linked to the agents-off case. Without an agents-off case no reference can
  belong to one, and agents act as before. Consequence: cases created before
  assignments were recorded also lose agents in such a workspace until they
  are linked to an assisted case. Agent activity recorded before the first
  agents-off case existed still blocks linking that tender to it, so such a
  tender's run is left unclassified rather than counted in the agents-off
  arm.
- In the locally injected Entra case-ledger server, agent execution requires a
  governing assignment in shared, even when no agents-off case is visible.
  A reference linked to a different case is refused rather than routed across
  partitions. This is a conservative synthetic-only restriction; migration of
  prior partition-local assignments remains open. Executable Entra case-ledger
  startup remains refused.
- On an agents-off tender, agent offer review (`/start`, `/agent`) is refused
  and the officer records a manual review directly, without first needing a
  failed agent review.
- The campaign has a two-arm harness. Each tender that reaches a signed award
  (`open-two-suppliers`, `revision-withdrawal`, `late-offer-human-exclusion`)
  has an `-agents-off` counterpart with the same need, offers, assessments and
  award. In it the officer writes the requirements, answers clarifications
  and reviews offers herself, and the supplier's representative uses the
  portal. Both arms link their tenders to the need case, which adds one
  `workflow-links` stage to the three assisted scenarios so reporting can
  classify them. The off arm runs only with `CAMPAIGN_SCENARIOS=agents-off`
  or `comparison` (both arms); default selections are unchanged.
- The agent-guardrail probes (`policy-block-hostile`,
  `cross-supplier-signature`, `variants-unsupported`) have no counterpart:
  they test agent controls and stop before an award. The two arms therefore
  cover three of the six tender scenarios, and the assisted cohort is not
  the whole assisted campaign.
- The arms are paired synthetic scenarios, not a randomised cohort. Their
  differences describe these scripted paths, not agent benefit.
- Existing synthetic fixture journeys and contracts are unchanged. The new
  assignment and manual description tables are local workspace state, not the
  production ledger. The case mode cannot be switched by an exposed route.
- A local test is not a deployed campaign, independent audit, or legal
  assurance. No paid deployed campaign was run for this change; the live
  two-arm campaign waits for deployment.

## Open questions

- Product and measurement owners: choose and validate cohort selection,
  allocation, measurement coverage and contamination handling; trigger:
  before presenting a comparative result. Owners unknown where not assigned.
- Product owner: ratify or change this implementation, and replace workflow
  links with #146's authoritative case model; trigger: #146 integration.
- Campaign operator: run the `comparison` selection against a deployed
  environment once all code is merged and deployed.

## Sources

- [#148](https://github.com/JoranBergfeld/procurement-automation/issues/148),
  [#163](https://github.com/JoranBergfeld/procurement-automation/issues/163)
- [Synthetic tender campaign](synthetic-tender-campaign.md)
- [Agents-off assumptions](../assumptions/agents-off-comparison.md)
