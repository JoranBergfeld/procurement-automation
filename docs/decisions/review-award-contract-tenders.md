# Review and award contract tenders

**Status:** Synthetic implementation decision, 2026-12-05. Made under the owner's delegation while implementing the
REVIEW-001, REVIEW-002, AWARD-001 and AWARD-002 campaign scenarios for
[#96](https://github.com/JoranBergfeld/procurement-automation/issues/96) and
[#99](https://github.com/JoranBergfeld/procurement-automation/issues/99); awaiting the owner's confirmation. Not a
legal, compliance or acceptance determination.

## Context

The approved REVIEW and AWARD contracts compare observations with exact fixture values: offer versions such as
`SYNTH-OFFER-A-v2`, evidence references, criteria versions, organisations such as `supplier-syn-a` and officers such as
`fictional-officer-01`. The review and award slices served one hard-coded tender, `SYN-REVIEW-001`, with its own
identifiers and one officer. A campaign scenario may not translate identifiers or copy expected values, and AWARD-002
describes three separate cases that one journey must cover.

## Decision

- **A tender catalogue.** The review and award slices originally served the fixed tender catalogue; the fixture definitions
  now live in `procurement-system/src/campaign/fixtures/review-tenders.ts`. `SYN-REVIEW-001` is unchanged. Each contract has its own
  fixture tender (three for AWARD-002) with its own officer, auditors and records. Award records carry a tender
  identifier. The original default attribution for older workspaces is superseded by the #146 amendment below.
- **Fixtures are inputs, never results.** A fixture tender seeds only what a contract names as a fixture: accepted offer
  versions and their content, evidence, criteria version, organisations, identities, and for REVIEW-002 one historical
  review of a superseded version. Reviews, assessments, comparisons, awards, signatures and timestamps come only from
  what a synthetic person does in the journey.
- **Officer-assigned record references.** An officer may name a new review, comparison or award. Contracts that expect
  identifiers such as `comparison-syn-001-v1` are met by the acting officer supplying that reference as a task input,
  not by the product deriving it. For AWARD-001 the contract's "assessment" identifiers name the version-bound review
  of the offer; the officer's eligibility decision and score are a separate record.
- **Identities outside `server.ts`.** The fixture officers, auditors, viewers and supplier observers are seeded into
  `access_people`, so parallel work on the identity table in `server.ts` does not conflict. Under the partial #146
  amendment, authority also requires an active case-specific assignment and an eligible stored kind; see
  [Fixture seed boundary](fixture-seed-boundary.md). Missing configured review procedures fail closed, including
  for grouped audit exports, which require authorization for every configured member. This amendment awaits owner
  ratification.
- **Evidence the product can show honestly.** New read-only views: review requests made while sealed (with no context),
  per-offer review and eligibility state, a recommendation state with its blocking reason, rubric results per
  comparison, the deciding officer's role, one export for the AWARD-002 cases, and a supplier's own offers across
  tenders. The blocking reasons use the contracts' wording.
- **No scripted clock.** The product keeps recording real time.
- **Advisory AI score and flag (decided 2026-12-06 by the coordinating session under delegation).** The Evaluation
  agent now proposes an advisory eligibility flag and an advisory C2 score; see
  [Foundry agent runtime](foundry-agent-runtime.md). The AWARD observations read them from the review record.
- **Order, not instants, for REVIEW-001.** The observation for `opening-precedes-review` states whether the opening
  was authorised and whether supplier A's review started at or after the recorded opening, both read from the
  product's records. It is unavailable when either instant is missing.
- **Projections follow the oracle's evidence conventions.** Where a check describes a state in its own words, the
  scenario computes it from the read-only response alone. A statement that something did not happen (no agent
  decision, no misplaced signature, no award in a blocked case) is made only when the record it is about exists;
  otherwise the observation is unavailable. Tests show that another state reads differently. These projections are
  written by the same author as the product change and sit outside oracle custody.
- **A separate operation role.** Journeys on the fixture tenders use the campaign role `tender-officer`, whose
  operations name the tender, so a model-driven officer is not offered the demonstration tender's operations.

## #146 amendment: legacy award scope

**Status:** Decision under delegation, pending owner ratification. Existing
award rows without an established tender are not attributed to a fixture
tender. When the legacy table has no tender column, the migration adds a
nullable column and leaves old rows unscoped; case views exclude them. If a
populated table has the former default-valued tender column, initialization
stops because those values cannot prove the original attribution. It preserves
the rows rather than rewriting them. Empty tables with that default can be
migrated.

An authorised person must establish an evidence-backed scope and an approved
resolution before a blocked workspace can be reopened; a product route or
automated resolution for those records has not been implemented. This
amendment changes the earlier default-attribution decision, not the
independence or validity of historical award evidence. See
[#146](https://github.com/JoranBergfeld/procurement-automation/issues/146)
and [Fixture seed boundary](fixture-seed-boundary.md).

## Later decisions and rulings (2026-12-06)

Made by the coordinating session or relayed from the custody session, under the owner's delegation; all await the
owner's ratification.

- **Offers arrive through the gateway in AWARD-001.** The AWARD-001 fixture tender no longer seeds accepted offers.
  Its offer versions are drafts, its case limits are published as part of the fixture, and its submission window
  stays open for a set time after the workspace is seeded (600 seconds, or `SYNTHETIC_SUBMISSION_WINDOW_SECONDS` in
  the product's environment). Supplier agents propose, supplier representatives approve, and the approved submission
  goes through the supplier-agent gateway as the supplier's own X-Road stub member. The officer waits for the
  deadline on the product's clock and only then can open. The award audit export shows, for each accepted current
  submission, the exchange the X-Road stub's message log holds for it.
- **Officer-assigned record references are fair (custody ruling)**, on conditions that the product and tests meet:
  assigned at creation by the human who creates the record, used as the record's own identifier, refused when
  malformed or taken, unchangeable, and reported exactly as the read-only record shows them. A test runs the journey
  with other references and finds those in the evidence.
- **Escalations (custody ruling).** AWARD-002's expected role was amended to `procurement-reviewer`. The product now
  reports an open escalation's required action as `human review`, and the store enforces the append-only escalation
  record with triggers: history is never changed or deleted, the raising record is fixed, an escalation is never
  deleted, and nothing changes once a decision is recorded. The audit export states `append_only` only from that
  enforcement, and the scenario reports the escalation only when the export states it.

## Real-model findings and fixes (2026-12-06)

The first campaign run with a real Evaluation agent (workflow run 47593183996, `gpt-4.1-mini`, ephemeral product)
left the scripted AWARD-001 inconclusive and failed AWARD-002 in both modes. The run's artifacts hold no observation
values, so the causes were found by calling the same deployed model with the fixture offers and by running the
scripted journeys locally against it. Decided by this session under the owner's delegation; awaits ratification.

- **Cause: the agent's output failed validation.** The model often answered `completed` and still listed
  uncertainties, which the product refuses, so the review failed closed and every later step for that offer was
  refused. On the AWARD-002 offers 9 of 12 probe outputs were invalid. Two changes: the agent's instructions now state
  the rule the validator applies (any listed uncertainty means `uncertain`; agent version `evaluation@1.1.1`), and the
  AWARD fixture criteria, rubric and offers now state concrete quantities (memory, total price, delivery days) so a
  compliant offer leaves nothing open. After both, 25 of 25 probe outputs were valid.
- **Cause: failed output shown as advice.** An output that failed validation was still reported as the offer's
  original AI advice. The review history now shows advice only from runs that did not fail.
- **Cause: the scripted officer approved comparison advice unread.** Applying advice that lists uncertainties raises a
  blocking escalation, after which the comparison is no longer current and the award is refused. The officer persona
  (both modes) now treats comparison advice as optional: approve it only when it is available and reports no
  uncertainty, otherwise reject it and continue.
- **Not changed: the real model's flag on the conflicting offer.** For AWARD-002's conflicting evidence the model
  assesses `uncertain` and flags eligibility `unresolved` (5 of 5 probes and the local scripted run), not `ineligible`
  as the contract's fixture describes. The instructions were not steered toward "ineligible".
  `human-correction-retains-flag-and-reason-without-resolving-uncertainty` therefore fails with this model; whether
  the contract should fix the AI's flag at all is a question for the custody session.

Local scripted result with the real model after these changes: AWARD-001 pass (12 of 12); AWARD-002 fails on that one
check and passes the other ten.

## Consequences

Local oracle result on recorded observations (fake Foundry, fake person model, both modes alike):

| Contract | Result | Checks not passing |
|---|---|---|
| REVIEW-001 | pass (against the contract as amended on 2026-12-05) | none |
| REVIEW-002 | pass | none |
| AWARD-001 | pass | none |
| AWARD-002 | pass with a fake Evaluation agent that flags the conflicting offer ineligible | with the shared fake Foundry, `human-correction-retains-flag-and-reason-without-resolving-uncertainty` fails because that fake always flags "eligible" |

- The officer's own award view is unchanged; the derived state is in the audit exports only.
- A second representative of a supplier and a read-only officer-side viewer exist per fixture tender so that the
  supplier-portal and officer-portal checks are observed by someone who did not act.
- A scripted AWARD-001 run waits out the submission window, so it takes at least that long per mode.
- The append-only triggers also stop tests and tools from editing escalation history directly; two audit-agent tests
  that simulate tampering now remove the enforcement first.
- The seeded-defect lane's stand-in `award_assessments` table gained `tender_id`.

## Open questions

- **Real models.** AWARD-001's original C2 score for supplier B and AWARD-002's eligibility flag are the model's own.
  `gpt-4.1-mini` proposed 4 in every probe and flags the conflicting offer `unresolved`, not "ineligible" (see the
  real-model findings above). If the agent assesses any AWARD-001 offer as uncertain, the scripted journey ends
  incomplete; it has no manual-review fallback. AWARD-002 still asks the real agent to review offers that are not
  the subject of a case. Only local scripted runs were repeated after the fixes, not model-driven or deployed ones.
- **Submission window length.** 600 seconds is a guess at how long model-driven supplier stages need. If they overrun,
  later submissions are refused as late and the journey ends incomplete, which is the honest result.
- **REVIEW-002** still seeds supplier A's two offer versions and reads them through the gateway instead of submitting
  them in the journey.

## Sources

- Contracts `oracle/contracts/REVIEW-001.json`, `REVIEW-002.json`, `AWARD-001.json`, `AWARD-002.json` and their
  approval assertions in `oracle/approvals/`.
- `procurement-system/src/campaign/CONTRIBUTING.md` (scenario rules).
- Tests: `procurement-system/tests/end-to-end/review-tenders.test.mjs`, `tests/campaign/review.test.mjs`,
  `tests/campaign/award.test.mjs`.
- Assumptions: [review and award contract tenders](../assumptions/review-award-contract-tenders.md).
