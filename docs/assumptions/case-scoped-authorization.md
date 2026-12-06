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
