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
- The campaign currently composes a created need case with separate, seeded
  limits and review fixtures. Assignment of the need case does not assign or
  protect those other identifiers. The campaign has **not** been adapted to
  run both arms and the same complete workflow manually; that needs a reliable
  case binding and manual routes, alongside
  [#146](https://github.com/JoranBergfeld/procurement-automation/issues/146).
  Until then, a full no-agent campaign and its KPI comparison remain open.
- Existing synthetic fixture journeys and contracts are unchanged. The new
  assignment and manual description tables are local workspace state, not the
  production ledger. The case mode cannot be switched by an exposed route.
- A local test is not a deployed campaign, independent audit, or legal
  assurance. No paid deployed campaign was run for this change.

## Open questions

- Product and measurement owners: choose and validate cohort selection,
  allocation, measurement coverage and contamination handling; trigger:
  before presenting a comparative result. Owners unknown where not assigned.
- Product owner: ratify or change this partial implementation and define how
  all lifecycle stages share one authoritative case; trigger: #146 integration.

## Sources

- [#148](https://github.com/JoranBergfeld/procurement-automation/issues/148),
  [#163](https://github.com/JoranBergfeld/procurement-automation/issues/163)
- [Synthetic tender campaign](synthetic-tender-campaign.md)
- [Agents-off assumptions](../assumptions/agents-off-comparison.md)
