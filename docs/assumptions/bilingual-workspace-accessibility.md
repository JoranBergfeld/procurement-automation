# Bilingual workspace accessibility checks

**Status:** Implementation assumptions for the synthetic browser journeys, 2026-12-05; unvalidated unless
stated. None of these is a compliance determination.

## Assumptions

1. **Automated rules cover only part of WCAG 2.1 AA.** The axe-core rules tagged for WCAG 2.0 and 2.1 levels
   A and AA are assumed to be a useful subset. Many success criteria cannot be tested automatically. A page
   with no automated violation is not shown to conform.
2. **Emulated zoom stands in for browser zoom.** The test sets the CSS viewport and device scale factor that
   200% and 400% zoom give a 1280 × 900 window (640 × 450 at factor 2, and 320 × 225 at factor 4). It does
   not operate the browser's zoom control. Inference: layout behaves the same; text-only zoom and operating
   system scaling were not exercised.
3. **Headless Chrome or Edge represents keyboard behaviour.** Key events are sent through the DevTools
   protocol. Other browsers, screen readers, voice control, switch access and mobile were not exercised.
4. **A visible outline of at least 2 CSS pixels counts as visible focus.** Its contrast against every
   background was not measured.
5. **The Estonian and English texts are correct and understandable.** No competent language reviewer has
   assessed them. The test compares control names with texts copied from the product's own wording, which
   shows consistency, not quality.
6. **Evidence from the same application is good enough to report, not to assure.** Audit exports are read
   through separate auditor identities, but those identities can be impersonated locally and the records
   are not independently protected.
7. **A language model at a keyboard is a stand-in participant, not a user.** It has no disability, no
   assistive technology and no experience of procurement. Where it is blocked, that points at something
   worth looking at; where it succeeds, that does not show a person would. One repetition per journey was
   run; nothing statistical is claimed. The served model's identity is whatever the provider reports and
   is not verified.
8. **Synthetic page text left the EU data zone in the first model-driven runs.** The persona deployment
   used on 2026-12-05 and 2026-12-06 was `GlobalStandard`. This was assumed acceptable only because every
   page holds fictional data. It would not be acceptable for real procurement content. By coordinator
   decision later runs use the EU Data Zone deployment, and the
   [region and data boundary decision](../decisions/azure-region-and-data-boundary.md) is unchanged.
9. **The new interface wording is unreviewed.** The refusal reasons, the "open the current version" link
   and the Estonian task texts given to model-driven participants were written without a language review,
   like the rest of the interface wording.
## Impact if false

If emulated zoom or headless input differs from real use, a person may meet a barrier the checks passed
over. If the wording is poor, a journey that completes may still be hard to understand, which is why the
language checks of the UI contracts are reported as inconclusive.

## Validation

Owner: Unknown. Trigger: a specialist accessibility audit and a language review before any use by real
officers or suppliers; a change of supported browsers or of the visual direction.

## Sources

- [Decision record](../decisions/bilingual-workspace-accessibility-checks.md)
- [Accessibility observations and remaining barriers](../../procurement-system/docs/bilingual-accessibility.md)
- [UI-001 and UI-002 bindings](../../oracle/contracts/UI-080-journeys.md)
