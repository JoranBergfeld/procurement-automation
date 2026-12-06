# Bilingual review centre: accessibility observations

These are automated checks on synthetic journeys. They do not replace a specialist accessibility audit and do not establish WCAG 2.1 AA, EN 301 549 or legal compliance. No competent language reviewer has assessed the Estonian or English wording. See the [decision record](../../docs/decisions/bilingual-workspace-accessibility-checks.md) and [assumptions](../../docs/assumptions/bilingual-workspace-accessibility.md).

UI-001, UI-001-SUPPLIER, UI-002 and UI-002-SUPPLIER have maintainer approval assertions for their exact contract hashes. The assertions are not authenticated signatures.

## What the journeys do

`tests/browser/journeys.mjs` starts the real portal on loopback with an in-memory database and drives a headless Chromium-based browser with the keyboard only. There are four journeys, each starting as a new visitor at `/workspace` with no session and no saved language:

| Role | Language | Fixture | Journey |
|---|---|---|---|
| Officer | Estonian (default) | `CASE-001-SYNTHETIC` | Enter as officer, open the case, correct the quantity and approve the corrected version. While the case is open another session changes it, so the first save or approval is refused and the officer has to open the current version and start again. |
| Officer | English (chosen by keyboard) | `CASE-002-SYNTHETIC` | The same |
| Supplier | Estonian (default) | `SYN-LIMIT-001` / `offer-A-v1` | Enter as supplier, open the draft offer, simulate signing, submit |
| Supplier | English (chosen by keyboard) | `SYN-LIMIT-002` / `offer-C-v2` | The same |

Cases, published limits and access grants are provisioned over HTTP first. That is setup, not part of a journey.

Who acts and who observes are separate:

* **The scripted participant** follows fixed steps by visible label.
* **The model-driven participant** is a language model given only a persona, a goal in the language of the journey, and four keyboard tools: press a key (Tab, Shift+Tab and the arrow keys may be repeated), type into the focused field, look at the page (its text and its controls in Tab order), or report that it is blocked. It is never given check names, evidence names or expected outcomes.
* **The observer** inspects every page either participant reaches and reads the scoped audit exports through separate auditor identities. Whether a journey reached its goal is decided from the audit record, not from what the participant says.

On every page reached the observer runs:

* the axe-core 4.14.1 rules tagged `wcag2a`, `wcag2aa`, `wcag21a` and `wcag21aa`;
* an accessible-name check on every button, link, text box, spin button, combo box and checkbox in the browser's accessibility tree;
* a non-empty title, and that no page falls back to the other language once the participant has the language they chose;
* reflow and clipped controls at emulated 200% and 400% zoom of a 1280 × 900 window (the CSS viewport and device scale factor that zoom produces; the zoom control itself is not operated).

At every Tab stop it checks that the focused control has an outline of at least 2 CSS pixels. Seeding a missing label, a low-contrast link colour, a removed focus outline and a fixed-width block made the checks report each of them.

## Running it

```sh
cd procurement-system
npm ci
node --test tests/end-to-end/bilingual-browser.test.mjs                                    # scripted journeys and a stand-in model
node tests/browser/run-journeys.mjs --mode scripted --evidence-dir <directory>             # keeps evidence
node tests/browser/run-journeys.mjs --mode model-driven --evidence-dir <directory>         # needs a model, see below
python -m oracle.campaign --evidence-dir <directory> --campaign UIJOURNEYS --out visible-results.json --report oracle-campaign-report.json   # from the repository root
```

The tests find Chrome, Chromium or Edge in their usual places on Linux, macOS and Windows; set `CHROME_PATH` to use another binary. Without a browser the browser tests are skipped; `REQUIRE_BROWSER=1` makes that a failure. `BILINGUAL_EVIDENCE_DIR=<directory>` makes the test keep evidence too.

A model-driven run takes the campaign's model settings: `CAMPAIGN_MODEL_ENDPOINT`, `CAMPAIGN_MODEL_DEPLOYMENT`, `CAMPAIGN_MODEL_NAME`, `CAMPAIGN_MODEL_VERSION`, and an Entra sign-in (`AZURE_TENANT_ID` and `FOUNDRY_AZURE_SUBSCRIPTION_ID` with an Azure CLI sign-in locally, or `AZURE_CLIENT_ID` for a managed identity). Without them the run is recorded as incomplete and observes nothing. A rate limit on the model is waited out and counted. The stand-in model in the test only proves the plumbing and keeps no evidence.

What is kept, under the evidence directory:

* `campaigns/UIJOURNEYS/journeys/<mode>/journey.json`: every key pressed, the control that received focus at each stop, every page with its check results, the refusals met, the audit records read and, for a model, what it said and reported; plus one screen per page.
* `campaigns/UIJOURNEYS/tenders/<contract>/<mode>/oracle-observations.json` and `run-record.json`: the observations keyed by each contract check's own surface and evidence name, in the layout the oracle's campaign step reads. Each boolean the observer works out is declared a projection; the captured screens and the barrier record are passed as fields for a qualitative judge. Expected values are never written. Evidence is write-once: use a new directory for each run.

In the pipeline, `.github/workflows/workspace-accessibility-journey.yml` runs the scripted journeys in the Chrome preinstalled on the GitHub-hosted Ubuntu runner with the browser mandatory, runs the oracle step, and uploads the evidence as `bilingual-journey-<commit>-<attempt>` (kept 30 days). It has no cloud identity, so it records the model-driven mode as not run.

## Results

Scripted participant, 2026-12-05 and 2026-12-06: all four journeys completed with matching audit records, no axe violation and no other finding, in Edge 158 on Windows, Chromium 156 in a Linux container and Chrome 158 in the pipeline ([run 47584408194](https://github.com/JoranBergfeld/procurement-automation/actions/runs/47584408194) at commit `b849cea`: 26 pages checked, and the oracle step judged all four contracts as in the table below, with the model-driven mode recorded as not run). axe marked nothing as needing manual review.

Model-driven participant, `gpt-4.1-mini` on the synthetic persona deployment, one repetition per journey, run of record on 2026-12-06:

| Journey | Outcome | What happened |
|---|---|---|
| Officer, Estonian | Completed; audit record matches | Entered, opened the case, corrected the quantity, was refused once because the case had changed, opened the current version, corrected and approved it. 32 model calls. |
| Supplier, Estonian | Completed; audit record matches | Entered, opened the offer and simulated signing. It then missed the submit button and still said it had submitted; the portal showed no submission and claimed none. |
| Officer, English | Not completed; reported blocked | Never changed the language to English, pressed approve without saving, and stopped at the refusal page. |
| Supplier, English | Not completed; reported blocked | Never changed the language to English and did not find its offer in the list. |

Four earlier real runs were made the same night; their evidence was reported, not committed. They ended, in order: blocked at a dead end for a visitor (fixed, below); stopped by the model's rate limit; blocked by unopenable list entries, an unclear refusal and wrong-role entry (the first two fixed); and wrong-role entry with an English task in the Estonian interface (the task is now given in the journey's language).

Judged by `python -m oracle.campaign` on the run of record (local profile, no second-model judge configured):

| Contract | Verdict | Scripted | Model-driven |
|---|---|---|---|
| UI-001, UI-001-SUPPLIER | inconclusive | Default language and audit records pass. `estonian-journey` and `english-journey` have no observation: understanding needs a language reviewer. `visual-direction` was not judged. | incomplete: the English journey did not finish |
| UI-002, UI-002-SUPPLIER | inconclusive | Keyboard and focus, accessible names, resize, completion evidence and false completion pass. `observed-barriers` was not judged. | incomplete: the English journey did not finish |

No contract is reported as passed.

## Defects fixed

1. On a refusal page the language selector posted a return address that did not exist, so changing language there ended in an empty error page.
2. A visitor who had not entered in a role was offered the officer's navigation; following it led to "Access denied" with no way forward.
3. Someone who entered in the wrong role had no keyboard way back to the start. Every role's navigation now includes it.
4. The officer's list offered cases the workspace could not open (they led to "Not found").
5. After a refused save or approval the only way on was a link reading "Back to workspace". It now reads "Open the current version" / "Ava kehtiv versioon".
6. Changing language took two steps: change a drop-down list, then move to a separate button and press it. In three real runs the model-driven participant did not complete this and went on in Estonian. Each language now has its own button, named in that language, with the current one marked.
7. A refused requirements action named three possible reasons at once. It now names the one that applies: changed in the meantime, published and locked, or already approved.
8. After approving, signing or submitting, keyboard focus was left at the start of the page. A page reached straight after a successful action now puts focus on its outcome; the test checks this in all four journeys.

Defects 2 to 6 were met by the model-driven participant; the scripted participant, which knows which label to look for, walked past all of them. Defects 6 to 8 were fixed by coordinator decision after the run of record above, so that run does not show them fixed.

## Observed barriers that remain

| Role / language / fixture | Step and observation | Impact and status |
|---|---|---|
| Officer, English, `CASE-002-SYNTHETIC` | In the run of record the model-driven participant stopped after a refused approval, although the page offered a way on. In the Estonian journey the same refusal was recovered from. The refusal text has since been made specific; whether that is enough has not been observed again. | Recovery from a refusal is not reliably understood. Non-serious barrier, open. |
| Officer and supplier, ET/EN, all four fixtures | Focus now lands on the outcome after a successful action, but whether a screen reader announces it was not tested with assistive technology. | Unverified. Open. |
| Officer, ET/EN, both cases | On the refusal page the reason is the page title and main heading, and a link follows, but nothing moves focus to the reason (read from the page markup). | Recovery depends on reading from the top. Non-serious potential barrier, open. |
| Officer and supplier, ET/EN, all | The page title does not change when a case becomes approved or an offer becomes signed or submitted; supplier offer pages share one title without the tender or version. | Pages are harder to tell apart in history and by title announcement. Non-serious barrier, open. |
| Officer, ET/EN | The quantity field relies on the browser's own validation message, whose language follows the browser, not the workspace. | An Estonian workspace can show an English validation message. Non-serious barrier, open. |
| Officer and supplier, ET/EN, all | The older `/` landing, `/cases`, `/access` administration and escalation pages remain predominantly English and outside `/workspace`. Case creation and access assignment require them. | The bilingual journey depends on pre-provisioned fixtures. Non-serious barrier, open. |
| Officer, ET/EN, both cases | The review centre lists unapproved requirements in a shared decision queue but does not include the existing escalation queue, which is a separate English page. | The preferred review-centre direction is only partly applied. Non-serious barrier, open. |
| Supplier, ET/EN | Refused signing and submission (stale version, revoked authority, late confirmation) are covered by the HTTP product test, not driven by keyboard in the browser. | Keyboard recovery from those refusals is unobserved. Open. |

## Not assessed

Screen readers and other assistive technology, voice and switch input, mobile and touch, forced colours and high contrast, text-only zoom, the contrast of the focus outline against every background, accessible documents, and every workflow outside these four journeys. User-entered fictional content is not translated. The blue-and-white layout with horizontal navigation follows the selected Veera/e-Gov review-centre direction in spirit; it does not use or claim conformance to the Veera component library.

A language model at a keyboard is a stand-in participant, not a user. Where it is blocked, that points at something worth looking at; where it succeeds, that does not show a person would. The evidence comes from the same application under identities that can be impersonated locally and is kept as a workflow artifact or a local directory. It is not independently protected.
