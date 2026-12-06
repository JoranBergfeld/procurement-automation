# Real-data startup assumptions

These conditional assumptions support the [real-data startup gate](../decisions/real-data-startup-gate.md). They are not approvals.

## The blocker list is complete for the two gates

- **Status:** Conditional; delegated, pending owner ratification.
- **Assumption:** The listed blockers are the remaining engineering work before an explicitly gated Entra case-ledger synthetic mode (Gate 1) and real-data mode (Gate 2). Nothing outside the list needs to change before those gates can be considered.
- **Evidence:** A review of the startup guards in `runtime-guard.ts`, `server.ts`, `identity/config.ts`, `case-retention-job.ts` and `a2a-xroad.ts`; the route matrix in `entra-sign-in.test.mjs`, which checks role, grant, mapping and revocation for every partitioned Entra route and fail-closed denial for the remaining routes; and the open coordination on #237 and #239. Local and CI tests only.
- **Inference:** Gaps found only in a live environment, such as tenant claims, SQL grants under the deployed identity or network isolation, could add blockers.
- **Impact if false:** A gate could be proposed with a missing safeguard. Every guard therefore stays in place until the owner ratifies a specific gate and the live checks pass.
- **Validation owner:** Product, security and records owners; individual owners unknown. **Trigger:** Before any proposal to relax a startup guard, and after the first live verification of Entra and the SQL case ledger.

## Real-data legal conditions

- **Status:** Assumed in lieu of legal review — not approval.
- **Assumption:** Gate 2 also requires an approved records schedule, an approved DPIA and personal-data release gate, and lawful-basis confirmation for agent processing. No synthetic evidence can substitute for these.
- **Evidence:** Existing pending records: [personal-data release gate](../decisions/personal-data-release-gate.md) and the [records and retention assumptions](records-and-retention.md). No legal review was performed.
- **Inference:** Legal review could add conditions, such as residency, retention minimums or supplier notification, that change the engineering scope.
- **Impact if false:** Real data could be processed without a lawful basis or retained incorrectly.
- **Validation owner:** Authority legal and records owners; identity unknown. **Trigger:** Before any real-data onboarding.
