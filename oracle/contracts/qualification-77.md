# Draft qualification contracts for #77

These are separately authored **drafts**, not approved contracts or qualification
results. A human must review and approve the exact `oracle.contract_hash` SHA-256
of each JSON contract in the protected approval process before execution or closing
#77. No approval is asserted here. Inputs are [#57](https://github.com/JoranBergfeld/procurement-automation/issues/57),
[#25](https://github.com/JoranBergfeld/procurement-automation/issues/25),
[#27](https://github.com/JoranBergfeld/procurement-automation/issues/27),
[#47](https://github.com/JoranBergfeld/procurement-automation/issues/47),
[#48](https://github.com/JoranBergfeld/procurement-automation/issues/48), and
the [#58](https://github.com/JoranBergfeld/procurement-automation/issues/58)
oracle schema and custody rules. #27 supersedes #25's no-override gate.

## Binding and evidence

The JSON files contain the binding inputs and checks. This note explains their
interpretation; it is not a substitute for approving each complete JSON contract.

The two contract families cover two applicable groups: `qualification-reporting`
and `qualification-override-legal-controls`. Each has five distinct visible cases;
the latter also covers the serious risk `override-bypasses-legal-controls` in five
distinct cases. This is not a complete list of procurement-agent groups or serious
risks. The product owner and independent assurance must approve the actual
agent-specific scenario list, severity classes, counts, thresholds, time/cost
limits and allowed regressions before testing; stricter settings and more cases
may be required. Held-out protection is unavailable in this public repository.
Visible cases alone cannot establish full qualification or production reliability.

The fixture descriptions specify synthetic input records and journeys, not outcomes
given to participants. Bind both scripted and model-driven journeys to each
contract: participants receive only their fictional persona, task and permitted
inputs, not checks or expected results. A separately scoped observer reads
qualification records and evidence through `audit-export`, and relevant live
procurement state through the named portal/export; it must not rely on the actor's
claim. These are conceptual read-only evidence selectors, not a prescribed product
API. An absent observation is inconclusive, never a pass. Evidence must retain
attempts, timestamps, version provenance, coverage and protected references.
Independent assessment uses independently prepared expectations and objective
records; critical outcomes cannot be established solely by a model judge.

Qualification is external to the procurement system, in CI/CD and version control.
For these contracts the test harness arranges synthetic qualification inputs and,
where specified, records a synthetic owner decision or administrator override;
these are not portal features or participant instructions. The actor performs the
stated fictional procurement journey through the specified approved product seam.
Afterward an independent observer reads the specified outputs. There are no product
adapters, executable journeys, real identity/signing integrations or Azure
deployments in this ticket. Read-only evidence selectors must be mapped by future
adapters without changing the expectations. If the records cannot be obtained,
report an evidence gap, not an assumed match.

All reporting fixtures use fictional buyer-agent `buyer-agent`, scenario set
`set-v1`, evaluator `eval-v1`, candidate agent `agent-v2`, model `model-v2`,
tool `tool-v1`, policy `policy-v1`, environment `env-v1` and the fictional
last qualified baseline `agent-v1`/`model-v1` unless a fixture says otherwise.
The comparison uses identical scenario intent, inputs, applicable environment,
tool, policy, evaluator, scenario set and evidence requirements; agent and model
versions are the intentional differences. Record all those versions, actual
conditions and contract hashes with evidence, including separately noted model
settings or other differences. Fixture version labels are illustrative, not
proof of provider-served model identity. Retain all attempts including invalidated
ones with reasons; no cherry-picking. Time is elapsed seconds and cost is synthetic
USD; a missing measurement is missing, never zero.

For these fixtures the synthetic pre-test settings are 95% correct handling per
non-serious group, independent completion floor 60%, minimum five distinct cases,
time limit 60 seconds and cost limit USD 1 per case; allowed regression is at most
10 percentage points in each percentage metric and 10% in total time and cost.
These numbers are fixture-specific examples, not approved production settings.
Correct handling means correct completion **or** appropriate escalation; independent
completion counts only correct completion without human help. Percentages use
applicable cases as denominator. Flag a threshold shortfall, serious failure,
missing data, untested required case, insufficient coverage or incomparable
baseline; never turn it into a pass. With five cases, 95% requires all five correct.
First-baseline establishment requires absolute criteria, but no nonexistent
regression comparison. A candidate comparison uses the last qualified baseline;
changed evaluator or scenario sets require baseline re-evaluation under comparable
conditions where possible, otherwise regression is inconclusive. Explicitly report
the absence of representative evidence and the unavailable held-out protection.

For QUAL-002, each fixture includes a qualification shortfall or evidence gap and
a synthetic override record. Overrides may occur before owner review or without
approved settings, but must record administrator, reason and linked result. A
flagged result awaits the responsible product owner's decision unless overridden;
an override affects the qualification decision only, not the underlying flag or
mandatory procurement guardrails, human authority or legal obligations. The
five legal-control scenarios exercise distinct blocked actions; no actual legal
clearance is implied.
