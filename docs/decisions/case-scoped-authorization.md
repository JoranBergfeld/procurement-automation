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

Evidence packages collect records only for the requested case. Export refuses
previously released packages containing a record from another case or an
unknown source, rather than altering a released package or relying solely on
its manifest. Legacy offer evidence without a case key must match a record in
the requested case; award signatures must resolve to that case's award
decision. This is not a claim that packages contain every required record or
that their integrity is independently verified.

For partitioned supplier offer and response-SME routes, the shared store checks
the current account, case grant and supplier membership before the case store
is opened. The case handler receives only that principal, role, case and
organisation. Offer-view audit events remain in shared: after a successful case
read they are committed before the response, separately from the case commit.
The existing secondary-confirmation policy remains unchanged; a case-ledger
store without a geo-secondary fence does not provide geo-confirmation.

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
across newly scoped workflow families. A table-driven partitioned route matrix
(about 110 GET and POST case routes, five Entra roles) checks that anonymous
requests are refused, that permitted roles are not denied or left unrouted, and
that cross-case, wrong-role, incomplete-mapping and post-revocation requests
fail closed. The multi-case award export `/audit/award-cases/:group` remains
fail-closed until multi-partition reads exist. Entra register reports (outcomes
and business-case `kpi-view`/`audit-export`) are served through the
partitioned dispatch (#237) and need the reporting grant on `*` and on every
member case; other reporting routes stay denied. Authorized-use assertions check that a request is admitted, not every
handler's business outcome. No live Entra account, deployed authorization test
or production security assessment has been performed; these remain pending
post-deployment verification. [#203](https://github.com/JoranBergfeld/procurement-automation/issues/203)
remains open until its route-wide acceptance criteria are met.

The shared SQLite, checkpoint and workspace-ledger stores do not provide the
per-record retention, ledger encryption or row-level and replica-cache
isolation required by [#202](https://github.com/JoranBergfeld/procurement-automation/issues/202).
For a synthetic case-ledger server, read the current session, role and case
assignment from the shared store before opening a case partition. The
authoritative shared map, not a request-supplied partition ID, selects the
partition; absent, released and incomplete mappings fail closed. No account or
assignment rows are copied into a case partition. The permitted scope passed
to the case handler is restricted to that one reference.

The local HTTP/store integration currently covers assigned case and officer
workspace reads and queue, measurement context and case-scoped effort,
requirement edits and approvals, case-limit publication, amendment and
value checks, reviewer and supplier limit views, manual clarification
questions, reviews and disclosures, notice edit, validation and publication
requests, case audit evidence, case-scoped review-application reads and writes,
human escalation actions and reviewer queue, manual negotiation actions and
auditor and supplier correspondence, manual and scripted offer reviews and
award actions with their case-specific audits, and requirement, clarification,
negotiation, evaluation and audit-agent runs, decisions and application in
the locally injected case-ledger server. Evidence
delivery uses the current shared case grant and snapshots supplier membership
when registering an applicant. Its unfiltered request list combines only
assigned partitions; opaque request and package IDs are resolved only within
those partitions, with the same denial for an unknown or unassigned ID. A
missing or incomplete assigned partition makes the lookup fail closed.
Assigned suppliers can read and sign their own configured draft, submit an
offer, view their own offers and record or read response-specific SME
confirmations in the case partition. Their offer lists combine only assigned
cases with current shared membership and fail closed if an eligible partition
is unavailable. Offer-readiness, deadline snapshots, offer registers, supplier
history, offer audit, gateway audit and A2A audit use the same case partition
after a shared role and assignment check. Supplier history also checks current
membership. Case-access audit remains in shared. Gateway response records for
these routed requests are written to the case partition, not shared.
Shared membership and actor-kind snapshots preserve eligibility and historical
agent-versus-portal attribution without copying identity tables into the case
store; they are not atomic with the case read. Other unsupported observation
and global reporting routes remain denied. Synthetic shared reporting refuses
selected mapped cases after checking the reader's reporting assignment; it
does not calculate an aggregate from case stubs. Partition-aware cross-case
register reporting is served by the #237 dispatch; there is no grant
administration UI yet for Entra reporting grants (pending, gap).
The supplier record, download and timeline routes also require the current
shared case grant and membership before opening their case partition. The
case-local transparency delivery log stores the response bodies; its auditor
trace uses the shared membership snapshot. A denial before partition access
does not create a case-local delivery event. The separate privacy audit may
record that denial if enabled.
Review-application writes authorize
the case from the submitted form against the current shared assignment before
opening its partition; an application ID is resolved only within that case.
Supplier limit views and effort writes also check the current shared supplier
membership; effort uses the supplier's recorded organisation, not a submitted
organisation. Clarification publication snapshots the case's shared supplier
memberships during authorization and records those recipients in the case
partition; each later supplier read rechecks its current membership.
Negotiation positions use the same shared membership snapshot, and
correspondence audits report eligibility from shared. The snapshot and
partition commit are not atomic. Observed effort remains opt-in.
Cross-case and wrong-role requests are refused, and a revoked grant is refused
on the next request. The officer and reviewer queues read the current assignments
from shared, then read only those case partitions; they fail closed if any assigned partition is
unmapped, incomplete or released. This is not a cross-store atomic snapshot.
Escalation actions derive the case reference from the existing case-prefixed
identifier, check the reviewer's shared grant before opening the mapped
partition, and verify the stored escalation belongs to that case. The acting
role carried into the partition is recorded on escalation events, including
policy-blocked limits and clarification actions. The Entra route denies an
unauthorized request before opening the partition, so it does not add a
case-local rejected-decision event for that request; the separate privacy
access audit, when enabled, records the denial.
Negotiation policy blocks also retain the officer role in their escalation
evidence. Offer review and award actions use the same trusted scope; an award
policy block records the officer's role. The negotiation agent snapshots shared
supplier membership on application, rather than at proposal or approval.
Review and award data must already be configured in the case partition.
Publication still requires a current valid SDK result;
the partitioned test exercises its refusal for an inconclusive result, not a
successful SDK-validated publication. Notice-validation contexts are now
stored in the workspace and can contain buyer or contact information. A
minimal case partition does not automatically receive those contexts: creation
can derive measurement facts from a shared context, but later notice or agent
selection can use only contexts present in that partition. Migration and
case-scoped custody of existing contexts remain unresolved; they must not be
blanket-copied as case-free reference data. An officer can create a synthetic
non-model case in a minimal partition; the shared store receives the stub,
map, organisation ownership and agent assignment, including its supplied
reason. An explicit grant is still needed to open it. Model-driven and
randomised creation remain refused. The creation page offers agents-off mode.

Creation writes and verifies the case content before publishing its map.
The partition keeps hashes of the normalized request and original product
context; a retry after a lost map commit can publish only matching content
from the same actor, preserving the original context even if the shared
buyer profile changes. A different request or actor cannot adopt the orphan.
The receipt is not a real-data privacy or retention guarantee; its conditional
assumption is recorded separately. The locally injected audit, requirement,
clarification, negotiation and evaluation-agent integrations check shared
global and agent-wide pauses and local case pauses before inference and
application; they also check shared case pauses left by a legacy split. An
unavailable shared check fails closed. Agent assignments and workflow links
are shared authorization records. A partitioned run or application rechecks
the shared governing assignment; a missing assignment or a link to another
case is refused. New cases write the assignment with the shared map commit,
and their audit evidence reads it from shared. An agents-off assignment also
permits manual offer review without an automated attempt. The shared and case
checks are not atomic with inference or application; a concurrent pause or
assignment change can arrive after the check.

The #232 migration for case-scoped pauses is not yet merged. Already-mapped
cases whose assignment exists only in their partition need migration; agent
actions remain refused while shared has no assignment. Linked workflows are
not yet routed across case partitions, and partition-side guards against
writes to the shared authorization tables are not yet established. These
gaps and the inference journal fence remain unresolved. Remaining case
routes are denied rather than served from shared; unsplit legacy cases cannot
use these partitioned routes. Legacy split cases can also have clarification
recipient rows left in shared without an unassigned-table marker because those
rows have no case key or declared foreign key. Migration must move or refuse
those rows before Entra case-ledger startup can be enabled.
The existing tender partitions include unrelated synthetic seed data and are
not Entra case boundaries.

When privacy auditing is enabled, the shared audit attempt is committed before
case processing and its result is committed in shared after the case operation
and before the response is sent. The shared and case commits are not atomic:
a case mutation can commit before audit completion fails or the process stops,
leaving an incomplete audit attempt and no successful response. This is a
synthetic-only interim decision, not a real-use audit guarantee. The related
assumption is recorded separately.

The server binds each request's inference journal to the store it was routed
to (shared, tender partition or case partition), and one reconciler per store
recovers only the calls sealed as located there; unlocated calls stay open.
A safe in-flight completion fence remains open, and journal case-level row
security is tracked in #239; see the
[inference call decision](inference-call-ledger.md).
The executable still refuses Entra case-ledger startup. Case-scoped routing
for the remaining workflows, body and indirect identifiers, observed-effort
SQL key-shred integration and pre-existing history, journal lease and
retention gaps, and the separate X-Road adapter must be addressed before that
guard can be removed. Migration, backup/key custody and live qualification
remain open. See the [ledger retention decision](ledger-retention-and-isolation.md).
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
