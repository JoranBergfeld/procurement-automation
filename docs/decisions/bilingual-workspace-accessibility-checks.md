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
9. **Two kinds of participant, one observer.** `tests/browser/journeys.mjs` separates who acts from who
   observes. The scripted participant follows fixed steps by visible label. The model-driven participant
   is a language model that receives only a persona, a goal and four keyboard tools: press a key, type into
   the focused field, look at the page, or report that it is blocked. It is never given check names,
   evidence names or expected outcomes. The observer inspects every page either participant reaches and
   reads the scoped audit exports; completion is decided from the audit record, not from what the
   participant says.
10. **The keyboard tools give what a sighted keyboard user has.** Looking at the page returns its text and
    its controls in Tab order. Tab, Shift+Tab and the arrow keys may be repeated in one request and each
    control that received focus is reported; Enter and Space act once, and only the first request of a turn
    is carried out. This followed two real runs: with free batching the model activated controls without
    seeing where focus was, and with one key per turn it exhausted the model's rate limit.
11. **Observations are kept in the layout the oracle's campaign step reads.** For each UI contract and mode
    the runner writes `campaigns/UIJOURNEYS/tenders/<contract>/<mode>/oracle-observations.json` and
    `run-record.json`, keyed by the contract's own surface and evidence names, so `python -m oracle.campaign`
    judges them next to the campaign's. The pipeline runs that step. The test's own comparison with the
    contracts is a local cross-check, not the judgement. Following the oracle's rule on state projections,
    every boolean the observer works out is declared a projection. It is computed only from the observer's
    findings and the audit records, never from a contract's expected value, the participant's own account
    or the mode: `true` needs positive evidence for every part, an observed barrier or a missing record is
    reported as `false`, and when the records do not show enough to tell, the observation is unavailable.
    A test shows each projection reporting another state. The captured screens and the barrier record are
    passed as fields for a qualitative judge.12. **Real model-driven runs happen outside the read-only workflow.** `tests/browser/run-journeys.mjs` runs
    either mode and keeps the evidence. The model comes from the campaign's settings
    (`CAMPAIGN_MODEL_*`) with an Entra sign-in. The pipeline workflow has no cloud identity, so it records
    the model-driven mode as not run. A stand-in model in the test proves the plumbing and keeps no
    evidence, so it cannot be mistaken for a real run.
13. **The persona model for the delegated runs was the matched-journey deployment, not the product's
    Foundry.** The runs on 2026-12-05 used `gpt-4.1-mini` on the synthetic persona resource created for
    [#84](https://github.com/JoranBergfeld/procurement-automation/issues/84), so that a test participant
    does not compete with the product's own agents for quota. That deployment is `GlobalStandard`; only
    synthetic page text was sent to it. A rate limit says nothing about the product: it is waited out (by
    the campaign's model client since 2026-12-06) and counted, never treated as a product failure.
14. **Four more product defects were fixed, all met by the model-driven participant.** A visitor who had
    not entered in a role was offered the officer's navigation, which led to a refusal page with no way
    forward. A participant who entered in the wrong role had no keyboard way back to the start. The
    officer's list offered cases the workspace could not open. And after a refused save or approval the
    only way on was a link that said "Back to workspace", which two participants read as a dead end. A
    visitor now sees only the start link, refusal pages for a missing role link back to the start, every
    role's navigation includes the start link, the officer's list offers only cases it can open, and the
    link on a refused requirements action says it opens the current version.
15. **A participant is given the task in the language of the journey.** Early runs gave an English task to
    a participant working in the Estonian interface, and it repeatedly mixed up the Estonian words for
    buyer and supplier. The Estonian journeys now give the task in Estonian. The wording of those tasks,
    like the interface wording, has had no language review.
16. **Tuning stopped at the participant's own errors.** In the run of record the Estonian journeys of both
    roles completed with matching audit records. The English journeys did not: the model did not complete
    the two-step language change and then stopped at a refusal or could not find its offer. Those runs are
    recorded as incomplete. The language chooser and the refusal text were listed as open barriers at that
    point; decision 17 later changed both. The product was not changed further to suit one model.
17. **Coordinator decisions of 2026-12-06, under the owner's delegation.** After the first report the
    coordinating session decided, and this work implemented:
    - *One control per language.* The two-step drop-down is replaced by one button per language, labelled
      in that language, with the current one marked. Choosing a language is a single keyboard action.
    - *One reason per refusal.* A refused requirements action now says which reason applies: changed in
      the meantime, published and locked, or already approved.
    - *Focus on the outcome.* A page reached straight after saving, approving, signing or submitting puts
      keyboard focus on its outcome; an ordinary visit leaves focus alone.
    - *Personas use the EU Data Zone deployment.* Model-driven participants run on the product's Foundry
      deployment, not the `GlobalStandard` matched-journey deployment used for the first runs.
      `run-journeys.mjs` takes the Foundry settings when no campaign model settings are given.
    - *The journeys join the campaign's pipeline job.* They are to run in the campaign workflow's
      `ci-local` job, which has an environment-bound identity with model access and the oracle's judge
      settings, writing into the same evidence tree under `campaigns/UIJOURNEYS/`. The exact step is agreed
      with the session that owns that workflow.
    - *Language understanding stays a recorded gap.* `estonian-journey` and `english-journey` remain
      unavailable until a competent human language reviewer assesses the wording.
18. **A model-driven journey has completed only when the audit record shows its goal.** In a real run two
    officer participants ended their turn as if finished, one after approving a different case and one
    after stopping at a refusal. The UI contracts' evidence notes say not to infer success from the
    participant's own statement and to report a participant that cannot finish as incomplete. So a
    model-driven run is recorded as completed only when the participant finished and the scoped audit
    records show both journeys reaching their goal; otherwise it is incomplete, with the reason, and the
    oracle does not judge that mode. A scripted run completes when its steps were performed, so a missing
    record there is judged and can fail the contract. This rule decides a run's status, not any
    observation: the projections still never read the mode.
19. **The pipeline step, as agreed with the session that owns the campaign workflow.** That session added
    the step to the `ci-local` job of `synthetic-campaign.yml`. It runs after the contract scenarios and a
    fresh sign-in, bounded to 60 minutes, runs the scripted and then the model-driven journeys with the
    job's model settings, and fails only if the runner could not run. Its input `browser_journeys`
    (`auto`, `only`, `never`) controls when it runs. The runner therefore exits 0 once it has kept its
    evidence, leaves waiting out rate limits to the campaign's model client and records the waits, and
    keeps everything under `campaigns/UIJOURNEYS/`. The step had not been run when this was written.
20. **A browser that does not come up is started once more, and its last words are kept (2026-12-06).**
    Journey run 47590904233 at `c4f94e0` failed with "The browser must start": Chrome never wrote its
    debugging port within 15 seconds on the hosted runner. The cause was not found; the same commit's
    tests passed on the next run and three times in a row in a Linux container at the runner's path
    depth. The harness now waits up to 30 seconds, stops waiting as soon as the browser exits, starts it
    once more with a new profile, and puts the browser's exit code and the end of its error output in the
    failure message. One more start was chosen over several: a browser that fails twice is a finding about
    the environment and must be read, not retried away. A browser that cannot be started still fails the
    run; it is never reported as a finding about the portal.

## Consequences

- A new accessibility violation on a visited page fails `npm test` wherever a browser is installed.
- The UI-001 contracts report `inconclusive`, not `pass`, until a language reviewer assesses the wording. The qualitative rubrics are judged only when the oracle's second-model judge is configured; it was not configured for these runs.
- The redirect after a successful workspace action sets a one-time cookie that the next page uses to place focus and then clears. The address does not change, so a refresh does not move focus again.

## Open questions

- On a refusal page nothing moves keyboard focus to the reason; only successful outcomes receive focus.
- The legacy `/`, `/cases`, `/access` and escalation pages remain English-only and outside these journeys.
- Evidence is a 30-day workflow artifact from the same application, not independently protected.
- Why Chrome did not start in journey run 47590904233 is unknown. The next failure will carry the
  browser's own error output.

## Sources

- [UI-001 and UI-002 bindings](../../oracle/contracts/UI-080-journeys.md)
- [Accessibility observations and remaining barriers](../../procurement-system/docs/bilingual-accessibility.md)
- [Assumptions](../assumptions/bilingual-workspace-accessibility.md)
