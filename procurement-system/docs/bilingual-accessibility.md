# Bilingual review centre: accessibility observations

These are automated checks on synthetic journeys. They do not replace a specialist accessibility audit and do not establish WCAG 2.1 AA, EN 301 549 or legal compliance. No competent language reviewer and no qualitative design assessment were available. See the [decision record](../../docs/decisions/bilingual-workspace-accessibility-checks.md) and [assumptions](../../docs/assumptions/bilingual-workspace-accessibility.md).

UI-001, UI-001-SUPPLIER, UI-002 and UI-002-SUPPLIER have maintainer approval assertions for their exact contract hashes. The assertions are not authenticated signatures.

## What the browser test does

`tests/end-to-end/bilingual-browser.test.mjs` starts the real portal on loopback with an in-memory database and drives a headless Chromium-based browser with the keyboard only: Tab, Enter, ArrowDown, Ctrl+A and typed text. There are four journeys, each starting as a new visitor at `/workspace` with no session and no saved language:

| Role | Language | Fixture | Journey |
|---|---|---|---|
| Officer | Estonian (default) | `CASE-001-SYNTHETIC` | Enter as officer, open the case, attempt to approve a version another session has just changed (refused), return, correct the quantity, approve the new version |
| Officer | English (selected by keyboard) | `CASE-002-SYNTHETIC` | The same |
| Supplier | Estonian (default) | `SYN-LIMIT-001` / `offer-A-v1` | Enter as supplier, open the draft offer, simulate signing, submit |
| Supplier | English (selected by keyboard) | `SYN-LIMIT-002` / `offer-C-v2` | The same |

Cases, published limits and access grants are provisioned over HTTP first. That is setup, not part of a journey.

On each of the 20 pages visited, the test runs:

* the axe-core 4.14.1 rules tagged `wcag2a`, `wcag2aa`, `wcag21a` and `wcag21aa`;
* an accessible-name check on every button, link, text box, spin button, combo box and checkbox in the browser's accessibility tree;
* the document language and a non-empty title;
* reflow and clipped controls at emulated 200% and 400% zoom of a 1280 × 900 window (the CSS viewport and device scale factor that zoom produces; the zoom control itself is not operated).

At every keyboard stop it checks that the focused control has an outline of at least 2 CSS pixels and, for essential controls, that its accessible name is the expected wording in that language. After each confirmation it reads the scoped audit export through a separate auditor identity and compares the recorded version with the one shown.

Any finding fails the test. Seeding a missing label, a low-contrast link colour, a removed focus outline and a fixed-width block made the test report each of them, so the checks do detect those barriers.

## Running it

```sh
cd procurement-system
npm ci
node --test tests/end-to-end/bilingual-browser.test.mjs
```

The test finds Chrome, Chromium or Edge in their usual places on Linux, macOS and Windows; set `CHROME_PATH` to use another binary. Without a browser it is skipped. Set `REQUIRE_BROWSER=1` to fail instead, and `BILINGUAL_EVIDENCE_DIR=<directory>` to keep `journey.json` (step trace, focused control at every stop, check results per page, audit observations, contract results) and one screenshot per page.

In the pipeline, `.github/workflows/workspace-accessibility-journey.yml` runs the test in the Chrome preinstalled on the GitHub-hosted Ubuntu runner with the browser mandatory, and uploads the evidence as `bilingual-journey-<commit>-<attempt>` (kept 30 days). It needs no cloud identity.

## Results on 2026-12-05

| Where | Browser | Journeys completed | axe violations | Other findings |
|---|---|---|---|---|
| Windows, local | Edge 158 (headless) | 4 of 4 | 0 on 20 pages | 0 |
| Linux container, local | Chromium 156 (headless) | 4 of 4 | 0 on 20 pages | 0 |
| Pipeline, [run 47572050395](https://github.com/JoranBergfeld/procurement-automation/actions/runs/47572050395), commit `9c15911` | Chrome 158 (headless) | 4 of 4 | 0 on 20 pages | 0 |

axe marked no item as needing manual review on these pages.

Judged against the approved contracts with the oracle's check semantics (scripted journey only):

| Contract | Result | Checks |
|---|---|---|
| UI-001, UI-001-SUPPLIER | inconclusive | Default language and audit records pass. `estonian-journey` and `english-journey` are inconclusive: understanding needs a language reviewer. `visual-direction` has no judge. |
| UI-002, UI-002-SUPPLIER | inconclusive | Keyboard and focus, accessible names, resize, completion evidence and false completion pass. `observed-barriers` has no judge. |

No contract is reported as passed. No model-driven journey was run against these contracts.

## Defect fixed

On a refusal page (for example a stale approval or a changed offer version) the language selector posted a return address that did not exist, so changing language there ended in an empty error page. Refusal pages now return to the case or offer they concern.

## Observed barriers that remain

| Role / language / fixture | Step and observation | Impact and status |
|---|---|---|
| Officer and supplier, ET/EN, all four fixtures | After approving, signing or submitting, the page reloads and the outcome is shown in a status message, but keyboard focus is at the start of the page (recorded as `focus_after_confirmation` in the evidence). | A screen-reader or keyboard user must find the outcome again. Whether it is announced was not tested with assistive technology. Non-serious barrier, open. |
| Officer, ET/EN, both cases | On the refusal page the reason is the page title and main heading, and a return link follows, but the page has nothing that moves focus to the reason (read from the page markup; the test does not record focus there). | Recovery depends on the user reading from the top. Non-serious potential barrier, open. |
| Officer and supplier, ET/EN, all | The page title does not change when a case becomes approved or an offer becomes signed or submitted; supplier offer pages share one title without the tender or version. | Pages are harder to tell apart in history and by title announcement. Non-serious barrier, open. |
| Officer, ET/EN | The quantity field relies on the browser's own validation message, whose language follows the browser, not the workspace. | An Estonian workspace can show an English validation message. Non-serious barrier, open. |
| Officer and supplier, ET/EN, all | The older `/` landing, `/cases`, `/access` administration and escalation pages remain predominantly English and outside `/workspace`. Case creation and access assignment require them. | The bilingual journey depends on pre-provisioned fixtures. Non-serious barrier, open. |
| Officer, ET/EN, both cases | The review centre lists unapproved requirements in a shared decision queue but does not include the existing escalation queue, which is a separate English page. | The preferred review-centre direction is only partly applied. Non-serious barrier, open. |
| Supplier, ET/EN | Refused signing and submission (stale version, revoked authority, late confirmation) are covered by the HTTP product test, not driven by keyboard in the browser. | Keyboard recovery from those refusals is unobserved. Open. |

## Not assessed

Screen readers and other assistive technology, voice and switch input, mobile and touch, forced colours and high contrast, text-only zoom, the contrast of the focus outline against every background, accessible documents, and every workflow outside these four journeys. User-entered fictional content is not translated. The blue-and-white layout with horizontal navigation follows the selected Veera/e-Gov review-centre direction in spirit; it does not use or claim conformance to the Veera component library.

The evidence comes from the same application under identities that can be impersonated locally, and is kept as a workflow artifact. It is not independently protected.
