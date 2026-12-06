# Case-scoped Entra authorization

**Status:** Partial synthetic implementation for
[#203](https://github.com/JoranBergfeld/procurement-automation/issues/203),
made under delegation and pending owner ratification. This is not approval for
real data or a production authorization boundary.

## Context and decision

The original Entra account directory bound people to fixture identities, some
of which have broad synthetic access. Provision each Entra object ID (`oid`)
instead as a new, application-generated `person-<UUID>` principal with one
Entra app role and, except for platform administrators, one organisation.
The principal cannot be supplied by the administrator. The token must contain
the recorded role, and the account and session must remain active.

Case access is a separate, explicit grant to the principal for its recorded
role and a case reference. Platform administrators provision accounts and may
grant or revoke case roles, but cannot read or act on cases. Institution
administrators may grant or revoke roles only for accounts in their own
organisation: buyer-side cases must have been recorded as owned by that
organisation, while supplier roles also require that organisation's existing
tender membership. For a buyer-side case with an owner, platform grants also
require the account and owner organisations to match. Platform administrators
may assign ownerless synthetic cases; that exception does not establish a
real-world ownership model.

An officer can create a synthetic case, which records the officer's
organisation as its owner, but the creator must receive an explicit grant
before opening it. Officers can edit and approve assigned cases; staff can read
assigned cases. Reviewers can read assigned cases and, as narrow exceptions,
review and decide human escalations and approve or reject evidence-package
release. They cannot edit or approve the underlying procurement or transfer an
escalation to a senior reviewer. Evidence release requires a different
application principal from the assembler; whether the principals represent
different people is not independently verified. Auditors can read the
implemented case evidence only for assigned cases. An assigned supplier
representative may view, simulate signing,
submit offers and confirm response-specific SME status only for its own
organisation and a tender in which it is a member. One supplier case grant
currently covers these actions; separate view and submission grants are not
implemented for Entra accounts.

Grant and revoke events are recorded with actor, case and role. A revocation
blocks subsequent requests, including when a previously issued session is
still active. A request that passed authorization before a concurrent
revocation may still finish; no transaction fence joins the authorization
check to all subsequent case writes. Disabling an account revokes its sessions
but leaves its case grants intact; re-enabling it restores any grants that were
not separately revoked. Administrators can revoke a grant while the account is
disabled. Already committed offer actions may still complete their existing
confirmation workflow; revocation is not a cancellation of committed work.

## Legacy-binding migration

On workspace initialization, accounts whose principals are absent from the new
principal directory are disabled and their sessions revoked. The old binding
is recorded as a legacy binding; it cannot be enabled directly or inherit case
grants. A platform administrator must explicitly reprovision the object ID
with a new role and organisation and then grant the required case access. If the
configured bootstrap administrator itself has a legacy binding and no
recognized platform administrator is registered, it can recover by signing in
with the platform role and the configured multifactor requirement. Repeated
initialization is idempotent.

The separate synthetic mock listener retains its fixture identities and broad
fixture officer behavior. The Entra listener does not accept fixture logins or
client-supplied fixture identities. This separation is for synthetic
demonstrations, not a substitute for real tenant isolation.

## Implemented boundary and remaining work

The Entra listener is deny-by-default. Scoped routes cover the case and officer
workspaces; requirements, notice and limits actions; clarifications,
negotiation, reviews and award; human escalations; case-scoped review
applications and evidence delivery; supplier observations and offer actions;
measurement context and effort; and selected case audit views. Lists and
indirect request, package and escalation identifiers are restricted to current
case assignments. Unsupported fixture-specific workflows and unfiltered global
reporting remain denied on the Entra listener. The synthetic harness retains
its fixture workflows.

Evidence packages collect award records only for the requested case. Export
refuses previously released packages containing award records from another
case, rather than altering a released package or relying solely on its
manifest. This is not a claim that packages contain every required record or
that their integrity is independently verified.

Offer actions are identified by `(case, action_id)`, not by a global action
ID. The same ID in another case is treated as fresh; reuse within a case still
replays the original outcome or reports a conflict for a different payload.
SME confirmations, protected evidence, geo-confirmation callbacks, history,
review and award views use the same case-qualified identity. This removes the
identified cross-case action-ID conflict signal without disclosing whether
another case used an ID. The decision is made under delegation and awaits
owner ratification; its interoperability assumption is recorded separately.

Existing offer actions and their evidence and confirmation receipts migrate
to composite keys on workspace initialization. Orphaned evidence or an
unrecognized schema stops migration rather than discarding records. A
schema-changing workspace-ledger commit carries a full live-row snapshot so a
primary-key rebuild can be replicated. Released historical evidence packages
are not rewritten: evidence without a case key can be exported only while its
action, evidence ID, content and hash can be matched to the requested case.

Local end-to-end tests exercise generated principals, legacy disablement,
cross-case denial, role limits, supplier membership, administration,
revocation and restart persistence, including authorized use and revocation
across newly scoped workflow families. They do not yet demonstrate authorized
use, wrong-role denial, cross-case denial and revocation for every case route.
No live Entra account, deployed authorization test or production security
assessment has been performed. [#203](https://github.com/JoranBergfeld/procurement-automation/issues/203)
remains open until its route-wide acceptance criteria are met.

The shared SQLite, checkpoint and workspace-ledger stores used by the Entra
HTTP listener do not provide the per-record retention, ledger encryption or
row-level and replica-cache isolation required by
[#202](https://github.com/JoranBergfeld/procurement-automation/issues/202).
Its separate opt-in case-ledger API implements synthetic encryption, scoped SQL
access and key expiry, but does not yet isolate individual Entra cases. The
existing tender partitions include unrelated synthetic seed data and cannot be
used as a case boundary. Safe Entra integration needs an authoritative shared
case map, case-scoped migration and seeds, and handlers that can use shared
authorization without omitting relevant records. Migration, backup/key custody
and live qualification remain open. See the
[ledger retention decision](ledger-retention-and-isolation.md).
Real-data mode and production startup remain refused under the
[personal-data release gate](personal-data-release-gate.md); completing this
partial authorization work does not change that gate.

## Open questions and sources

Owner ratification, legal and security review, verified organisation and case
ownership, auditor and cross-organisation access, action-level supplier
privileges, and an operational deprovisioning process remain open. The
[supporting assumptions](../assumptions/case-scoped-authorization.md)
distinguish implementation evidence from unverified interpretations.

Sources: [#203](https://github.com/JoranBergfeld/procurement-automation/issues/203),
[#202](https://github.com/JoranBergfeld/procurement-automation/issues/202),
[#130](https://github.com/JoranBergfeld/procurement-automation/issues/130),
the [Entra sign-in decision](entra-sign-in.md), and
`procurement-system/tests/end-to-end/entra-sign-in.test.mjs`.
