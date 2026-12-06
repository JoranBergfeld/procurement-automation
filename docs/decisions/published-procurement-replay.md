# Published procurement replay

**Status:** Partial decision for
[#145](https://github.com/JoranBergfeld/procurement-automation/issues/145),
made under the owner's delegation on 2026-12-06 and pending the owner's
ratification. No historical procurement has been replayed. This is not a
licence, legal assessment, permission to process data or qualification of the
product.

## Context

The requested experiment follows a published procurement from the buyer's need
through platform publication, synthetic supplier responses, evaluation and an
award recommendation, then compares that recommendation with the published
outcome. The current campaign cannot demonstrate that chain on real content.

- A fresh synthetic workspace seeds two current, accepted offers for
  `SYN-REVIEW-001`. In `open-two-suppliers`, the response submitted during the
  run belongs to `SYN-LIMIT-001`, while the subsequent review uses those seeded
  offers in `SYN-REVIEW-001`. The review criteria are the placeholder
  "Synthetic specification and price criteria". This was checked against a
  fresh in-memory workspace and the scenario's operations.
- The review and award routes serve the fixture catalogue and reject criteria
  or a rubric that differs from it. Award comparison currently uses a single
  integer score from 0 to 5; arbitrary published scoring methods are not
  generally represented. An in-memory probe replaced the stored criteria and
  rubric with different synthetic text: review and comparison both returned
  `409` for unsupported criteria, and review made no inference call.
- The [workspace README](../../procurement-system/README.md) says to use
  fictional data only. The [personal-data release gate](personal-data-release-gate.md)
  keeps the supported mode synthetic-only; its startup guard does not inspect
  input content. The existing [campaign evidence store](campaign-evidence-store.md)
  is designed for synthetic data, not approved for historical procurement records.

The [source assessment](../research/published-procurement-replay.md) records
what was actually checked, including source-specific reuse terms and gaps. It
does not establish that every procurement or every potentially public record
has been examined.

## Decision

1. **Use the issue's request fallback rather than manufacture a replay.**
   Preserve the public-source assessment and the
   [draft enquiry](../research/published-procurement-replay-request.md), and
   track the remaining questions on #145. The draft is not sent and conveys no
   permission to obtain restricted material. This work uses only published
   public content; access to non-public material remains blocked and would
   require a separate owner decision and authorisation.
2. **Do not put replay data in this public repository.** No replay dataset or
   result has been created. Before a replay, the accountable owner must choose
   and approve an appropriate external environment and record a sanitized
   reference. The existing synthetic evidence registry is not assumed to be
   suitable. Do not copy supplier offers, procurement audit records, personal
   data or confidential source material into the repository, issue, PR or
   workflow artifacts.
3. **Keep source and simulation distinct.** Use only content confirmed to be
   public and reusable for the proposed purpose under its own terms. A
   synthetic response generated from published requirements is not a historical
   supplier offer. A difference from, or agreement with, a historical outcome
   does not by itself establish the system's accuracy: the competing offers,
   evaluation context and human decisions may differ. Record such limits rather
   than inventing missing inputs or an outcome.
4. **Leave related work with its owners.** Generalising product fixtures and
   runtime cases belongs to [#146](https://github.com/JoranBergfeld/procurement-automation/issues/146);
   real-data controls, legal assessment and retention belong to
   [#154](https://github.com/JoranBergfeld/procurement-automation/issues/154).
   The real-use system of record belongs to
   [#153](https://github.com/JoranBergfeld/procurement-automation/issues/153);
   external-baseline KPI ingestion belongs to
   [#149](https://github.com/JoranBergfeld/procurement-automation/issues/149).
   This record does not implement or approve any of them.

## Conditions for a future replay

- Identify at least one completed case whose relevant notice, original
  documents, amendments, criteria, scoring method and outcome are sufficiently
  available and whose source-specific terms permit the intended use. Document
  what remains unavailable and the date and version of each source.
- Obtain the necessary owner, legal, privacy and data-access decisions for the
  actual data and environment, including model processing and retention.
  Published or anonymised does not automatically mean unrestricted.
- Use a product path that binds the same case, published criteria and rubric to
  the offers submitted during that run, without seeded accepted offers. Keep
  human decisions distinct from advisory agent output and do not publish to TED
  or the register.
- Keep source and replay data outside the repository. Record the provenance and
  any comparison only in the approved environment; publish a sanitized
  reference and a statement of comparability and missing evidence.

## Verification

On the synthetic baseline, the existing scripted campaign test passed after
the pinned eForms SDK was prepared. Four targeted review-tender, deployment
and data-handling guard tests, and all 13 review and award end-to-end tests,
also passed. These checks exercise fictional data only; they do not demonstrate
a historical replay.

## Consequences and open questions

There is no end-to-end historical replay or outcome comparison yet, and no
external data location has been approved. The draft asks the Ministry of Finance
and RTK about public sources, terms and the process for any permitted
anonymised historical material; it does not request that records be sent. The
repository owner must decide whether and how to send it. The responsible data
and legal authorities, their conditions and a validation date remain unknown.

## Sources

- [#145](https://github.com/JoranBergfeld/procurement-automation/issues/145)
  and [the synthetic business-case validation](business-case-validation.md).
- `procurement-system/src/campaign/scenarios/tenders.ts`,
  `procurement-system/src/campaign/operations.ts`,
  `procurement-system/src/campaign/fixtures/review-tenders.ts`,
  `procurement-system/src/officer-workspace/reviews.ts` and
  `procurement-system/src/officer-workspace/award.ts`.
- [Public-source assessment](../research/published-procurement-replay.md) and
  [draft enquiry](../research/published-procurement-replay-request.md).
