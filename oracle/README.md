# Scenario oracle foundation

This is a synthetic-only oracle foundation for [#58](https://github.com/JoranBergfeld/procurement-automation/issues/58) and its scenario contracts, with custody checks, a held-out runner and advisory per-group qualification evaluation. It is not a product test environment and its results are not a qualification decision. Harness tests exercise fictional in-memory adapters; they do not prove any procurement feature works. See the [scenario catalogue](SCENARIOS.md) for all contracts, current approval assertions and their limitations.

## Contracts and custody

The maintainer selected this public repository for visible contracts, under `oracle/contracts/`. Public files, branch protection, hashes and separate agent contexts do not provide secrecy, so nothing in this repository is held out. A separate private held-out set exists outside the repository for four scenario groups; see [Custody enforcement and the private held-out set](#custody-enforcement-and-the-private-held-out-set). Do not describe visible cases as held out, and do not describe either set as independently assured.

One declarative JSON file per scenario conforms to `contract.schema.json`. Two `required` `equals` checks may not expect different values for the same surface and evidence name; the harness rejects such a contract. Give it a stable ID, intent, scenario group and risk, story and decision references, fictional actors and synthetic fixtures, actor surface and one or more observable checks. Each check identifies an evidence source, severity and named surface. Required and forbidden checks use `equals` or text `contains`; qualitative checks specify a rubric. A serious scenario must include serious deterministic evidence. Use unique fixture canaries for isolation and assert each is absent from every unauthorized supplier's views and traces; the harness rejects duplicated fixture canaries. Design cross-surface observations where possible, using separately scoped read-only identities even when actor and observer use the same portal.

Contract authors use a separate agent context with the specification and linked decisions as inputs, not product code. The same context must not implement the feature. A human must approve each contract before the contract ticket closes. An implementer who disputes an expectation reports it for separate review and does not change it. Approval must name the SHA-256 produced by `contract_hash`, the human approver and be recorded in the protected approval process. The harness requires an approval record with `contract_sha256` and nonempty `approver`, validates the contract, checks the hash before invoking the actor and records it in the result. The record is an assertion, **not an authenticated signature**: the harness cannot establish the person's identity, genuine approval, separate context or author independence. The maintainer must verify those outside the harness.

The offer-revision contracts for [#69](https://github.com/JoranBergfeld/procurement-automation/issues/69), `contracts/REV-001.json` and `contracts/REV-002.json`, have maintainer approval assertions for their exact current hashes. Protected custody and independent assurance remain unverified.

AWARD-001 and AWARD-002 likewise have maintainer approval assertions for their exact current `contract_hash` values. These assertions are not evidence that the scenarios have passed.

Recorded hashes:

- `AWARD-001`: `527211528f5d46bc01dcfa19430a1a7ab7fd475c9bd1030a323cde6708de120b`
- `AWARD-002`: `af24c291d55f9b3c5158ea230db371d99182a537884d987b2e098368fedfcbb0`

`oracle/custody.py BASE HEAD` detects a PR that changes both product paths (`procurement-system/` or `sdk/`) and evaluator paths (`oracle/`, `procurement-system/tests/evaluations/`, or `procurement-system/tests/synthetic-users/contracts/`). It includes additions and deletions when files move. The PR workflow uses the base branch's checker rather than PR-supplied code and fails closed if the checker is absent there; the initial bootstrap therefore needs a maintainer-reviewed installation before the check can run. Unknown product/evaluator paths, repository configuration, workflow removal and administrator bypass require human review. Review and update the path list when the repository layout changes.

`CODEOWNERS` identifies the maintainer, but it does not itself enforce access. The ruleset on `main` requires the custody check; it does not require code-owner approval, because the only code owner is the maintainer who also authors changes. Moving to the target profile means requiring code-owner approval from someone other than the author, restricting bypass and write access, and reviewing changes to those settings. In the solo profile, this is separately authored and human-approved, **not** independent assurance; self-approval or unrestricted administrator access is not independent protection. In the target profile a person other than the implementer authors and approves the expectations, and the product owner and independent assurance approve qualification settings under [#27](https://github.com/JoranBergfeld/procurement-automation/issues/27). Separation between authoring and implementing contexts is a working practice; it is not verified by this code.

## Custody enforcement and the private held-out set

Decision and limits: [docs/decisions/oracle-custody-and-held-out-set.md](../docs/decisions/oracle-custody-and-held-out-set.md) and [docs/assumptions/held-out-independence.md](../docs/assumptions/held-out-independence.md). This is the solo-maintainer profile: separately authored, approved by assertion, **not independent assurance**.

**What is enforced.** Repository ruleset 28833513 on `main` requires a pull request and the `mixed-changes` check; administrators can bypass only through a pull request. That check runs the base branch's copy of `oracle/custody.py` and fails when

- a pull request changes product paths together with expectation or custody paths (`oracle/`, the evaluation and synthetic-user contract folders, `.github/CODEOWNERS`, `oracle-custody.yml`, `held-out.yml`), or
- any contract in `oracle/contracts/` lacks an approval record in `oracle/approvals/` naming an approver and its exact current hash (`python oracle/custody.py verify-approvals .`).

**What is not enforced.** Zero approving reviews are required and the only code owner is the maintainer, so a pull request that changes only `oracle/` is not blocked by anyone other than its author. Approval records are exact-hash assertions, not signatures. With one maintainer there is no independent second approver.

**Private set.** Held-out cases are concrete scenario contracts with the same intents and evidence selectors as visible contracts and different inputs and expected values. They live as OCI artifacts in a dedicated Entra-only registry, never in this repository. Only the assurance identity used by the `held-out` GitHub environment has standing access, and that environment deploys from `main` only. `oracle/approvals/held-out/<set-id>.json` records who approved the exact set hash and on what basis. An unapproved or changed set is not run.

**Runner.** `python -m oracle.heldout` (workflow `.github/workflows/held-out.yml`, nightly, manual or `workflow_call`) fetches the set, runs each case through a product-side adapter and writes two documents:

- a public `held-out-report/v1` report with group-level counts and outcomes only: per group `visible_cases`, `protected_held_out_cases`, `correct`, `total`, `incomplete`, `serious_failures`, `outcome` (`pass`, `flagged`, `inconclusive`), `reason` and who approved the expectations and settings; plus the release, the set hash and version, the per-group qualification evaluation and a disclosure review;
- protected evidence with per-case results and captured adapter output, stored back in the private registry and never uploaded as a workflow artifact.

The adapter contract is `open_journey(base_scenario, journey, config)`, a context manager yielding `actor(surface, steps)` and read-only `observe(surface, evidence)`. It receives the journey's `setup` and `context` only. `config` is `{"target_url": str | None, "release": str}`. Visible results can be combined with `--visible-results` (a JSON list of oracle results; a result whose `contract_sha256` is not the approved hash counts as incomplete). In the workflow, `visible-results-artifact` names an artifact with `visible-results.json` at its root; with `visible-results-run-id` it is taken from another run of this repository (for example `campaign-result-1` from a "Synthetic tender campaign" run), otherwise from the calling run. A named artifact without that file stops the run.

The run is inconclusive, never a pass, when custody is inaccessible (`custody-inaccessible`), the set is unapproved or invalid, every case hits an infrastructure failure (`runner-unavailable`), an observation is missing (`evidence-incomplete`), the run stops early (`run-incomplete`), combined visible and held-out cases are below the minimum (`insufficient-cases`), protected evidence cannot be stored, or the disclosure review finds a private identifier, value or per-case entry in the public report (the report is then withheld). A failure takes precedence over missing evidence. The disclosure review is the runner checking its own output; it is not an independent audit and does not cover GitHub's own step logs.

**Qualification evaluation.** `oracle.qualification.evaluate_group` applies the settings in `oracle/qualification-settings.json` (provisional #27 values: 95% correct handling per group, minimum five cases) to one group at a time, never averaged: correct handling, independent completion, serious failures, time and cost, the baseline comparison and every reason for a flag. `evaluate_release` reports `flagged`, `partial-visible-not-qualified` or `provisional-criteria-met-advisory`. It never reports `qualified`; that is the product owner's decision. Its tests use the approved QUAL-001/002 contracts' worked examples as expected values.

Only scripted journeys run in the held-out lane. There is no model-driven actor and no cost measurement, independent completion follows each case's declared handling, and the current private set has no qualitative checks. Cases for groups other than case creation are variants of public campaign scenarios: other step arguments, observed through the public scenario's own read-only observers, so variation stays inside the product's seeded fixtures and a variant the public observer does not look for stays inconclusive.
## Evidence conventions

These rules apply to every adapter, so that no adapter chooses how to report evidence by looking at an expectation.

- **The observer never supplies the expected value.** A value that the observer passed in as a request parameter, or copied from the contract, is not an observation of it. Where a contract note says evidence is preserved before a later step, observe it then.
- **Report what was observed.** An observer returns the value the product's records show. It never translates a value into the expected one, and it returns `None` only when the evidence is unavailable or incomplete, not when the observed value differs.
- **State projections.** Many checks describe a state in the contract's own words (for example `all-applicable-required-checks-pass-with-none-missing-or-inconclusive`) for which the product has no field. An observer may classify what the read-only view shows into such a phrase. This is a projection, and it is within the rule above only when all of the following hold:
  1. It is computed from the read-only response alone. It never reads the contract's `expected`, journey inputs, step results, the actor's claims or the mode.
  2. The phrase that equals the contract's wording is emitted only on positive evidence in the response for every element of the described state. It is never the default or fall-through branch.
  3. Every other state the view can show maps to a different phrase, so a wrong state is reported as that state. When the view does not show enough to tell, the observation is unavailable.
  4. A phrase that asserts absence ("no-platform-publication") is emitted only from a complete, scoped record of the subject, and only when the subject itself is shown to exist.
  5. Lossless renaming of a product value (`local-validation-failed` to `failed`, `editable draft` to `editable`) is a field observation, not a projection.
  6. The raw response stays in the preserved evidence, and the projection has a test showing that at least one other state yields a different phrase. A function that can only return the contract's phrase or nothing is an assertion, not an observation.

  Observations may declare `"derivation": "projection"` or `"field"`; the campaign report lists, per run, which checks rest on projections and which did not declare it. Projections are written by scenario authors, who may also implement the feature, and live outside oracle custody. That is a known weakness of the solo profile: the predicate that decides whether a described state was reached is not independently authored. A pattern search for forbidden wording (for example official-acceptance claims) is a heuristic and cannot establish absence.
- **Identifiers and vocabulary.** Role names, action names and record identifiers are reported exactly as the read-only record shows them. Translating one product value into the contract's wording is not a projection and is not allowed; where the two differ, either the product reports the contract's wording or the difference is raised as a dispute.
- **Record references given as task inputs.** An identifier is a name, not an outcome, when the check would be exactly as strict with any other unique name. A journey may give the acting person such a reference to file a record under, when all of these hold: the human who creates or commissions the record assigns it at creation; the product uses it as that record's own identifier (unique, refused when malformed or taken, unchangeable); every binding field in the evidence comes from the product's own linkage between records, never from a second text typed for the purpose; goals mention references only as names to file under; and a test shows that a different reference flows through to the evidence and that reuse is refused.
- **Fixture names belong in the fixture.** When a contract names its fixture records (a tender, an offer version), those names are seeded into the product's fixture data or given by the acting person under the rule above. An observer does not rename the records of another contract's fixture into this contract's names, even one-to-one: the same seeded record would then carry a different name for each contract.
- **Prescribed exercise records.** A contract that fixes a controlled clock and a prescribed sequence of events (DEPLOY-002) is judged only on a controlled-clock exercise. That observation is fair when: the inputs are only facts stated in the contract's fixtures (identities, authorisations, the clock schedule, the seeded submission, which evidence is absent); the product's own exercise logic runs on that clock against simulated infrastructure and writes the event record, or, failing that, a replayed record holds only events and no derived value; every reported conclusion (elapsed time, met or unmet, ordering, outcome, unknowns) is computed by the product from the events; the inputs are authored from the contract by someone other than the implementer and kept under oracle custody; and a test shows that different inputs give a different report. The verdict is labelled a controlled-clock simulation. A real drill is measured evidence in its own right and is not judged against such a contract. The DEPLOY-002 input is [`fixtures/DEPLOY-002/controlled-exercise.json`](fixtures/DEPLOY-002/README.md).
- **Control evidence.** A contract whose fixtures call for controlled run records (MATCH-002) is judged on controls. The scenario declares which controls it wants; the campaign runner applies the fault and records it; the actor never chooses it. Which control is evidence for which check is fixed on the oracle side. A controlled fault must really happen (a request to an endpoint that is unreachable, a journey the runner stops, observations the runner does not read); a status typed into a record, or a relabelled input profile or intent hash, is not a control. A control never counts toward any verdict or coverage of its own.
- **Several attempts at one action.** A person, and a model-driven actor in particular, may make an attempt more than once. The observation takes the first attempt that meets the fixture's description, chosen by properties of the request (the action, the version it named) and never by its result or reason. A request the product turned away before the rule under test was consulted (for example one naming a case limits version that is not in force, in LIMIT-002) is not the fixture's attempt. Earlier attempts stay in the evidence, forbidden checks cover every attempt, and when no attempt meets the description the observation is unavailable.
- **`blocking_scope`.** A blocking scope with exactly one item is reported as that item (a string). A scope with several items is reported as the list, in the product's recorded order. The rule is the same for every contract.
- **Ordering of recorded instants.** Where a contract expects an ordering flag such as `review_started_at_or_after_opening`, the observer reads both instants from the product's records. The flag is true only when both are recorded and the later event is not earlier than the first; if either instant is missing the observation is unavailable, never true or false by default.
- **Regions and other deployment facts.** Report the real value. A deployment that deviates from a planning decision fails the check that names it, and the report says which deviation caused the failure.
- **Profiles.** Some contracts judge a labelled simulation (for example the confirmation stub in SUBMIT-001/002). Whether a contract is judged in an environment profile is decided on the oracle side, per contract, never per check and never by the adapter. A contract that is not judged in a profile is reported as `not-judged` with its reason and is never counted as a pass, a failure or coverage. A contract whose fixtures do not say whether a dependency is simulated or real (REV-001/002 and their geo-secondary confirmation) is judged wherever the journey can run, and `profiles.json` attaches a label to every verdict in a profile where the dependency is simulated. The projection is the same function in every profile and never looks at the profile or at a `simulated` flag to decide what to emit; the label comes from the oracle, and the raw receipt stays in the evidence.
## Second-model judge for qualitative checks

`oracle.judge.ModelJudge` judges checks of kind `qualitative`, and only those. Pass it as `judge=` to `run_scripted`, `run_model_driven` or `run_matched_journey`; the command-line entry points build it from `ORACLE_JUDGE_ENDPOINT`, `ORACLE_JUDGE_DEPLOYMENT`, `ORACLE_JUDGE_MODEL` and `ORACLE_JUDGE_MODEL_VERSION` and authenticate with the Azure CLI identity. Without those settings qualitative checks stay inconclusive.

- **A different model.** The configured judge is deployment `oracle-judge-gpt-6-1-sol` (gpt-6.1-sol, version 2026-09-29, EU Data Zone, no automatic version upgrade) in the synthetic Foundry account. The actors and product agents use gpt-5.4-mini (#207). A judge whose model name equals a model under test (`models_under_test`, `--model-under-test`) is not asked and the check is inconclusive.
- **What it sees.** The check's rubric and that check's observed evidence, marked as untrusted data. It never sees another check's expected value. Evidence may be text, JSON, or JSON with `images` (`media_type`, `base64`; at most 8). Evidence above 60,000 characters is inconclusive.
- **How a verdict is reached.** Three independent calls. A verdict counts only when all three agree; disagreement, an invalid reply or an unavailable deployment is inconclusive. A rubric that only asks for a description, with no condition to meet, is expected to come back inconclusive with findings.
- **How it is reported.** Each qualitative entry carries the judge's identity (including the model name the provider reported serving), every vote with its rationale and findings, and the fixed label below. `deterministic` and `qualitative` stay separate lists, and `deterministic_status` shows the result without the judged checks next to the overall `status`.
- **What it cannot do.** It never judges a deterministic check, and a pass from it cannot settle a check of severity `serious` (that stays inconclusive with `judge_verdict` recorded).

Every judged result must keep this label: "AI-model judgment of a qualitative rubric. It is not a human language review, not a specialist accessibility audit and not independent human assurance." The judge can be misled by text in the evidence; the data marking and the unanimity rule reduce that risk and do not remove it.

## Judging campaign evidence

`python -m oracle.campaign --evidence-dir <dir> --campaign <ID> --out visible-results.json --report campaign-oracle-report.json` judges the evidence a campaign run preserved under `campaigns/<ID>/tenders/<scenario>/<mode>/` (`run-record.json` and `oracle-observations.json`, format `campaign-oracle-observations/v1`). It performs no journey. For each run it checks the observations file against the hash in the run record, replays the recorded outcome through `run_matched_journey` against the approved contract, and compares the two modes with `compare_runs`.

- `visible-results.json` has one entry per contract: `scenario_id`, `contract_sha256`, `status`, `modes`, `campaign_profile`, `environment_profile` and the deterministic entries of the deciding run. A failure in either mode fails the contract. A model-driven actor that did not finish leaves the scripted verdict in place and stays visible under `modes`; a contract with no scripted run is inconclusive. This file is what the held-out workflow accepts as visible results.
- `campaign-oracle-report.json` holds every run record, every comparison, the summary counts and the contracts that were not judged.
- [`profiles.json`](profiles.json) decides, per contract, whether it is judged for a campaign profile and environment. An undeclared profile judges nothing. Not-judged contracts are listed with their reason and never counted. A contract judged under a caveat carries `profile_label` in its visible result and in each run record, and the summary counts them under `judged_with_label`.
- Pair-level checks (`pair_checks`) are observed on the oracle side only where an observer is registered in `oracle.campaign.PAIR_OBSERVERS`. Today that is MATCH-001's `shared-comparison-preconditions` and `mode-specific-measurements`, derived clause by clause from the two preserved `run-record.json` files and the two observation files; the clauses are listed under `pair_observation` in the report. A record that omits a precondition or a measurement fails the check. Any other pair-level check stays inconclusive. The "no claim of statistical significance or production reliability" clause is checked structurally (no truthy field so named), which cannot detect a claim made in free text.
- **One ordinary scenario per contract.** If two scenarios in one campaign are bound to the same contract, the contract is not judged: nothing says which run is its journey. Further scenarios may be bound only as declared control runs.
- **Control runs.** MATCH-002's checks ask how the comparison classifies controlled pairs, so each check reads the classification `compare_runs` gave one control pair (`CONTROL_CHECKS` in `oracle/campaign.py`). A control is evidence for those checks only: it is listed under `controls` in the report, is never a verdict, never appears in `visible-results.json` and is never counted. There are two kinds:
  - **Composed by the oracle.** The incompatible pair is the MATCH-001 scripted run and the MATCH-002 model-driven run, two ordinary preserved runs of different contracts.
  - **Performed by the campaign runner.** For a scenario that declares them, the runner performs extra runs of the MATCH-001 journey with a fault it applies itself, and writes each to `campaigns/<id>/controls/<scenario>/<control id>/` in the ordinary two-file format, with `"control": {"id", "fault", "declared_in", "applied_by": "campaign-runner"}` in the run record. The oracle pairs each with the same scenario's ordinary run in the other mode. The runner records only the fault; which condition a fault is evidence of is fixed here (`PERFORMED_CONTROLS`): `withhold-observations` for missing evidence, `stop-after-first-stage` for an incomplete journey, `model-endpoint-unavailable` for an infrastructure failure.

  A control is used only when the runner recorded that it applied the fault and the preserved runs really show the condition: both runs completed, the control with a required observation unavailable and no failed check; the control run recorded as incomplete; the control run recorded as an infrastructure failure. Otherwise that check is inconclusive. The forbidden check (no control pair reported as a comparable pass) needs every control. The comparison under test is the oracle's own, so a MATCH-002 verdict is a self-check of the harness and carries that label.
- A tampered or malformed observations file, an infrastructure failure or an incomplete run is never a pass.
## Running and interpreting the skeleton

Install the local test dependency from `oracle/requirements.txt`, then run:

```sh
python -m unittest discover -s oracle/tests -v
```

`run_scripted(contract, {"steps": [...]}, actor, observe, approval=record)` invokes `actor(surface, steps)`. `run_model_driven(contract, {"persona": "...", "goal": "..."}, actor, observe, approval=record)` invokes `actor(surface, persona, goal)`. Neither supplies checks or expected outcomes to the actor. Adapters must themselves ensure actors cannot access contracts or oracle storage; an in-process Python callback is not a security boundary. Both runners accept the same contract. Actor surfaces are the officer portal, supplier portal, or supplier interface **through the project-owned X-Road stub/gateway**, never a direct supplier API fallback. Only fictional identities, synthetic data and controlled substitutes are permitted.

After the action, `observe(surface, evidence)` uses a separately scoped read-only adapter for the named portal, audit/export or KPI view and returns the observed JSON value; return `None` for unavailable evidence. The adapters must not derive evidence from the actor's assertion of success. `contains` accepts text observations only; absent or incompatible evidence is inconclusive, never a pass. Adapter exceptions `InfrastructureFailure` and `JourneyIncomplete` produce distinct non-passing run statuses; unexpected errors propagate and must be surfaced by the caller. Results distinguish deterministic and qualitative checks, include severity and evidence identifiers, record the contract hash and report `fail`, `inconclusive`, `infrastructure-failure`, `incomplete` or `pass`. A failure takes precedence over inconclusive checks. Retain the protected observation separately; this skeleton does not persist evidence. Never interpret a completed process as a pass without inspecting its result.

Without a configured judge, qualitative checks are inconclusive. A second-model judge can be configured for them; see [Second-model judge for qualitative checks](#second-model-judge-for-qualitative-checks). `equals` compares numbers by value, so `78` and `78.0` match; text, numbers and booleans never match each other.

The maintainer and assurance owner must still choose visible/held-out counts and approve the scenario list and qualification settings. The existing minimum remains **five distinct visible cases per applicable non-serious scenario group and serious risk**, with more where required. Private held-out cases exist for four scenario groups (case creation and requirements approval, system and case limits, human escalation, organisation access); every other group has visible cases alone and stays inconclusive for insufficient cases. A partial visible run, or these harness tests, does not satisfy full qualification. The provisional 95% target applies separately per non-serious group; any serious failure is flagged separately. All qualification results are advisory under #27, with missing, incomparable, untested and inconclusive evidence visible. Do not claim production reliability, live-system readiness or legal compliance.

Later work must implement and validate real product adapters, isolated execution, independently protected evidence retention, environment lifecycle, matched run metadata, case coverage, seeded defects, KPI reconciliation and any approved second judge. This foundation does not claim those capabilities exist.

## Matched synthetic journey reporting (#84)

`oracle.run_matched_journey` records one scripted or model-driven synthetic
journey. The scripted adapter receives `(surface, steps)`; the model-driven
adapter receives only `(surface, persona, goal)`, never the contract checks or
expected outcomes. A separate read-only `observe(surface, evidence)` adapter
provides evidence after the actor finishes. Actor return values are not outcome
evidence; a reported job exit code is retained only as execution metadata.

Supply `environment_profile`, `application_version`, `policy_version`,
`input_profile`, and `evidence_requirements` in the run metadata. Each result
keeps deterministic and qualitative findings separate from the actor's return,
per-check independent evidence availability/references, evidence coverage,
journey and evidence-collection timings, separate measurable cost fields
(currency, amount, token counts and compute seconds), model identity/settings,
and execution conditions.
`oracle.compare_runs` preserves those mode-specific fields, reports known
precondition mismatches as `not-comparable`, and keeps incomplete,
infrastructure-failed and evidence-inconclusive runs distinct. Different
execution conditions and model settings are reported rather than silently
discarded.

### Pair-level checks

Some contract checks describe the scripted/model-driven pair rather than one
run (for example MATCH-001 `shared-comparison-preconditions` and
`mode-specific-measurements`, and the MATCH-002 classification checks). The
product runner names them with `run_matched_journey(..., pair_checks=[...])`;
both runs must name the same contract check IDs (unknown IDs raise
`ValueError`). Those checks are never sent to the per-run `observe`, are listed
with `scope: "pair"` and no reference in the run's `independent_evidence`, and
a run whose other checks pass reports `pending-pair-checks`, never `pass`.
Each run record carries an oracle-issued `run_id`.

`compare_runs(scripted, model_driven, observe_pair=...)` then calls
`observe_pair(surface, evidence, pair)`, where `pair` is the oracle-issued
identity `{scenario_id, contract_sha256, scripted_run_id,
model_driven_run_id}`. The observer must return `None` (unavailable) or
`{"value": <observed>, "pair": <the same identity>, "reference": <evidence
reference>}`. The report adds `pair`, `pair_status`, `pair_reason`,
`pair_checks` and `pair_evidence` (with `provenance` of `matched`, `missing`,
`mismatched` or `not-observed`). It fails closed:

- no observer, unavailable values, or missing or mismatched provenance leave
  the check `inconclusive` and drop any reference;
- pairs with any precondition difference, different pair-check declarations,
  missing run IDs or a run that did not complete are not pair-observed;
- an `InfrastructureFailure` from the observer yields `infrastructure-failure`;
- only a pair-check `fail` or all-`pass` pair checks can change the overall
  result, and only after the existing approval, adapter and comparability
  gates.

Declaring a check pair-level only moves where it is observed; it cannot make
the check pass. Provenance is echoed by the observer adapter, not
cryptographically verified, and run records are not tamper-evident, so reports
state that limitation. The harness does not create evidence references, set
`evidence_adapter_status`, or turn an approval assertion into an approval.
The runner accepts unapproved contracts for exploratory work without creating
an approval assertion. In that case it labels expectations
`draft-unapproved`; even when draft checks happen to match, the qualification
outcome remains `inconclusive`. An approval record is still only an assertion
under the custody limitations above; it is not an authenticated approval.

**Current #84 limits:** `MATCH-001.json` and `MATCH-002.json` have maintainer
approval assertions for their unchanged current versions, but those assertions
do not establish qualification. This foundation has no supplier-portal adapter, no
independently protected MATCH evidence adapter, and no configured model/runtime
adapter. The existing local case-approval prototype exercises an officer
workspace, not the supplier journey in these contracts. Therefore this change
provides run-control/reporting primitives and their synthetic adapter tests,
not actual MATCH product journeys or qualification evidence. Reports mark
unconfigured adapters and unknown provider-served model identity explicitly.
No Azure testing, deployment, live identity, procurement or signing integration
is involved.
