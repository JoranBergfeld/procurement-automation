# Fixture seed boundary

**Status:** Synthetic implementation under delegation for
[#146](https://github.com/JoranBergfeld/procurement-automation/issues/146),
pending owner ratification, with acceptance and deployment evidence still
open. This is not authorization for real data or a claim that the issue's
acceptance criteria are met.

## Context and decision

The workspace initializer creates schema separately from synthetic people,
cases, permissions, policies, offers, contexts and evidence. The default
`empty` profile creates schema without synthetic seeds; an explicit
`WORKSPACE_PROFILE=synthetic` or `test` applies the versioned seed modules in
`src/campaign/fixtures/`. A workspace with recorded synthetic migrations
cannot be opened as `empty`. The existing deployment templates explicitly
select `synthetic`; the independent campaign and deployment of these changes
have not been run.

The local synthetic recovery probe's case and limits are seeded during
workspace initialization rather than lazily at the first marker submission.
This changes when that fictional case is present in the workspace; it is not
evidence of an actual recovery exercise.

Access case scope and content, mock members, the case's applicable limits
policy and limit permissions are read from records rather than fixture-name
branches. Supplier observation scopes and reader permissions are also
recorded rather than tied to named readers. A case must be configured and an
active assignment must authorize the requested action. Limit and observation
assignments must match the subject's recorded organisation and an eligible
role: officers manage limits, representatives read supplier limits, auditors
read case-limit and offer-history audits, and the designated reader roles
access gateway and offer-register views. These synthetic roles do not establish
real-world authority. Existing fixture grants and policy bindings are inserted
by the synthetic seed; creating and administering equivalent configuration
through the product remains open.

Offer submission, readiness, audit and deadline-snapshot routes select
configured tender records rather than fixture IDs. Their officer and auditor
views require active case-scoped assignments. The offer register also requires
an assignment for the requested case; an older wildcard grant is not sufficient.
The supplier workspace lists configured drafts that the representative may
view, rather than limiting the list to two fixture tenders. Entra accounts
also require their explicit case assignment and supplier membership.
The synthetic confirmation-exercise controller can schedule only tenders
explicitly listed for that exercise and assigned to that controller. A missing offer-procedure record is
reported as unavailable and prevents submission rather than implying readiness.

Gateway message-log and client-route views use recorded reader assignments
scoped by caller and view instead of fixed reader names. The synthetic seeds
retain wildcard caller grants for the existing campaign auditors; this is a
broad synthetic-only grant, not case-level or real-account authorization.

Review and award routes use stored tender configuration and active,
organisation-matched case assignments. Their fixture tenders are seeded from
`src/campaign/fixtures/review-tenders.ts`, not selected by fixture identifiers
in product routing. The designated officer remains required for changes, and
auditors need a separate case assignment. Published criteria and rubrics are
still checked against the configured versions and text before agent review or
comparison. This is a synthetic, limited scoring model, not approval of
arbitrary procurement criteria. Creating this configuration through the
product remains open. Real Entra account and case-scoped authorization is
separate work in [#203](https://github.com/JoranBergfeld/procurement-automation/issues/203).

Each extracted seed is versioned and applied once per workspace. On an
existing workspace, the first initialization adds the new configuration
records without overwriting existing rows; subsequent initializations do not
recreate deleted configuration or reverse revoked assignments. Future changes
that need to seed additional records require a new versioned migration, not
editing an already-applied seed and expecting it to run again. Each migration
and its marker commit together; a failed migration leaves no partial seed.
An existing populated workspace without a recorded profile cannot silently
open as `empty`; it requires explicit classification before initialization.
The first
application of a new migration cannot distinguish a never-provisioned grant
from one intentionally removed before that migration; the
[assumption record](../assumptions/fixture-seed-boundary.md) requires review
of an existing workspace before migration.

Case-ledger minimal partitions persist a seed-suppression policy. Reopening
one with a synthetic profile does not backfill unrelated fixtures, and asking
for minimal initialization of an already seeded workspace is refused.
Previously created, unclassified minimal partitions that recorded fixture
versions without applying them cannot be distinguished safely from seeded
legacy workspaces; they require explicit review before migration.

Notice validation contexts, recovery configuration, qualification,
transparency, incident and workspace access assignments are stored records
rather than fixture-specific routing. Notice validation events and accepted
requirement proposals bind to a hash of the active context; changed, revoked
or unbound contexts require a new validation or proposal. Legacy validation
passes without a context hash cannot authorize publication. A local pass is
not TED approval or legal assurance. The requirement version prefix may be
configured as fixture data, or derived from the case and prior version records;
the product does not strip a fixture suffix from arbitrary references.
Supplier transparency records combine stored snapshots with later scoped
operational events and disclosures. A matching snapshot digest covers its
case, organisation, scope and stored content; it is stored with that content,
not independent or immutable assurance. Completeness is an explicit
snapshot assertion and becomes unknown when later, unhashed evidence is
included.

Qualification-attempt metadata accepts bounded scenario identifiers rather
than a fixed list of campaign contracts. The supplied contract hash and
scenario remain caller-provided metadata; the resulting attempt remains
inconclusive until an independent evaluator assesses it.

KPI, outcomes and business-case reports read selected workspace records.
The generic `/reporting/views/<kind>/<dataset>/<surface>` views select kind
and dataset independently rather than branching on a contract identifier. An
item without a recorded case initiation is marked unavailable rather than
given an invented initiation. The outcome and business-case contract datasets
are not yet seeded, and the generic missing-data KPI records do not establish
the response-population completeness assumed by the legacy contract.

**Temporary reporting compatibility, pending owner ratification:** The
synthetic campaign retains the prior calculated contract snapshots under
`src/campaign/fixtures/` and reads them through
`/campaign/reporting/contract-views/<contract>/<surface>`. This restores the
historical synthetic journeys without claiming that the generic product views
can yet reproduce them. KPI timing and the other side's effort are planted;
the journey side's effort is taken from the actor's workspace declarations.
Outcome and business-case snapshots are closed fictional registers, not
operational reports. The adapter requires a persisted synthetic/test profile,
mock identity, wildcard reporting grant and permission for every snapshot
case; audit exports also require the audit grant. A case-level revocation
denies the whole snapshot. Empty or minimal workspaces and the Entra listener
do not expose it. A KPI snapshot is unavailable if its seeded cases or
missing-item record are absent, preventing collision with a pre-existing
non-fixture case. Snapshot routes do not accept case selection or historical
`as_of` parameters. This adapter is an explicit fixture dependency and is not
evidence that fixture decoupling is complete.

Locally, all 35 reporting-contract checks passed in both scripted and
stand-in model-driven modes; this is a compatibility check against existing
contracts, not an independent campaign or deployment result.

CI checks known fixture-identifier patterns in product source and fails on
every recognized occurrence, without a baseline. Synthetic campaign and
test-seed directories are excluded. This is a strict check for its defined
patterns, not proof that every possible fictional value or fixture-dependent
behavior has been detected. The #203 Entra account bootstrap creates distinct
principals instead of binding accounts to synthetic identities; synthetic
administrator names remain only in the campaign seed. The broader
no-fixture-identifier acceptance criterion is not yet established.

## Consequences and remaining work

- A test creates a non-fixture case through the interface, inserts its remaining
  configuration directly into SQLite, and exercises access, limits, a manually reviewed clarification, offer
  submission, scoped observations, scripted review and a simulated signed
  award on that case. It does not establish that a user can create all
  configuration through the interface, that agent-assisted review works for
  arbitrary criteria, or that all other journeys work on that case.
- The legacy award migration now refuses populated default-scoped tables whose
  attribution cannot be established and leaves rows from tables without scope
  unscoped. An authorized resolution is still needed; see the
  [award amendment](review-award-contract-tenders.md).
- Synthetic identity fixtures and their configuration are not a substitute for
  real-account, institution- and case-scoped authorization in #203. Existing
  clarification agent pins require qualification and an authorised human
  checkpoint; the [repin route](buyer-clarification-agent.md) is not implemented.
- The full independent synthetic campaign and the #148 agents-off comparison
  remain unverified. Synthetic assignments and mock-member tokens do not
  establish real identity, authority or legal eligibility.

## Sources

- [#146 product/fixture decoupling](https://github.com/JoranBergfeld/procurement-automation/issues/146)
- [Agents-off comparison](agents-off-comparison.md)
- [Buyer clarification agent](buyer-clarification-agent.md)
