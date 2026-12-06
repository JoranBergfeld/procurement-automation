# Regional recovery exercise and evidence-consistency check

**Status:** Synthetic implementation decision, 2026-12-05, made under delegated
authority for [#86](https://github.com/JoranBergfeld/procurement-automation/issues/86),
[#98](https://github.com/JoranBergfeld/procurement-automation/issues/98) and
[#28](https://github.com/JoranBergfeld/procurement-automation/issues/28). Run twice
against the isolated sandbox datastore group and once against qualification
(2026-12-06).
DEPLOY-002 and GEO-001/002 contract acceptance remain open.

## Context

The earlier recovery exercise deactivated the primary application and ran the
standby journey. It did not move SQL, so it could not show that an acknowledged
offer survives a failover, and it reported recovery point and submission
recovery as unknown. The qualification and prod-sim environments have a manual
SQL failover group (Sweden Central primary, France Central standby).

## Decision

1. **The exercise performs a real, planned SQL failover and failback.** It uses
   `az sql failover-group set-primary` without `--allow-data-loss`. A forced
   failover is not automated.
2. **Order of steps.** Check the designated primary holds the primary role; run
   the primary region's journey, which must acknowledge a marker offer; stop the
   primary application tier; fail SQL over; run the standby journey until it
   succeeds; require the marker offer with verified evidence, a new acknowledged
   offer and a consistent evidence check there; fail back; restore the primary
   tier; run the primary journey again.
3. **It stops rather than tidies up.** If nothing was acknowledged before the
   outage, nothing is failed over. If the standby does not serve the journey, or
   the acknowledged offer or its evidence is not found, SQL stays failed over and
   the primary tier stays stopped for investigation.
4. **Marker offers.** Journeys submit offers on a dedicated fictional tender
   (`SYN-RECOVERY-001`) through the ordinary offer lifecycle and geo fence, as
   the fixed fictional identity `recovery-operator-002`. They do not pass through
   supplier gateway authorisation. Every private journey run now does this.
5. **Recovery time** is measured from the injected outage to the first
   successful standby journey. **Recovery point** is sampled, not proven: one
   ordinary record written by the pre-outage journey is looked for afterwards.
   A planned failover synchronises first, so the result is reported as
   `no-loss-observed-in-planned-failover`, never as "met", and the recovery
   point of an unplanned outage is reported as not established.
6. **Attribution is recorded as it is.** The script requires
   `--operator-type human|agent` and the actual approval. It does not default to
   the contract's fictional operator or business owner.
7. **Evidence-consistency check ([research](../research/regional-failover-evidence-consistency.md)).**
   After failover and failback each region checks that accepted offers,
   completed reviews and officer assessments still have the evidence they
   reference, with the recorded content hash. An inconsistency is an evidence
   gap and blocks the failback. The check detects; it does not repair, and it
   is not a ledger verification.
8. **Two places to run it.** The qualification and prod-sim environments
   (Container Apps journey jobs, output read from Log Analytics) and the
   isolated datastore validation group (private container-instance runners that
   start the release on loopback). Both have been exercised.
9. **A real drill is measured evidence, bound to no contract.** DEPLOY-002
   fixes a controlled clock, so the custody review ruled that it is judged only
   on a controlled-clock exercise in the local simulation and is not judged in
   deployed profiles. The drill therefore writes its evidence labelled
   `measured-real-clock-drill`, and on request as a one-run campaign directory
   with no contract, which the campaign oracle step lists as unjudged. An
   earlier version emitted DEPLOY-002 observations from the drill; that was
   removed.
10. **Controlled-clock exercise for DEPLOY-002.** In the local simulation the
    product runs the same exercise logic on a simulated clock against simulated
    infrastructure: a failover group whose roles move when asked, and regional
    journeys that use the workspace's real offer lifecycle under the labelled
    simulation. The exercise definition (identities, who is authorised, the
    clock schedule, the seeded submission, whether recovery-point evidence
    exists) is an input file. For DEPLOY-002 it is authored from the contract by
    the oracle custody session and kept with the oracle's fixtures; the product
    and its tests contain none of the contract's values. Authorisation, approval
    order, the event record, elapsed time, met or unmet and the outcome are all
    produced by the product from events. The product refuses the exercise
    outside the local simulation, and both read-only views are labelled
    `controlled-clock-simulation`.
11. **Who acts.** A fictional controller opens the exercise from the prepared
    definition, the named business owner approves it, and an operator initiates
    the failover. The same three operations serve scripted and model-driven
    actors in the campaign scenario `deploy-002`, which runs in the `ci-local`
    profile only.

## Result of the two runs (isolated sandbox group, 2026-12-05)

Run 1: failover 82 s, failback 80 s; standby journey succeeded 261 s after the
outage. Run 2, with the final code: failover 54 s, failback 80 s; standby
journey succeeded 138 s after the outage. Both were planned, without data loss,
and most of the recovery time was starting a container-instance runner.

In both, the marker offer acknowledged about half a minute before the outage
was present afterwards with verified evidence, a new offer was acknowledged in
the standby region with the former primary confirming it, and all markers were
readable after failback. The evidence check existed only in run 2 and was
consistent in all three journeys. The group was left with its original primary.

While the drill still emitted DEPLOY-002 observations, the campaign oracle
judged run 2 as 5 checks passed and 8 failed, all eight against fixture values.
That comparison is why the drill is no longer bound to the contract.

## Result of the qualification run (2026-12-06)

Exercise `QUAL-RECOVERY-DRILL-01`, on the release built from main `eb519b5`,
with an agent session as operator and the owner's delegated instruction of
2026-12-05 recorded as the approval. Evidence:
[`docs/evidence/controlled-implementation/recovery-drill-QUAL-RECOVERY-DRILL-01/`](../evidence/controlled-implementation/recovery-drill-QUAL-RECOVERY-DRILL-01/summary.md).

- Planned failover 102 s, failback 63 s, both without data loss. The
  environment was left restored: original primary, primary revision active.
- The drill recorded 562 s from the outage to reading a successful standby
  journey. The journey itself finished 149 s after the outage and accepted a new
  offer 140 s after it; the rest was waiting for job output in Log Analytics.
- The marker offer acknowledged 622 s before the outage was present after
  failover with verified evidence, as was the sampled ordinary record. A new
  offer was acknowledged in France Central with the Sweden Central server
  confirming it. After failback all five earlier markers were readable and a
  new offer was accepted with `positive-geo-secondary`.
- The evidence-consistency check found nothing in any journey (22, 23 and 24
  decisions).
- All three journeys succeeded at the first attempt. Each journey's output took
  7 to 9.5 minutes to appear in Log Analytics, so the whole exercise took 32
  minutes and the primary application was stopped for 632 s.

## Consequences and gaps

- A real drill is not judged against DEPLOY-002. The contract's controlled
  clock, identities and outcome can only be met by the controlled-clock
  exercise, which shows the product's exercise logic and reporting, not
  recovery of real infrastructure.
- In the controlled-clock exercise both "regions" are one local workspace, so a
  submission is always found after the simulated failover. It cannot show
  replication, and the order "confirmed before acknowledged" rests on the
  simulation's own receipt.
- The DEPLOY-002 definition file is authored by the custody session and is on
  main at `oracle/fixtures/DEPLOY-002/controlled-exercise.json`. Run locally on
  main against that file and judged by main's oracle, the contract passed in
  both modes under the controlled-clock label. The model-driven run used the
  tests' scripted stand-in, not a live model.
- The drill's GEO evidence (`recovery.geo.*`) covers a marker tender, not the
  contracts' GEO-T1/GEO-T2 journeys, so the contracts' `recovered-after-failover`
  checks are not observed as written.
- No unplanned failover, no measured replication lag, no ledger digest, no
  second evidence store, no production SLA.
- While it runs, the environment's primary application is stopped. Do not run a
  tender campaign against the same environment at the same time.
- The Container Apps path (resource discovery, job start, Log Analytics read)
  has run once against qualification. It has not run against prod-sim.
- The drill's recovery time is measured to the moment it reads the standby
  journey's output, so Log Analytics ingestion delay is counted as outage. The
  failback also waits for that read, which keeps the primary stopped longer
  than the recovery itself needs. Reading job output from a faster source is
  not implemented.
- The qualification run was operated, approved on record and read by one agent
  session. It does not demonstrate an authorised-human control or an
  independent observer.

## Open questions

- Who owns the decision to resume work after an inconsistent evidence check.
- Whether a forced failover should ever be exercised in the sandbox.
- Approved recovery objectives; the 240-minute and 15-minute figures are planning targets.

## Sources

- [#86](https://github.com/JoranBergfeld/procurement-automation/issues/86), [#98](https://github.com/JoranBergfeld/procurement-automation/issues/98), [#28](https://github.com/JoranBergfeld/procurement-automation/issues/28), [#45 service window](https://github.com/JoranBergfeld/procurement-automation/issues/45)
- [Offer geo-confirmation decision](offer-geo-confirmation.md), [assumptions](../assumptions/regional-recovery-exercise.md)
- [Oracle custody decision](oracle-custody-and-held-out-set.md) and `oracle/README.md` for the evidence conventions and profiles
- [Active geo-replication: failover and forced failover](https://learn.microsoft.com/en-us/azure/azure-sql/database/active-geo-replication-overview?view=azuresql)
