# Qualification report: protected oracle results

Decision record for [#92](https://github.com/JoranBergfeld/procurement-automation/issues/92). The issue remains canonical. Related assumptions: [Qualification report: protected oracle results](../assumptions/qualification-protected-results.md).

## Status

Implemented for synthetic data on 2026-12-05 by an implementer session under the repository owner's delegation. **Not reviewed by the owner.** No report has yet been built from a protected run on `main`.

## Context

The advisory qualification report only ever saw self-reported counts, so it always answered flagged or inconclusive. The oracle side now publishes a content-free, group-level report from a private held-out run (`held-out-report/v1`). The qualification decision in [#27](https://github.com/JoranBergfeld/procurement-automation/issues/27) keeps evaluation outside the procurement agent system and makes results advisory.

## Decision

- The existing `/reporting/qualification` snapshot accepts an optional `protectedOracleResults` document for the agent release named by `agentVersion`. It is accepted only in the published group-level form. Unknown or per-case fields are rejected.
- The report shows, per scenario group, visible and held-out coverage, outcomes, missing evidence, the baseline and regression state, and the approver and basis of the expectations and settings. Results for another release are shown as not applied.
- Status comes from the protected results when they apply: `flagged`, `inconclusive` or `criteria-met-advisory`. Without them the report stays flagged or inconclusive as before.
- `qualified` is always `false`. The product owner's decision and any administrator override are recorded and shown beside the result; they never change it and never waive guardrails.
- The agent runtime does not read qualification reports or held-out results. The only product code that touches the held-out lane is a test-side adapter that receives journey steps and reads the audit export.

## Held-out variants of campaign scenarios (added 2026-12-06)

The held-out lane needed journeys for scenario groups other than case creation, and those journeys and their observation logic live in the campaign scenario modules. A product-side bridge, `src/campaign/held-out-variant.ts`, runs a private variant of a public scenario: the variant document supplies other step arguments for some stages, and everything else (actors, operations, read-only observers) comes from the registered base scenario. The variant never carries checks or expected values, cannot add observations, and runs only under the local simulation. It is built against scenario definitions, not their internals, so it follows changes to the modules.

Limits: variation is confined to step arguments within the seeded fixtures; the observers are the public scenario's, so a variant whose evidence the public observer does not look for stays inconclusive; and the product code that runs the variant sits in the same job that can read the private cases.
## Consequences

- A report can now say what the protected run found for a group, instead of only that evidence is missing.
- The document's authenticity is not verified by the endpoint. Anyone holding the mock `assurance-owner` identity can submit a well-formed document.
- No qualified baseline exists, so every group is a first baseline and no regression is reported.
- Cost is not measured, so a group that meets its target is still flagged for a missing measurement.

## Open questions

- Verifying the workflow's attestation of the report before accepting it.
- Recording a qualified baseline once the product owner accepts a release, so later releases get a regression comparison.
- A model-driven evidence path and a second judge for qualitative checks.

## Sources

- Issues [#27](https://github.com/JoranBergfeld/procurement-automation/issues/27), [#77](https://github.com/JoranBergfeld/procurement-automation/issues/77), [#92](https://github.com/JoranBergfeld/procurement-automation/issues/92).
- `procurement-system/src/officer-workspace/qualification.ts`, `procurement-system/tests/end-to-end/qualification.test.mjs`, `procurement-system/tests/end-to-end/held_out_adapter.py`.
- The sample report in `procurement-system/tests/end-to-end/fixtures/held-out-report.sample.json` was written by the oracle runner from synthetic, non-private sample cases.
