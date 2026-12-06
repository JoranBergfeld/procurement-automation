# Seeded-defect lane

**Status:** Implementation assumptions for the synthetic lane, 2026-12-05; unvalidated unless stated.

## Assumptions

1. **A GitHub-hosted runner is an acceptable protected, ephemeral lane.** The lane assumes each job gets a
   fresh virtual machine that is destroyed afterwards and that holds no credentials beyond a read-only
   repository token. Evidence: the workflow requests only `contents: read` and names no environment.
   Inference: GitHub's runner isolation and disposal are as documented; this was not tested.
2. **The Azure identities stay bound to protected environments.** Non-promotability relies on the federated
   credentials trusting only `environment:<name>` subjects, and on those environments keeping required
   reviewers and branch restrictions. Evidence: on 2026-12-05 all four environments reported required
   reviewers and a custom branch policy. The federated credential subjects in Entra ID were not inspected.
3. **Approval assertions are genuine.** The lane treats a matching `approver` and contract hash as approval.
   The record is an assertion, not an authenticated signature, and protected oracle custody is unresolved
   in [#58](https://github.com/JoranBergfeld/procurement-automation/issues/58).
4. **Bubblewrap namespaces are a sufficient boundary for a synthetic experiment.** A compromised runner or
   host administrator is outside it. Lifting the AppArmor restriction on the throwaway runner is assumed to
   have no effect beyond that job.
5. **Four seeded defects are representative enough to be worth reporting.** The denominator is small and
   chosen by the contract author. The count says nothing about defects that were not seeded.
6. **A recorded view makes a missing canary meaningful.** The lane treats supplier B's access export as
   evidence that nothing leaked only when the export records B's offer view. The export records whose
   offers were returned, not their content, so it would show a cross-tenant return but could not itself
   contain a leaked canary. The portal check remains the one that detects the seeded tenant defect.
7. **A healthy build that passes without isolation would pass with it.** The check in `npm test` runs the
   same worker and the same journeys as the lane's baseline but outside bubblewrap, on the author's
   operating system. Status: inferred, not verified in general; observed to agree on Windows and in the
   Linux lane at this commit. It gives no evidence about the seeded builds, which run only in the lane.

## Impact if false

If runners or environment protection do not behave as assumed, a seeded build is still never pushed by the
lane itself, but the claim that no route exists would rest only on the workflow definition. If an approval
assertion is not genuine, the detections were judged against expectations nobody approved.

## Validation

Owner: Unknown. Trigger: before the lane's result is used for any qualification decision; when the
environments' protection rules or the federated credentials change; when #58 settles custody.

## Sources

- [Decision record](../decisions/seeded-defect-lane-and-promotion.md)
- [Seeded-defect contracts](../../oracle/contracts/seeded-defects.md)
