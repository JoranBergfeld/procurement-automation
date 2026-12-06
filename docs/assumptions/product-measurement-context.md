# Product measurement context assumptions

These conditional assumptions support the [product measurement decision](../decisions/product-measurement-context.md). They are not approvals or legal determinations.

## Self-declarations are useful for synthetic participation

- **Status:** Conditional; pending owner ratification.
- **Assumption:** A supplier representative's response-specific SME declaration is a useful synthetic participation indicator, provided unknowns and register discrepancies remain visible.
- **Evidence:** The synthetic workspace records who declared each response status and when. The default register adapter is unavailable, and a register check is stored separately from the declaration.
- **Inference:** A future authorised process might use declarations and independent verification to measure real SME participation; neither suitability nor legal criteria have been established.
- **Impact if false:** The indicator may misclassify suppliers and cannot support real participation claims.
- **Validation owner:** Product owner and procurement policy owner; **trigger:** before any real-user or policy use, define criteria, authority, verification, correction and retention.

## Procedure and buying-entity snapshots describe the intended grouping

- **Status:** Conditional; pending owner ratification.
- **Assumption:** For synthetic cases, the procedure selected at creation and the officer's buying-entity profile or known notice facts provide a useful workflow and buyer grouping. The fixed competitive and direct-award mappings are suitable for those synthetic examples.
- **Evidence:** The workspace records the source, method, actor and time for each case field; ambiguous procedures and missing buyer data remain unknown. The snapshot is not revised automatically after case creation.
- **Inference:** The chosen categories and derivations may generalise to real workflows; this has not been validated against applicable policy or later case changes.
- **Impact if false:** Reports can group a case incorrectly or misstate the eligible competition denominator.
- **Validation owner:** Product owner and procurement policy owner; **trigger:** before real-use measurement or when procedure, buying-entity or amendment rules are defined.

## A register integration can be established when needed

- **Status:** Unverified; no integration or permission is assumed to exist.
- **Assumption:** An authorised business-register source may eventually provide information suitable for the proposed SME verification.
- **Evidence:** The implementation has only an adapter seam and synthetic adapter tests; the default returns unavailable. No live source, access agreement, data-sharing terms or verification policy has been established here.
- **Inference:** A suitable source and permitted verification method may be obtainable.
- **Impact if false:** Register verification remains unavailable and reports must continue to label self-declarations and unknowns accurately.
- **Validation owner:** Data and integration owners, currently unknown; **trigger:** before deploying a live register check.

## Sources

- [#150](https://github.com/JoranBergfeld/procurement-automation/issues/150), [campaign measurement assumptions](campaign-measurement.md), [personal-data release assumptions](personal-data-release.md).
