# Bilingual workspace keyboard and accessibility checks

**Status:** Synthetic implementation decisions, 2026-12-05, taken under delegation for
[#101](https://github.com/JoranBergfeld/procurement-automation/issues/101) under
[#57](https://github.com/JoranBergfeld/procurement-automation/issues/57). The owner has not reviewed them.
Automated checks do not replace a specialist accessibility audit and do not establish WCAG 2.1 AA,
EN 301 549 or legal compliance.

## Context

The approved UI-001, UI-001-SUPPLIER, UI-002 and UI-002-SUPPLIER contracts describe officer and supplier
journeys in Estonian and English, with keyboard-only operation and reported barriers. The existing browser
test skipped unless a browser path was configured, checked accessible names and overflow on some pages,
and entered the supplier role by address rather than by keyboard.

## Decisions

1. **One browser test drives all four journeys by keyboard only.** Each role starts as a new visitor at
   `/workspace` with no session and no saved language, and uses only Tab, Enter, ArrowDown, Ctrl+A and typed
   text. Fixtures (cases, published limits, access grants) are provisioned over HTTP beforehand; that is
   setup, not part of a participant's journey.
2. **axe-core is the automated rule engine.** `axe-core` 4.14.1 (MPL-2.0) is a development dependency,
   injected into every visited page and limited to the rules tagged `wcag2a`, `wcag2aa`, `wcag21a` and
   `wcag21aa`. The test also checks accessible names from the browser's accessibility tree, the expected
   name of each essential control in each language, a visible focus outline at every stop, and reflow and
   clipping at emulated 200% and 400% zoom.
3. **Any finding fails the test.** A violation is fixed in the product or the test stays red. Items axe marks
   as needing manual review are kept in the evidence, not counted as passes.
4. **Language understanding stays inconclusive.** The contracts' `et-journey` and `en-journey` evidence
   requires a competent language reviewer. The test reports them as unavailable, so UI-001 and
   UI-001-SUPPLIER cannot pass on automated evidence. The qualitative rubrics have no judge either.
5. **The observer side reads the scoped audit exports.** Approval and signature records come from the
   separate auditor identities. A refused stale approval is driven in both languages to show that no
   completion is claimed and none is recorded.
6. **The test finds an installed browser and can be made mandatory.** It looks for Chrome, Chromium or Edge
   in their usual places, or `CHROME_PATH`. `REQUIRE_BROWSER=1` turns a missing browser into a failure.
   `BILINGUAL_EVIDENCE_DIR` keeps the step trace, check results and a screenshot per page.
7. **The pipeline produces the evidence.** `.github/workflows/workspace-accessibility-journey.yml` runs the
   test in the Chrome preinstalled on the GitHub-hosted Ubuntu runner, with the browser mandatory, and
   uploads the evidence. It has read-only access and no cloud identity.
8. **One product defect was fixed.** On a refusal page the language selector posted a return address that
   did not exist, so changing language there ended in an empty error. Refusal pages now return to the case
   or offer they concern.

## Consequences

- A new accessibility violation on a visited page fails `npm test` wherever a browser is installed.
- The contracts report `inconclusive`, not `pass`, until a language reviewer and a qualitative judge exist.
- Focus handling after a confirmation was left unchanged; see the open questions.

## Open questions

- After a confirmation the page reloads with focus at the start of the page. Whether to move focus to the
  outcome, and how to do so without stealing focus on ordinary page loads, is undecided.
- The legacy `/`, `/cases`, `/access` and escalation pages remain English-only and outside these journeys.
- No model-driven journey runs against the UI contracts.
- Evidence is a 30-day workflow artifact from the same application, not independently protected.

## Sources

- [UI-001 and UI-002 bindings](../../oracle/contracts/UI-080-journeys.md)
- [Accessibility observations and remaining barriers](../../procurement-system/docs/bilingual-accessibility.md)
- [Assumptions](../assumptions/bilingual-workspace-accessibility.md)
