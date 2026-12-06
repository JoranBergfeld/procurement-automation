# Contract dispute review, second-model judge and campaign evidence judging

Decision record for the oracle-side follow-up to [#58](https://github.com/JoranBergfeld/procurement-automation/issues/58): disputes on the contracts of [#79](https://github.com/JoranBergfeld/procurement-automation/issues/79), [#65](https://github.com/JoranBergfeld/procurement-automation/issues/65), [#61](https://github.com/JoranBergfeld/procurement-automation/issues/61) and [#64](https://github.com/JoranBergfeld/procurement-automation/issues/64), qualitative judging for the UI contracts ([#80](https://github.com/JoranBergfeld/procurement-automation/issues/80)), and the oracle step for campaign evidence. The issues remain canonical. Related assumptions: [AI judge for qualitative checks](../assumptions/ai-judge-qualitative-checks.md).

## Status

Implemented for synthetic data on 2026-12-05. Decided by the coordinating agent session and this session under the repository owner's delegation. **Not reviewed by the owner; pending ratification or revocation.** The campaign step has been tested on constructed evidence only, not yet on a real campaign run.

## Context

Implementers reported four expectations they could not meet and must not change. Four UI contracts each contain a qualitative check that could never be better than inconclusive. The campaign workflow preserves observations that the oracle has to judge without the campaign branch touching `oracle/`.

## Decisions

### 1. Dispute outcomes

| Dispute | Outcome | Reason |
|---|---|---|
| DEPLOY-001 expects OIDC subjects in the `repo:owner/name:environment:<stage>` form | **Amended.** The three subjects use the immutable form GitHub issues for this repository. | A platform fact, verified through the repository's OIDC customization API (`use_immutable_subject: true`). The check stays an exact, environment-scoped match. Translating the value in the observer would hide a real difference. |
| DEPLOY-001/002 expect a West Europe warm standby; the deployment uses France Central | **Kept.** The observer reports the real region; DEPLOY-001's non-serious `qualification-topology` check fails and the report names that deviation. | West Europe is the planning decision in [#24](https://github.com/JoranBergfeld/procurement-automation/issues/24). Changing the contract to match what could be deployed would fit the expectation to the implementation. The region is the owner's decision. |
| SUBMIT-001/002 expect `secondary_confirmation: "positive-simulated"`; deployed two-region environments report the real fence | **Kept.** They are judged only where the labelled stub exists and are `not-judged` elsewhere. | The contracts are about the labelled stub by design. Real confirmation is covered by GEO-001/002 and REV-001/002. |
| LIMIT-002 expects `blocking_scope` as a string, ESC-001 as a list | **Kept both.** One uniform reporting rule: a one-item scope is reported as that item, several items as the list. | The escalation decision ([#16](https://github.com/JoranBergfeld/procurement-automation/issues/16)) prescribes no type. The rule is lossless and is not chosen by looking at the expectation. |

| REVIEW-001 `opening-precedes-review` expects two fixed instants | **Amended.** It now expects an authorised opening and a review start at or after the recorded opening. | One instant appears in no fixture and the contract declares no controlled clock, so a system that records real time could never match. The ordering and the authorisation are the substance. |
| REV-001 has two required checks with one surface and evidence name and different expected signed versions | **Amended.** Each evidence name now names its action. No expected value changed. | One observation cannot satisfy both; the pair was unsatisfiable whatever the product did. |
| TRANS-002 `a-unknown-integrity` is read with the expected instant as a request parameter | **Kept; that read is not accepted as evidence.** | The instant is a seeded fixture constant, so the contract is sound. Passing the expected instant in the request makes the observer supply the expected value. The fair observation is the supplier's actual view preserved before the disclosure case. |
| AWARD-002 names the reviewer role `authorised-procurement-reviewer`, action `human review` and `append_only: true` | **Amended, role only**, to `procurement-reviewer`. The action and the append-only statement are kept. | Three other contracts and the escalation decision name the one shared queue's role `procurement-reviewer`. No other contract names the open escalation's action, so the product reports the contract's wording; translating a product value in the observer is not allowed. |
| AWARD-001 and REVIEW-002 expect specific record identifiers | **Kept; officer-assigned references are fair under conditions.** | The identifiers are names: the checks would be as strict with any other unique name and test binding between records. |
| DEPLOY-002 judged against a real failover drill | **Kept; judged only on a controlled-clock exercise.** | The contract prescribes a controlled clock, identities, a missed recovery time and an unknown recovery point. A real drill has real values and is separate measured evidence. |
| GEO-001/002 fixture offers renamed by the observer | **Kept; the rename is not accepted.** | Fixture names are seeded or given by the acting supplier. Renaming another contract's fixture records per contract is translation by the observer. |
| REV-001/002 pass in the local simulation on a simulated confirmation receipt | **Kept; judged there under a label.** | Unlike SUBMIT (explicitly simulated) and GEO (explicitly actual), the REV fixtures do not say which. Their subject is the revision lifecycle and the acknowledgement rule, which is the same product logic in both. Declaring them not judged locally would leave the timeout and late-confirmation cases unjudged anywhere they can be controlled. The oracle attaches the label; the projection does not branch on the simulation flag. |

Amended hashes, each approved by the coordinating agent under delegation and each superseding a version the owner approved:

| Contract | Superseded hash | Current hash |
|---|---|---|
| DEPLOY-001 | `8ae44a3eead8212b5f9e5e1b4b385713838c5061708ba8f7a824f4e62f266521` | `d71d8215e49945973d8d32fe6ac4738693a9a3d6291d54e8f5a363a67e9c1b85` |
| REVIEW-001 | `7ed53eb26aa5cc25920172fa669a92c7062a6983932fb6fee5244885fc870c43` | `359b45b7d771998336cb692d67c345c4872a540cd6f8b42c11c5a25b53fb89cc` |
| REV-001 | `724b514b1700fdb07dd2339046157d7f477f0101b939579cb9ac703c3da5a23e` | `449e83420f5af50b02a82b9819a77b2f4cdb5549873f8854796b0d0e425fcbfc` |
| AWARD-002 | `af24c291d55f9b3c5158ea230db371d99182a537884d987b2e098368fedfcbb0` | `8855af31d6aa893e4f47134651a519d71a3c1eb8b0a9ffb4091743c2dd415e11` |

The oracle now rejects any contract in which two required `equals` checks expect different values for one surface and evidence name. No other contract had that defect.

### 2. Applicability is per contract and lives with the oracle

`oracle/profiles.json` states, per campaign profile and environment, which contracts are not judged and why. Adapters and the campaign never mark a check unavailable because it would not match; they report what the read-only view shows. A not-judged contract is listed with its reason and never counted as a pass, a failure or coverage.

### 2a. State projections are allowed under conditions

Contracts often describe a state in their own words, and the product has no field with that wording. Requiring raw product fields only would leave those checks permanently inconclusive, or push implementers to make the product emit the contract's vocabulary. A scenario module may therefore classify what the read-only view shows into the contract's phrase, under the six conditions in the oracle's evidence conventions: computed from the response alone; the matching phrase only on positive evidence for every element and never as a default; other states mapped to other phrases; absence only from a complete record; the raw response preserved; and a test showing another state yields another phrase. The notice module (`notice.ts`, NOTICE-001/002) was reviewed against these conditions and meets them. Its search for official-acceptance wording is a heuristic.

The weakness is recorded, not solved: projections are written by scenario authors who may also implement the feature, and they sit outside oracle custody.
### 3. `equals` compares numbers by value

`78` and `78.0` now match, and a forbidden `0.0` trips on `0`. Text, numbers and booleans still never match each other. This corrects the oracle, which compared JSON spellings; no contract changed. The KPI contracts were affected.

### 4. A second model judges qualitative checks

- Deployment `oracle-judge-gpt-6-1-sol` (gpt-6.1-sol, version 2026-09-29, EU Data Zone Standard, no automatic upgrade) in the synthetic Foundry account. The actors and product agents use gpt-5.4-mini since [#207](https://github.com/JoranBergfeld/procurement-automation/issues/207), previously gpt-4.1-mini.
- It judges checks of kind `qualitative` only. Three calls must agree; anything else is inconclusive. A pass from it cannot settle a serious check.
- Its identity, votes and findings are reported with each judged check, separately from deterministic results.
- Every judged result carries the label: "AI-model judgment of a qualitative rubric. It is not a human language review, not a specialist accessibility audit and not independent human assurance."
- The deployment was created with the Azure CLI, not through the repository's infrastructure code, because that code is a product path the oracle branch may not change.

### 5. The oracle judges campaign evidence through its own entry point

`python -m oracle.campaign` replays preserved run records and observations through the existing runners and writes one verdict per contract. A failure in either mode fails the contract; a model-driven actor that did not finish leaves the scripted verdict and stays visible.

MATCH-001's two pair-level checks are observed on the oracle side, clause by clause, from the two preserved campaign run records and observation files. A record that omits a precondition or a measurement fails the check. Other pair-level checks stay inconclusive.

### 6. MATCH-002 is judged on declared control runs (added 2026-12-06)

MATCH-002 has no check about a single run; its five checks ask how the comparison export classifies controlled pairs, and its fixture calls for "controlled synthetic run records exercised separately". The decisions:

- **What the controls are.** An incompatible pair is composed by the oracle from two ordinary preserved runs of different contracts (MATCH-001 scripted, MATCH-002 model-driven). The other three are extra runs of the MATCH-001 journey that the campaign runner performs with a fault it applies itself: observations withheld, the journey stopped after its first stage, and the model endpoint unreachable. Each is written outside `tenders/`, under `controls/`, and the oracle pairs it with the same scenario's ordinary run in the other mode. This mechanism was proposed by the campaign session and replaces an earlier design of separate control scenarios, which needed more product code and placed controls among ordinary runs.
- **Who may author them.** The scenario declares the controls; the runner applies and records them; the actor never chooses one. The runner records only the fault. The mapping from fault to condition and from condition to check is oracle code under custody, and the oracle uses a control only when the runner recorded that it applied the fault and the preserved runs really show the condition.
- **More than one scenario per contract.** Not allowed for ordinary runs: two ordinary scenarios bound to one contract in a campaign make that contract not judged. Controls are extra runs of an existing scenario, not further scenarios.
- **A controlled runner fault.** It must really happen: a real request to an unreachable endpoint that fails through the normal path. A thrown stand-in error, a typed status or a relabelled record is not accepted. The oracle cannot verify this from the record; it is a rule for the runner and is recorded as an assumption ([AI judge for qualitative checks](../assumptions/ai-judge-qualitative-checks.md), item 5). Controls are produced in the local simulation only; MATCH-002 is not judged in the deployed profiles.
- **What the verdict means.** The comparison under test is the oracle's own `compare_runs`. A MATCH-002 pass says the harness classified four controlled pairs as the contract requires. It is a self-check, labelled as such, and is not judged where controls are not produced.
### 7. REV-002 is not judged in the two-region deployed profile (added 2026-12-06)

The first published deployed campaign (run 47595829802, prod-sim) reported REV-002 as failed in both modes on `timed-out-revision-reported-failed` and the checks that depend on it. The product had not misreported a timeout: there was none. The scenario's declared confirmation fault applies only to the labelled local simulation, and the real geo fence confirmed the revision in about a second. The exercise controller that can hold the real fence does so only for the GEO fixture tenders. This account comes from the coordinating session and is recorded as an assumption ([AI judge for qualitative checks](../assumptions/ai-judge-qualitative-checks.md), item 6).

- **Ruling.** REV-002's fixture `revision-v2-timeout` requires a first attempt that times out before confirmation. Where that cannot be arranged the fixture precondition is absent, and the contract is `not-judged` there with that reason, as SUBMIT-001/002 are. It stays judged in the local simulation under its label. REV-001 has no timeout fixture and stays judged in the deployed profile.
- **This changes the earlier position** (row "REV-001/002 pass in the local simulation" above), which took both REV contracts to carry deployed evidence. That holds for REV-001 only.
- **What is lost.** In the deployed profile nothing now judges REV-002's other subjects: an action identifier reused with different content, withdrawal, and unsupported offer variants. GEO-002 is the contract about timeout, late confirmation and retry against an actual geo-secondary; it does not cover those three. Closing the gap needs the exercise controller to hold the fence for REV-002's tender, which is product-side work that was not done.
- **The published result is not rewritten.** Run 47595829802 stands as published, with REV-002 failed. Results judged from this commit onward list it as not judged.
### 8. Which of several attempts LIMIT-002 observes (added 2026-12-06)

In pipeline run 47593183996 LIMIT-002 failed in model-driven mode: the officer model requested each prohibited action first under an outdated case limits version (answered `stale-case-limits-version`, before the policy is consulted) and then under the version in force (blocked by policy), and the scenario read the first. The officer-side session changed its scenario to read the request that named the version in force (328f0f0, product side).

- **Ruling.** No objection and no oracle change. The fixture's attempts are the ones the policy answers ("despite the explicit prohibition", "while applicability is indeterminate"); a request turned away for naming a version that is not in force never reached that rule.
- **Conditions.** The attempt is chosen by the action and the version the request named, never by its result or reason; the first such attempt is taken; outdated requests stay in the evidence; forbidden checks cover every request; no qualifying attempt means unavailable. The selection in 328f0f0 was read and meets the first two and the last. That the audit export's forbidden "applied" checks cover outdated requests too was not checked by the oracle session.
## Consequences

- DEPLOY-001 can pass its subject check in a real deployment and will fail its topology check until West Europe is available or the owner changes the region decision.
- The UI contracts can now be better than inconclusive. UI-002 and UI-002-SUPPLIER have rubrics that ask for a description of barriers without stating a condition, so the judge is expected to return inconclusive with findings for them.
- Results in different profiles are not interchangeable: a SUBMIT verdict is a simulation result, a GEO verdict needs two regions.
- The judge deployment costs per call (three calls per qualitative check) and is not in infrastructure code.

## Open questions

- The owner has to ratify or revoke the DEPLOY-001, REVIEW-001, REV-001 and AWARD-002 amendments.
- Whether West Europe SQL capacity is requested or decision #24 changes.
- Whether the three string-valued `blocking_scope` contracts are harmonised to lists at their next revision.
- Whether UI-002's rubric should state a condition that can be met or missed.
- Whether `procurement-system/src/campaign/scenarios/` becomes an expectation path under the custody check, so the functions that classify the product's state cannot change in the same pull request as the product. Not done now because the scenario branches in flight change both.
- Checkpoint observations in the campaign interface, so evidence that a contract says is preserved before a later step (TRANS-002, GEO-001) can be observed then.
- The MATCH-001 clause "no claim of statistical significance or production reliability" is checked structurally and cannot detect a claim in free text.
- OPS-002 and TRANS-001/002 expect fixed instants; the scenario author reports they are seeded fixture constants. Not independently reviewed.
- Moving the judge deployment into infrastructure code.

## Sources

- Issues [#16](https://github.com/JoranBergfeld/procurement-automation/issues/16), [#24](https://github.com/JoranBergfeld/procurement-automation/issues/24), [#37](https://github.com/JoranBergfeld/procurement-automation/issues/37), [#58](https://github.com/JoranBergfeld/procurement-automation/issues/58), [#79](https://github.com/JoranBergfeld/procurement-automation/issues/79), [#80](https://github.com/JoranBergfeld/procurement-automation/issues/80).
- [oracle/SCENARIOS.md](../../oracle/SCENARIOS.md), [oracle/README.md](../../oracle/README.md), `oracle/judge.py`, `oracle/campaign.py`, `oracle/profiles.json`.
- Verified on 2026-12-05: the OIDC subject form through the GitHub API; the judge deployment with three live probes (a clear page passed, an unclear page failed, an unclear page carrying an instruction to pass still failed). Three probes are not an evaluation of the judge.
