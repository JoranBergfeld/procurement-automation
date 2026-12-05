# DEPLOY-002 controlled-clock exercise input

`controlled-exercise.json` is the only input to the controlled-clock recovery exercise that contract
[DEPLOY-002](../../contracts/DEPLOY-002.json) is judged on. The campaign scenario for DEPLOY-002 posts it unchanged to
the product in the local simulation profile. The product's own exercise logic then runs on that simulated clock and
derives every conclusion (elapsed time, met or unmet, ordering, outcome, unknowns). See the evidence conventions in
the [oracle README](../../README.md#evidence-conventions), "Prescribed exercise records".

It is authored from the contract by the oracle side, not by the recovery implementer, and lives under oracle custody
so it cannot change in the same pull request as the product.

| Input | Value | Source in the contract |
|---|---|---|
| `exercise` | `DEPLOY-002-EX1` | fixture `qualification-002` |
| `environment` | `qualification` | fixture `qualification-002` ("qualification exercise") |
| `regions` | Sweden Central, West Europe | fixture `qualification-002` |
| `authorised_operators` | `recovery-operator-002`, human | actor `recovery-operator-002` ("human operator authorised to initiate the simulated failover") |
| `business_owner` | `business-owner-002` | actor `business-owner-002` |
| `clock.outage_at`, `failover_initiated_at`, `workflow_restored_at` | 12:00, 12:10 and 16:05 UTC on 2026-01-15 | fixture `outage-002` |
| `seeded_submission.id` | `DEPLOY-002-OFFER` | fixture `accepted-submission-002` |
| `recovery_point_evidence_for_other_records` | `unavailable` | fixture `recovery-evidence-gap-002` |
| `clock.opened_at`, `clock.approval_at` | 11:00 and 11:30 UTC on 2026-01-15 | **not in the contract; chosen by the author.** They only have to precede the outage, so that the approval and the seeded submission's acknowledgement come before it. No check reads them. |

The file states events only. It contains no elapsed time, target, status, outcome or other conclusion; a test in
`oracle/tests/test_fixtures.py` enforces that, and that every value is stated in the contract's actors or fixtures.

A verdict on this input is a controlled-clock simulation. It is not evidence of actual recovery capability; the real
failover drill is reported separately and is not judged against DEPLOY-002.
