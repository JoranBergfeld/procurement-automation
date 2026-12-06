# Review evidence delivery

**Status:** Planning assumptions for a synthetic procedure, 2026-12-05. Unvalidated. None is a legal finding.

These assumptions sit behind the [evidence delivery decision](../decisions/review-evidence-delivery.md) for [#53](https://github.com/JoranBergfeld/procurement-automation/issues/53). The [research](../research/review-evidence-delivery.md) separates what was read in the Act from what is assumed here.

Legal interpretations below are **assumed in lieu of legal review — not
approval**. The assigned-reviewer release mapping is a conditional synthetic
implementation choice, not evidence that a real reviewer has release authority.

## Assumptions

| # | Assumption | Evidence | Impact if false |
|---|---|---|---|
| 1 | A working-day term starts the day after receipt and ends on the last counted working day. | Inference. The Act gives the terms (RHS § 194(5), (9), § 193(3)) but the general counting rule was not read. | Computed due dates are a day early or late. A late date could cause a missed deadline. |
| 2 | Working days exclude Saturdays, Sundays and these Estonian holidays: 1 January, 24 February, Good Friday, 1 May, 23 and 24 June, 20 August, 24 to 26 December. | Not read in a primary source. Written from general knowledge. | A missing holiday makes the computed date too early, which is safe. A wrongly included one makes it too late. |
| 3 | The term counts from the receipt date that staff record, without adding the deemed-delivery day of RHS § 192(6). | Deliberately conservative reading. | If § 192(6) applies, the real deadline is one working day later than shown. No harm. |
| 4 | The buying entity may file its evidence with the review body outside this platform, and a staff record of that filing is acceptable internal evidence of delivery. | Not researched. The filing channel is unknown. | The delivery record has no evidential value, or the export format cannot be filed. |
| 5 | Treating all of another supplier's records as confidential, and withholding them from the party copy, is a safe default. | RHS § 110(5), § 46¹(2) and § 194(10) support protection. §§ 47(4) and 113(2) may require some disclosure. | The party copy withholds something the law requires the authority to disclose, or the review body expects the authority to justify each withholding. |
| 6 | A SHA-256 manifest computed by the same application is useful evidence of integrity for a synthetic exercise. | Project decision. The Act sets no format. | A real review body or court may need a qualified signature, seal or independent timestamp. |
| 7 | An assigned officer as assembler and a different assigned reviewer as release approver provide useful separation for a synthetic exercise. | The #203 implementation checks current case assignments and different principals, not distinct natural persons. Whether the authority's rules allow this role mapping is unverified. | A real release may need verified distinct people, a named signatory, legal reviewer or different delegation; the synthetic mapping must not be treated as approval. |

## Validation

- **Owner:** Unknown. A qualified Estonian procurement lawyer and the authority's records owner are needed.
- **Trigger:** Before any use with real procurement data, and again when the Act's wording changes. The wording read expires on 31.12.2026.

## Sources

- [Research: evidence delivery for procurement reviews](../research/review-evidence-delivery.md)
- [Riigihangete seadus, RT I, 03.07.2026, 7](https://www.riigiteataja.ee/akt/103072026007)
- [#42 transparency decision](https://github.com/JoranBergfeld/procurement-automation/issues/42)
