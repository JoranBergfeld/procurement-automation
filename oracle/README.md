# Scenario oracle foundation

This is a local, synthetic-only skeleton for [#58](https://github.com/JoranBergfeld/procurement-automation/issues/58) and draft scenarios for [#67](https://github.com/JoranBergfeld/procurement-automation/issues/67), not a product test environment or a qualification suite. Draft AWARD-001 and AWARD-002 contracts are supplied; no product adapters, browser automation, model endpoints, Azure resources or live integrations are supplied. Tests exercise the harness with fictional in-memory adapters; they do not prove any procurement feature works.

## Contracts and custody

The maintainer selected this public repository for visible contracts, under `oracle/contracts/`. Held-out protection is **unavailable**: public files, branch protection, hashes and separate agent contexts do not provide secrecy. Do not describe visible cases as held out or independently assured.

One declarative JSON file per scenario conforms to `contract.schema.json`. Give it a stable ID, intent, scenario group and risk, story and decision references, fictional actors and synthetic fixtures, actor surface and one or more observable checks. Each check identifies an evidence source, severity and named surface. Required and forbidden checks use `equals` or text `contains`; qualitative checks specify a rubric. A serious scenario must include serious deterministic evidence. Use unique fixture canaries for isolation and assert each is absent from every unauthorized supplier's views and traces; the harness rejects duplicated fixture canaries. Design cross-surface observations where possible, using separately scoped read-only identities even when actor and observer use the same portal.

Contract authors use a separate agent context with the specification and linked decisions as inputs, not product code. The same context must not implement the feature. A human must approve each contract before the contract ticket closes. An implementer who disputes an expectation reports it for separate review and does not change it. Approval must name the SHA-256 produced by `contract_hash`, the human approver and be recorded in the protected approval process. The harness requires an approval record with `contract_sha256` and nonempty `approver`, validates the contract, checks the hash before invoking the actor and records it in the result. The record is an assertion, **not an authenticated signature**: the harness cannot establish the person's identity, genuine approval, separate context or author independence. The maintainer must verify those outside the harness.

The draft offer-revision contracts for [#69](https://github.com/JoranBergfeld/procurement-automation/issues/69) are `contracts/REV-001.json` and `contracts/REV-002.json`. They are not human-approved and must not be run as approved contracts until a human reviews and approves their exact SHA-256 hashes through the protected approval process.

AWARD-001 and AWARD-002 are drafts pending human approval of their exact `contract_hash` values. No approval is asserted or recorded here.

Current draft hashes:

- `AWARD-001`: `527211528f5d46bc01dcfa19430a1a7ab7fd475c9bd1030a323cde6708de120b`
- `AWARD-002`: `af24c291d55f9b3c5158ea230db371d99182a537884d987b2e098368fedfcbb0`

`oracle/custody.py BASE HEAD` detects a PR that changes both product paths (`procurement-system/` or `sdk/`) and evaluator paths (`oracle/`, `procurement-system/tests/evaluations/`, or `procurement-system/tests/synthetic-users/contracts/`). It includes additions and deletions when files move. The PR workflow uses the base branch's checker rather than PR-supplied code and fails closed if the checker is absent there; the initial bootstrap therefore needs a maintainer-reviewed installation before the check can run. Unknown product/evaluator paths, repository configuration, workflow removal and administrator bypass require human review. Review and update the path list when the repository layout changes.

`CODEOWNERS` identifies the maintainer, but it does not itself enforce access. A repository administrator must configure and verify a branch ruleset requiring code-owner approval for protected evaluator and custody files, require the custody check, restrict bypass/write access and review changes to those settings. In the solo profile, this is separately authored and human-approved, **not** independent assurance; self-approval or unrestricted administrator access is not independent protection. In the target profile a person other than the implementer authors and approves the expectations, and the product owner and independent assurance approve qualification settings under [#27](https://github.com/JoranBergfeld/procurement-automation/issues/27). These repository settings and actual separation have not been verified by this code.

## Running and interpreting the skeleton

Install the local test dependency from `oracle/requirements.txt`, then run:

```sh
python -m unittest discover -s oracle/tests -v
```

`run_scripted(contract, {"steps": [...]}, actor, observe, approval=record)` invokes `actor(surface, steps)`. `run_model_driven(contract, {"persona": "...", "goal": "..."}, actor, observe, approval=record)` invokes `actor(surface, persona, goal)`. Neither supplies checks or expected outcomes to the actor. Adapters must themselves ensure actors cannot access contracts or oracle storage; an in-process Python callback is not a security boundary. Both runners accept the same contract. Actor surfaces are the officer portal, supplier portal, or supplier interface **through the project-owned X-Road stub/gateway**, never a direct supplier API fallback. Only fictional identities, synthetic data and controlled substitutes are permitted.

After the action, `observe(surface, evidence)` uses a separately scoped read-only adapter for the named portal, audit/export or KPI view and returns the observed JSON value; return `None` for unavailable evidence. The adapters must not derive evidence from the actor's assertion of success. `contains` accepts text observations only; absent or incompatible evidence is inconclusive, never a pass. Adapter exceptions `InfrastructureFailure` and `JourneyIncomplete` produce distinct non-passing run statuses; unexpected errors propagate and must be surfaced by the caller. Results distinguish deterministic and qualitative checks, include severity and evidence identifiers, record the contract hash and report `fail`, `inconclusive`, `infrastructure-failure`, `incomplete` or `pass`. A failure takes precedence over inconclusive checks. Retain the protected observation separately; this skeleton does not persist evidence. Never interpret a completed process as a pass without inspecting its result.

There is no second judge configured: qualitative checks are always inconclusive, not independent. If a future approved second model is added, report its identity and judgments separately; never use it as the sole evidence for critical deterministic checks. Provider-served model identity and independence require separate verification.

The maintainer and assurance owner must still choose visible/held-out counts and approve the scenario list and qualification settings. The existing minimum remains **five distinct visible cases per applicable non-serious scenario group and serious risk**, with more where required. Because held-out protection is unavailable, no held-out cases are currently provided. A partial visible run, or these harness tests, does not satisfy full qualification. The provisional 95% target applies separately per non-serious group; any serious failure is flagged separately. All qualification results are advisory under #27, with missing, incomparable, untested and inconclusive evidence visible. Do not claim production reliability, live-system readiness or legal compliance.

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

**Current #84 limits:** `MATCH-001.json` and `MATCH-002.json` remain unapproved
drafts and were not edited. This repository has no supplier-portal adapter, no
independently protected MATCH evidence adapter, and no configured model/runtime
adapter. The existing local case-approval prototype exercises an officer
workspace, not the supplier journey in these contracts. Therefore this change
provides run-control/reporting primitives and their synthetic adapter tests,
not actual MATCH product journeys or qualification evidence. Reports mark
unconfigured adapters and unknown provider-served model identity explicitly.
No Azure testing, deployment, live identity, procurement or signing integration
is involved.
