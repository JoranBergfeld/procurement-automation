# Regional recovery exercise

**Status:** Conditional assumptions for the synthetic sandbox, 2026-12-05. None
is validated for real use.

## Assumptions

1. **A planned failover is an acceptable exercise.** It shows the mechanics,
   the application's recovery and the survival of acknowledged offers. It does
   not show behaviour when the primary is unreachable. *Evidence:* Microsoft
   documents that a failover without data loss synchronises before switching
   roles and that a forced failover can lose committed transactions.
2. **Deactivating the primary application's revisions stands for a primary
   outage.** The region itself stays healthy, so network, DNS and platform
   failures are not exercised.
3. **A successful private journey means the workflow is restored.** It creates
   and reads a case, submits a marker offer and runs the evidence check. It is
   not the full procurement workflow.
4. **One sampled record indicates the recovery point.** A single ordinary
   record written shortly before the outage is looked for afterwards. This is a
   sample, not a bound.
5. **Marker offers represent supplier offers for durability.** They use the
   same lifecycle, fence and storage, but a fictional operator submits them
   without supplier gateway authorisation.
6. **The delegated instruction is the approval.** The sandbox runs and the
   qualification run of 2026-12-06 recorded the repository owner's delegated
   instruction as the business-owner approval and an agent as operator. No
   named human approved the specific failover.
7. **The qualification environment behaves like the validation group.** Same
   SQL design, different journey mechanism. *Evidence:* the exercise ran there
   once on 2026-12-06 and completed; discovery and log reading worked, and
   failover took 102 s against 54 to 82 s in the validation group. One run;
   prod-sim is still unverified.
8. **Evidence and decisions stay in one store.** The consistency check covers
   that store only. A separate evidence store would need the check extended
   ([research](../research/regional-failover-evidence-consistency.md)).

9. **A controlled-clock exercise may stand for DEPLOY-002's fixture.** The
   contract's times are fixed in January 2026, so no real exercise can produce
   them. The product's exercise logic on a simulated clock and simulated
   infrastructure is taken as the fair way to observe that contract. It says
   nothing about real recovery.
10. **The operator's type comes from the exercise definition.** In the
    controlled exercise the acting mock identity is recorded with the type its
    entry in the authorised list declares. Mock identities are impersonable.
11. **Reading the standby journey's output marks the workflow as restored.**
    The drill's recovery time ends when it has read a successful standby
    journey from Log Analytics, not when the journey finished. *Evidence:* in
    the qualification run that read came 413 s after the journey ended. The
    recorded time is therefore an upper bound on this run's recovery, taken as
    acceptable for a first measurement.

## Impact if false

- 1, 2: recovery time and offer survival could be worse in a real outage than the exercise shows.
- 3, 4: "restored" and "no loss observed" could hide unrecovered records.
- 5: a supplier-path defect could go unnoticed by the drill.
- 6: the exercise does not demonstrate the authorised-human control required before real use.
- 7: the first qualification run may fail on discovery or log reading rather than on recovery.
- 8: decisions could reference evidence that was not recovered without the check noticing.
- 9, 10: a DEPLOY-002 verdict would be read as recovery or attribution evidence, which it is not.
- 11: the recorded recovery time would overstate or, if the log source were ever faster than the workflow, misstate when service returned.

## Validation

Owner: Unknown. Triggers: the first exercise against prod-sim; any change
of the evidence store; before real use, an exercise with a named human operator
and business owner, and a decision on unplanned-failover testing.

## Sources

- [Regional recovery exercise decision](../decisions/regional-recovery-exercise.md)
- [#86](https://github.com/JoranBergfeld/procurement-automation/issues/86), [#28](https://github.com/JoranBergfeld/procurement-automation/issues/28), [#45](https://github.com/JoranBergfeld/procurement-automation/issues/45)
