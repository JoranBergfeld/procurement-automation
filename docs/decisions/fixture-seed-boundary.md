# Fixture seed boundary

**Status:** Partial synthetic implementation under delegation for
[#146](https://github.com/JoranBergfeld/procurement-automation/issues/146),
pending owner ratification. This is not authorization for real data or a
claim that the issue's acceptance criteria are met.

## Context and decision

The access, case-limits, offer and supplier-observation initializers now
create their tables separately from their synthetic people, cases, permissions,
policies, offers and evidence. The existing synthetic workspace initializer
explicitly calls the corresponding seed modules in `src/campaign/fixtures/`;
the rest of the workspace still contains and seeds fixtures in product
modules. Consequently this is **not** yet a workspace-wide synthetic/test
profile. Other product modules still contain fixture-specific branches.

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
The synthetic confirmation-exercise controller can schedule only tenders
explicitly listed for that exercise.

Each extracted seed is versioned and applied once per workspace. On an
existing workspace, the first initialization adds the new configuration
records without overwriting existing rows; subsequent initializations do not
recreate deleted configuration or reverse revoked assignments. Future changes
that need to seed additional records require a new versioned migration, not
editing an already-applied seed and expecting it to run again. The
negotiation-case seed added on main also uses this mechanism so it cannot
restore removed offer memberships or negotiation grants on reinitialization.
Other, not-yet extracted initializers can still seed overlapping tables.

CI checks known fixture-identifier patterns against an exact, per-file
baseline and rejects increases relative to the pull request base. Removing a
reference also requires removing its baseline entry. The separate `--strict`
mode fails while any recognized product-path references remain. This is a
temporary ratchet, not the strict zero-fixture guard required by #146; it
cannot recognize every possible fictional name or fixture value.

## Consequences and remaining work

- At this revision, the ratchet records 123 recognized references in 15
  product files. Other fixture values and branches may not match the patterns.
- A test inserts a non-fixture case and its configuration directly into SQLite
  and exercises access, limits, a manually reviewed clarification, offer
  submission and scoped observations on that case. It does not establish that
  a user can create all configuration through the interface, or that review,
  award and all other journeys work on that case.
- Remaining modules still contain case, policy, identity and text fixtures;
  extract and profile-gate them, remove their fixture-specific authorization
  and routing, and compute reporting from product records. Switch CI to the
  strict check only after eliminating the exceptions and extending detection
  as needed.
- The full independent synthetic campaign and the #148 agents-off comparison
  remain unverified. Synthetic assignments and mock-member tokens do not
  establish real identity, authority or legal eligibility.

## Sources

- [#146 product/fixture decoupling](https://github.com/JoranBergfeld/procurement-automation/issues/146)
- [Agents-off comparison](agents-off-comparison.md)
- [Buyer clarification agent](buyer-clarification-agent.md)
