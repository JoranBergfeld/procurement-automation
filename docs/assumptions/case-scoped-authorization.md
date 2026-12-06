# Case-scoped authorization assumptions

These conditional assumptions support the
[case-scoped authorization decision](../decisions/case-scoped-authorization.md)
and [#203](https://github.com/JoranBergfeld/procurement-automation/issues/203).
They are not approvals or verified real-world controls.

## Organisation and ownership identifiers

- **Status:** Conditional; pending owner ratification.
- **Assumption:** A platform administrator can provision the correct
  organisation identifier for each account, and the creator's organisation is
  a suitable owner for a synthetic buyer case.
- **Evidence:** The application records the administrator-supplied organisation
  and the Entra officer's organisation at synthetic case creation. Tests check
  matching and cross-organisation denial; no external organisation or case
  ownership source is consulted.
- **Inference:** This mapping may be suitable for an eventual authorized
  real-use process. Its authority, correction process and handling of
  cross-institution reviewers and auditors remain unverified. Ownerless
  synthetic cases can be assigned by platform administrators only.
- **Impact if false:** An incorrect organisation can authorize the wrong
  institution or prevent a legitimate reviewer or auditor from access.
- **Validation owner:** Product owner and security/identity owners; individual
  owners unknown. **Trigger:** Before real use or broadening cross-organisation
  access, establish an authoritative mapping, change process and audit controls.

## Supplier authority

- **Status:** Conditional; pending owner ratification.
- **Assumption:** For the synthetic exercises, an existing tender membership
  plus a representative's case grant is a useful proxy for the authority to
  view, simulate signing and submit that organisation's offer.
- **Evidence:** Memberships and offers are synthetic fixtures; the implemented
  Entra route checks both the membership and the case assignment. There is no
  live supplier-eligibility or delegated-authority integration.
- **Inference:** A future process may need separate action-level permissions,
  verified representation and different participation rules.
- **Impact if false:** A representative could receive more actions than
  intended, or a legitimate supplier could be excluded.
- **Validation owner:** Procurement product owner and supplier/security
  authority; individual owners unknown. **Trigger:** Before real supplier
  onboarding or expanding the permitted offer actions.

## Case-qualified offer identifiers

- **Status:** Conditional; pending owner ratification.
- **Assumption:** Supplier and downstream integrations can identify an offer
  action using both its case and externally supplied action ID; global
  uniqueness is not required for interoperability or reconciliation.
- **Evidence:** The synthetic application stores and resolves the pair, and
  exercises same-case replay and different-case reuse. Existing action IDs
  are preserved by migration; this does not verify external clients.
- **Inference:** A future integration that relies on an action ID alone may
  need a contract change or additional case context.
- **Impact if false:** Receipts, evidence or retries could be attributed to
  the wrong case outside this application.
- **Validation owner:** Supplier integration and procurement product owners,
  unknown. **Trigger:** Before real supplier onboarding or external
  reconciliation against these identifiers.

## Approval duties and deprovisioning

- **Status:** Conditional; pending owner ratification and legal review.
- **Assumption (assumed in lieu of legal review — not approval):** An assigned
  officer may both edit and approve requirements and notices in the synthetic
  workflow. This is not a determination that the same authority or separation
  of duties is lawful or sufficient for real procurement.
- **Evidence:** Existing synthetic officer permissions permit both actions;
  reviewer and staff roles cannot edit or approve the procurement itself. The
  Entra tests exercise these application permissions, not legal authority.
- **Inference:** Real workflows may require independent approvers, additional
  restrictions or other roles; those requirements have not been established.
- **Impact if false:** The synthetic role model could be unsuitable or unsafe
  if carried forward unchanged.
- **Validation owner:** Procurement policy and legal owners, unknown.
  **Trigger:** Before approving a real-use role and approval model.

## Partitioned access auditing

- **Status:** Conditional; synthetic-only and pending owner ratification.
- **Assumption:** For the local synthetic integration, recording an access
  attempt and its final status in the shared store around a separate case
  commit is sufficient to exercise the routing boundary.
- **Evidence:** The implementation records the attempt before opening the
  case and completes it before sending the response. The two stores have no
  shared transaction, so a committed case mutation can outlive a failed
  audit-completion write or process interruption. Supplier offer-view events
  are also recorded in shared after the case read, before the response.
- **Inference:** A real-use audit may require an atomic or recoverable
  cross-store protocol; the present flow does not establish one.
- **Impact if false:** A successful mutation might have an incomplete audit
  event and no successful client response.
- **Validation owner:** Security and records owners, unknown.
  **Trigger:** Before removing the Entra case-ledger startup guard or
  approving any real-data audit architecture.

## Recoverable case-creation receipts

- **Status:** Conditional; synthetic-only and pending owner ratification.
- **Assumption:** Retaining partition-local hashes of the normalized creation
  request and original product context is an acceptable interim way to reject
  conflicting retries and resume after a lost shared map commit.
- **Evidence:** Local HTTP tests exercise recovery, a changed buyer profile,
  and rejection of different content or actors. The receipt is stored in the
  case partition and is not given a separate retention period.
- **Inference:** Hashes of low-entropy values can still be linkable or
  guessable; their custody and eventual deletion have not been qualified.
- **Impact if false:** Receipts or their historical keys could retain
  sensitive metadata longer than intended or permit inference about inputs.
- **Validation owner:** Security and records owners, unknown.
  **Trigger:** Before enabling real-data case creation or approving its
  retention and recovery design.

## Partitioned supplier-membership snapshots

- **Status:** Conditional; synthetic-only and pending owner ratification.
- **Assumption:** Shared membership and actor-kind snapshots taken with request
  authorization are sufficient for local synthetic clarifications, negotiation
  positions, evidence-delivery applicant registration, offer observations and
  the transparency auditor's participant list.
- **Evidence:** Clarification publication and negotiation positions write that
  snapshot as recipients in the case partition, and each supplier read checks
  its current shared membership. Evidence registration uses the snapshot to
  check the applicant. Offer observations use shared membership for supplier
  eligibility and shared actor kinds for historical agent-versus-portal
  attribution without persisting those identities in the case partition. The
  transparency trace likewise takes its participants from shared membership.
  These snapshots and the case operation are not one transaction.
- **Inference:** A concurrent membership change can make the recorded
  recipient list differ from membership at commit; legacy split recipients
  without case keys also need a migration fix.
- **Impact if false:** A recorded distribution or evidence applicant could
  omit or name an ineligible organisation, or an observation could use stale
  eligibility or actor-kind information. Historical disclosures could become
  unavailable or be attributed to an outdated membership.
- **Validation owner:** Procurement and security owners, unknown.
  **Trigger:** Before enabling Entra case-ledger startup or relying on this
  recipient and migration protocol.

## Partitioned agent pauses and assignments

- **Status:** Conditional; synthetic-only and pending owner ratification.
- **Assumption:** Checking shared and case-local pauses separately, and treating
  agent assignments and workflow links as shared authorization records, is
  sufficient for local synthetic agent-routing exercises while executable
  case-ledger startup is refused. Assignment and link reasons are free text
  and could contain case information; their placement in shared requires
  security and records validation before real use.
- **Evidence:** Locally injected audit, requirement, clarification,
  negotiation and evaluation-agent HTTP tests cover shared global and agent-wide pauses, local case pauses and
  assignment checks; a runtime test covers an unavailable shared check.
  Creation records its assignment in shared with the map. Requirement
  application uses a seeded, already-approved synthetic proposal because this
  test does not prepare the eForms SDK. The stores do not share an atomic
  fence; migration of old local assignments, case-pause migration and
  retention, partition-side authorization guards and linked-workflow routing
  are not established.
- **Inference:** A pause or assignment change after a check may not stop an
  in-flight call or mutation; a real-use design may need a cross-store fence.
- **Impact if false:** An agent might act after a pause or against the wrong
  governing assignment, or shared governance reasons and retained pause metadata
  might expose or outlive case information.
- **Validation owner:** Product, security and records owners, unknown.
  **Trigger:** Before enabling Entra case-ledger startup or real-data agent use.

## Reviewer exceptions

- **Status:** Conditional; pending owner ratification and legal review.
- **Assumption (assumed in lieu of legal review — not approval):** An assigned
  reviewer may decide a human escalation or approve or reject release of an
  evidence package assembled by a different assigned officer in the synthetic
  workflow. This does not establish legal authority or adequate separation of
  duties for a real procurement.
- **Evidence:** The Entra routes check the reviewer's current case assignment,
  and evidence release rejects the assembler's application principal as
  approver. Tests exercise those checks; they do not establish that distinct
  principals are distinct people or establish an authority's delegation.
- **Inference:** Distinct assigned principals may represent distinct people,
  but duplicate or shared identities are not checked. A real authority may
  require a different decision-maker, independent legal review or additional
  approval.
- **Impact if false:** The synthetic role mapping could let someone decide or
  release material without the necessary authority.
- **Validation owner:** Procurement policy, records and legal owners, unknown.
  **Trigger:** Before real-use approval or expanding reviewer powers.

Separately, the current disable/re-enable behavior assumes administrators know
that disabling suspends access and revokes sessions but does not revoke case
grants. **Evidence:** Existing grants return when the account is re-enabled
unless separately revoked. **Impact if false:** Re-enabling a person could
restore access that should have been removed. **Validation owner:** Identity
and security operations owner, unknown. **Trigger:** Before any real-user
onboarding or operational deprovisioning procedure.

## Sources

- [#203](https://github.com/JoranBergfeld/procurement-automation/issues/203),
  [#202](https://github.com/JoranBergfeld/procurement-automation/issues/202),
  [Entra assumptions](entra-sign-in.md), and
  [personal-data release assumptions](personal-data-release.md).
