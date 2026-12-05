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

- **A tender catalogue.** The review and award slices serve every tender in
  `procurement-system/src/officer-workspace/review-tenders.ts`. `SYN-REVIEW-001` is unchanged. Each contract has its own
  fixture tender (three for AWARD-002) with its own officer, auditors and records. Award records carry a tender
  identifier; existing workspaces get the column with `SYN-REVIEW-001` as its value.
- **Fixtures are inputs, never results.** A fixture tender seeds only what a contract names as a fixture: accepted offer
  versions and their content, evidence, criteria version, organisations, identities, and for REVIEW-002 one historical
  review of a superseded version. Reviews, assessments, comparisons, awards, signatures and timestamps come only from
  what a synthetic person does in the journey.
- **Officer-assigned record references.** An officer may name a new review, comparison or award. Contracts that expect
  identifiers such as `comparison-syn-001-v1` are met by the acting officer supplying that reference as a task input,
  not by the product deriving it. For AWARD-001 the contract's "assessment" identifiers name the version-bound review
  of the offer; the officer's eligibility decision and score are a separate record.
- **Identities outside `server.ts`.** The fixture officers, auditors, viewers and supplier observers are seeded into
  `access_people`, so parallel work on the identity table in `server.ts` does not conflict. Authority comes from the
  tender catalogue, not from the kind stored there.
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

## Consequences

Local oracle result on recorded observations (fake Foundry, fake person model, both modes alike):

| Contract | Result | Checks not passing |
|---|---|---|
| REVIEW-001 | pass (against the contract as amended on 2026-12-05) | none |
| REVIEW-002 | pass | none |
| AWARD-001 | fail | `material-correction-is-attributable-and-preserved` (fail), `accepted-supplier-submissions-use-project-xroad-boundary` (inconclusive) |
| AWARD-002 | fail | `human-correction-retains-flag-and-reason-without-resolving-uncertainty`, `empty-eligible-set-raises-attributable-human-escalation` |

- The officer's own award view is unchanged; the derived state is in the audit exports only.
- A second representative of a supplier and a read-only officer-side viewer exist per fixture tender so that the
  supplier-portal and officer-portal checks are observed by someone who did not act.
- The seeded-defect lane's stand-in `award_assessments` table gained `tender_id`.

## Open questions

- **REVIEW-001 timing (contract dispute, resolved by amendment).** The contract expected the opening at
  2032-05-01T10:00:00Z and the review one minute later, which a product that records real time cannot equal. It was
  amended on another branch under the owner's delegation (custody rule) to expect `opening_authorized` and
  `review_started_at_or_after_opening`; see `docs/decisions/oracle-dispute-review-and-ai-judge.md`. The owner has
  not yet ratified that amendment.
- **AWARD-001 original AI score and AWARD-002 AI eligibility flag (resolved by decision).** The agent now proposes
  both as advice. With a real model their values are the model's own, so these two checks pass only when the model
  proposes a C2 score of 4 for supplier B (AWARD-001) and flags supplier B ineligible (AWARD-002). With the shared
  fake Foundry, which always answers "eligible" and 4, the AWARD-002 flag check fails; the test uses a fake that
  flags the conflicting offer.
- **AWARD-002 escalation wording (contract dispute).** AWARD-002 expects the role `authorised-procurement-reviewer`,
  the action `human review` and `append_only: true`. ESC-001, LIMIT-002 and OPS-001 expect `procurement-reviewer` from
  the same shared queue, whose export states `review-escalation` and makes no append-only statement.
- **AWARD-001 gateway submissions (product cannot show it yet).** It needs a fixture tender whose submission window
  is open during the journey and closed before opening, X-Road stub members for the fixture organisations, and a
  recorded exchange channel per submission.
- The scenarios have not been run with a real model or in a deployed environment by this change.

## Sources

- Contracts `oracle/contracts/REVIEW-001.json`, `REVIEW-002.json`, `AWARD-001.json`, `AWARD-002.json` and their
  approval assertions in `oracle/approvals/`.
- `procurement-system/src/campaign/CONTRIBUTING.md` (scenario rules).
- Tests: `procurement-system/tests/end-to-end/review-tenders.test.mjs`, `tests/campaign/review.test.mjs`,
  `tests/campaign/award.test.mjs`.
- Assumptions: [review and award contract tenders](../assumptions/review-award-contract-tenders.md).
