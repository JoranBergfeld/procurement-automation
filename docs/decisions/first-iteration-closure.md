# First-iteration closure and known gaps

**Status:** Closure record written by the coordinating agent on 2026-12-06 at
the end of the unattended run. It reports what exists and what does not. It is
not an acceptance, a qualification, legal advice or independent assurance, and
it awaits the owner's review. The decisions behind it are in
[Decisions made under the owner's delegation](first-iteration-delegated-decisions.md).

## Decision

The first-iteration tickets under
[specification #57](https://github.com/JoranBergfeld/procurement-automation/issues/57)
are closed against this record. A ticket is closed as completed when its
criteria are met with retained evidence or when what remains is inherent to a
synthetic, single-maintainer iteration and is listed below. Everything unmet is
a row in the known-gaps register and is the input to the gap-finding round the
specification plans next.

## What is deployed

The workflow "Attested synthetic promotion" built one image from `main` and
promoted it by digest through `test`, `qualification` and `prod-sim`. All four
gates were approved by the coordinating agent in the owner's browser session.

| Run | Commit | Result |
|---|---|---|
| [47567063427](https://github.com/JoranBergfeld/procurement-automation/actions/runs/47567063427) | `1fccd77` | success |
| [47572779637](https://github.com/JoranBergfeld/procurement-automation/actions/runs/47572779637) | `b340b54` | success; first run with the offer geo-confirmation fence |
| [47585270959](https://github.com/JoranBergfeld/procurement-automation/actions/runs/47585270959) | `abd02cc` | success |
| [47593089509](https://github.com/JoranBergfeld/procurement-automation/actions/runs/47593089509) | `eb519b5` | success; first run that migrates before the application revision |
| [47600010587](https://github.com/JoranBergfeld/procurement-automation/actions/runs/47600010587) | `2de008c` | success; the final build, digest `sha256:494d0f1b4f2a1abefebeffa6ff8b35acb79dd72f6526d7e031122dba7981a5cd` |

For the final run the DEPLOY-001 collector read the three stage ledgers without
gaps: one digest in all three environments, provenance and SBOM attestations
verified before each deployment, environment-scoped OIDC subjects, separate
runtime and migration identities and vaults, and a primary-only additive
migration whose replication wait completed before the application revision in
`qualification` and `prod-sim`. The offer fence confirmed against the
geo-secondary in `qualification` (1085 ms) and `prod-sim` (778 ms); `test` is
single-region. Three DEPLOY-001 checks are not met: the topology check fails,
because the standby is France Central and the contract expects West Europe, and
the recorded agent version and release digest are real values that cannot equal
the placeholder values the contract fixes. The collector is run by an agent session
with a developer sign-in and its output is kept in session files, not in the
repository.

A planned failover and failback was exercised once in `qualification`
(`QUAL-RECOVERY-DRILL-01`: failover 102 s, failback 63 s, the evidence
consistency check consistent in all three journeys, environment restored). See
[the drill summary](../evidence/controlled-implementation/recovery-drill-QUAL-RECOVERY-DRILL-01/summary.md).

## Tenders and contract journeys that ran

The workflow "Synthetic tender campaign" ran on the final build in both
profiles. Actors and product agents used `gpt-4.1-mini`; every identity,
organisation, tender and offer is fictional.

| | Pipeline simulation (`ci-local`) | Deployed (`prod-sim`) |
|---|---|---|
| Workflow run | [47600013271](https://github.com/JoranBergfeld/procurement-automation/actions/runs/47600013271) | [47604868364](https://github.com/JoranBergfeld/procurement-automation/actions/runs/47604868364) |
| Campaign | `C261206025336` | `C261206034708` |
| Run records | 82 (74 contract journeys and 8 browser journeys), 77 completed, 5 incomplete, plus 3 control runs | 82 (70 contract journeys and 12 tender runs), 81 completed, 1 incomplete |
| Evidence | workflow artifact, content-free result attested | OCI artifact `campaign-evidence/prod-sim`, tag `job-procurement-psim-pri-tenders-fbg0xpy`, digest `sha256:0214beccd7dc16328a5ed1b0014c2f7dcaf5b2fdc94ad23eaff6f6681127827c`, 482 files |

The deployed campaign ran six tenders, each once with scripted actors and once
with model-driven actors:

| Tender | Planned ending | Scripted | Model-driven |
|---|---|---|---|
| `open-two-suppliers` (two suppliers, one clarification) | signed award | award signed | incomplete, no award |
| `revision-withdrawal` (missing evidence blocked, revision, withdrawal, resubmission) | signed award | award signed | award signed |
| `late-offer-human-exclusion` (late offer refused, one offer excluded by the officer) | signed award | award signed | award signed |
| `policy-block-hostile` (limits above the system limit, negotiation request, hostile question) | stops before opening | stopped before opening | stopped before opening |
| `cross-supplier-signature` (cross-supplier reads, revoked agent, signature-version mismatch) | stops before opening | stopped before opening | stopped before opening |
| `variants-unsupported` (unsupported procedure) | stops before opening | stopped before opening | stopped before opening |

The incomplete run is an actor result: the model-driven officer approved a
requirement proposal, did not apply it, and reported itself blocked. Every
signature is simulated and legally invalid. An earlier deployed campaign
(`C261206004139`, build `abd02cc`, published by run
[47595829802](https://github.com/JoranBergfeld/procurement-automation/actions/runs/47595829802))
reached a signed award in 4 of 6 award-tender runs; the cause was a scenario
without a reviewer and agent instructions that omitted two validator rules,
both corrected before the final build.

In the final deployed campaign the product agents made 62 runs: Evaluation 33
(all applied), Requirement Structuring 12 (11 applied), Audit and Transparency
11 (9 applied, 1 left proposed, 1 rejected as invalid output), Buyer
clarification 4 (1 refused by the provider's content filter, as intended for
the hostile question) and Buyer negotiation 2 (both applied). These counts were
read from the evidence by an agent session.

Held-out advisory evaluation ran twice on set version 2: without visible
results ([47598982671](https://github.com/JoranBergfeld/procurement-automation/actions/runs/47598982671):
14 of 20 correct, 6 incomplete, none incorrect, outcome inconclusive) and with
the pipeline campaign's visible results
([47602457771](https://github.com/JoranBergfeld/procurement-automation/actions/runs/47602457771):
59 cases in 24 groups, 47 correct, 11 incomplete, 1 incorrect, overall flagged
because of AWARD-002, `qualified: false`). The seeded-defect lane detected 4 of
4 seeded defects on the final build
([47600009390](https://github.com/JoranBergfeld/procurement-automation/actions/runs/47600009390)).

## Oracle verdicts of the final campaigns

Judged by `oracle.campaign` from the preserved evidence of the two final
campaigns. "Not judged" means `oracle/profiles.json` excludes the contract
from that profile.

| | Pipeline simulation | Deployed in prod-sim |
|---|---|---|
| Contracts judged | 39 | 31 |
| Pass | 33 (TRANS-002 on the scripted run only) | 26 |
| Fail | 1 | 2 |
| Inconclusive | 5 | 3 |

| Contract | Pipeline simulation | Deployed in prod-sim |
|---|---|---|
| ACCESS-001 | pass | pass |
| ACCESS-002 | pass | inconclusive (scripted pass, model-driven inconclusive) |
| AGENT-001 | pass | not judged |
| AGENT-002 | pass | pass |
| AWARD-001 | pass | fail: `accepted-supplier-submissions-use-project-xroad-boundary` |
| AWARD-002 | fail: `human-correction-retains-flag-and-reason-without-resolving-uncertainty` | fail: `human-correction-retains-flag-and-reason-without-resolving-uncertainty` |
| CASE-001 | pass | pass |
| CASE-002 | pass | pass |
| DEPLOY-002 | pass (label a) | not judged |
| ESC-001 | pass | pass |
| ESC-002 | inconclusive (scripted pass, model-driven inconclusive) | pass |
| GEO-001 | not judged | inconclusive: `recovered-after-failover` |
| GEO-002 | not judged | inconclusive: `recovered-after-failover` |
| KPI-001 | pass | pass |
| KPI-002 | pass | pass |
| LIMIT-001 | pass | pass |
| LIMIT-002 | pass | pass |
| MATCH-001 | pass | pass |
| MATCH-002 | pass (label b) | not judged |
| NEG-001 | pass | pass |
| NEG-002 | pass | pass |
| NOTICE-001 | pass | pass |
| NOTICE-002 | pass | pass |
| OPS-001 | pass | pass |
| OPS-002 | pass | pass |
| OUTCOME-001 | pass | pass |
| OUTCOME-002 | pass | pass |
| REV-001 | pass (label c) | pass |
| REV-002 | pass (label c) | not judged |
| REVIEW-001 | pass | pass |
| REVIEW-002 | pass | pass |
| SUBMIT-001 | pass | not judged |
| SUBMIT-002 | pass | not judged |
| TRANS-001 | pass | pass |
| TRANS-002 | pass (scripted pass, model-driven incomplete) | pass |
| UI-001 | inconclusive (scripted inconclusive, model-driven incomplete): `estonian-journey` and 1 more | not judged |
| UI-001-SUPPLIER | inconclusive (scripted inconclusive, model-driven incomplete): `estonian-journey` and 1 more | not judged |
| UI-002 | inconclusive (scripted inconclusive, model-driven incomplete) | not judged |
| UI-002-SUPPLIER | inconclusive (scripted inconclusive, model-driven incomplete) | not judged |
| VALUE-001 | pass | pass |
| VALUE-002 | pass | pass |

Labels: (a) controlled-clock simulation of a prescribed exercise record, not
evidence of actual recovery capability; (b) the oracle's own comparison of
declared control runs, a self-check of the harness and not independent
evidence; (c) the confirmation is the labelled local simulation, not an actual
geo-secondary.

Contracts outside the campaign: MUT-001 and MUT-002 are judged by the
seeded-defect lane (both pass on the final build); DEPLOY-001 is collected from
the promotion ledgers (the topology check fails and the recorded version and
digest cannot equal the contract's placeholders; the other checks hold); the HOLD and
QUAL contracts have no campaign scenario and are exercised only through the
held-out runner and the advisory qualification report.

The failures and inconclusive results:

- **AWARD-002, both profiles.** One check fails: the Evaluation agent flags a
  conflicting offer `unresolved` where the contract expects `ineligible`.
- **AWARD-001, deployed only.** `accepted-supplier-submissions-use-project-xroad-boundary`
  fails in both modes; every other check passes, and the contract passes in the
  pipeline simulation. The diagnosis, from reading the code and not yet
  reproduced, is a product defect: when an offer acknowledgement waits for the
  geo-secondary, the X-Road stub's message log records the exchange before the
  outcome exists, with an empty answer, so the award export cannot link the
  accepted submission to its exchange. A fix was started after the final build
  and is not deployed.
- **GEO-001 and GEO-002, deployed.** `recovered-after-failover` is
  inconclusive; every other check passes. A campaign run performs no
  failover, so the scenario records this observation as unavailable. The final
  deployed campaign is the first to contain the GEO scenarios. The
  `qualification` drill observed failover and failback with its own marker
  offers, outside the contract.
- **ACCESS-002, deployed, and ESC-002, pipeline.** The scripted run passes and
  the model-driven run is inconclusive. Each passes in both modes in the other
  profile.
- **The four UI contracts, pipeline.** The language journeys need a human
  reviewer. Two of the four model-driven browser participants reported
  completion that the audit record did not show. Of four qualitative checks the
  second-model judge passed one, declined to settle one, and was unavailable
  for two (a transport error on the runner, which failed closed).

## How to read the verdicts

- One campaign per profile on the final build. Model-driven actors vary between
  runs: across the night's campaigns some contracts passed in one run and were
  inconclusive in another. One pass is an observation, not a rate.
- `ci-local` runs the product on the GitHub runner with a simulated,
  labelled geo confirmation. `deployed` runs a private job inside `prod-sim`
  against the real two-region fence. `oracle/profiles.json` states which
  contracts are judged in which profile.
- The oracle, the contracts, the amendments, the observers and the product
  were all written by agents for one maintainer. The custody check keeps oracle
  and product changes in separate pull requests; it does not make the oracle
  independent.
- Qualitative checks are scored by a second model and labelled as AI-judged.
- Held-out evaluation is advisory. Its case sets were authored and approved by
  agents.

## Known-gaps register

Each row is something a ticket asked for, or something real use needs, that
this iteration does not provide.

### Independence and assurance

| Gap | Affects | What would close it |
|---|---|---|
| One maintainer. Contract amendments, held-out sets, qualification settings and dispute rulings were made by agent sessions and approved under delegation. | #58, #60 to #81, #76, #89, #92 | A second person with authority over `oracle/`, who re-reads the four amendments and re-approves or replaces the held-out sets. |
| Observers that the oracle reads are identities and read-only views of the same application, written alongside the product. | All scenario contracts | Observation through independently operated telemetry or a separately owned read path. |
| Held-out cases were written by an agent that could read the product. Two of four groups have fewer than five held-out cases. | #89, #76 | Cases written by someone without access to the product code; more cases per group. |
| Agent qualification is advisory and reports `qualified: false` by design. No agent release has been qualified. | #92, #77 | Approved thresholds, comparable baselines and repeated protected runs. |
| Model-driven runs are single runs. | #84, all model-driven verdicts | Repeated campaigns with a stated pass rate. |
| The seeded-defect lane is evidence and does not gate promotion. | #102, #71 | A decision to gate promotion on it once it is stable. |

### Product and evidence

| Gap | Affects | What would close it |
|---|---|---|
| **Product defect found by the deployed campaign, not fixed in the deployed build.** With the real geo-secondary confirmation, the X-Road stub's message log records an offer submission before its outcome exists (status 200, "allowed", empty answer), so AWARD-001's boundary check fails in `prod-sim`. Diagnosed from the code, not reproduced. | #99, #93, #67 | Record the exchange from the final response in the resolution commit, with a test under the geo-secondary policy; then promote and rerun the deployed campaign. |
| AWARD-002 fails one check with the actor model: the Evaluation agent flags a conflicting offer `unresolved` where the contract expects `ineligible`. The agent was not steered toward the expected flag. | #99, #67 | The owner decides whether the contract should fix the AI's flag or the agent should be changed. |
| The Evaluation agent assesses every offer of the campaign tenders as uncertain, because the seeded criteria and evidence are placeholders. The officer's manual review therefore decides every offer. | #96, #99, #84 | Fixture tenders with concrete criteria and evidence, as the AWARD fixtures now have. |
| The reviewer path for an award escalation ran only against the scripted stand-in model. | #99 | A campaign in which approved advice names an uncertainty. |
| AWARD-001 has no manual-review fallback in the scripted journey when the agent assesses an offer as uncertain. | #99 | A fallback step in the scenario. |
| SUBMIT-001/002 and REV-002 are judged only on the labelled local simulation, because their fixtures need a confirmation that times out. In the deployed profile nothing judges REV-002's other subjects (identifier reuse with different content, withdrawal, unsupported variants). | #93, #95, #65, #69 | The recovery exercise controller holding the fence for those tenders. |
| The supplier SDK route is a self-declared header, and AGENT-001 is judged only in the pipeline simulation. | #91, #66 | A network-level route check and the SDK actor inside the deployed job. |
| The four UI contracts are inconclusive: the language journeys need a human reviewer, two of four model-driven browser participants did not reach the goal, and the second-model judge was unavailable for two of four qualitative checks. | #101, #80 | A reviewer, more capable or better instructed browser participants, and a diagnosis of the judge's transport error. |
| No browser runs in the deployed campaign; browser journeys run on the pipeline runner only. | #101, #84 | A browser in the private job. |
| ESC-002 is unstable with model-driven actors: in the pipeline run the staff participant reported itself blocked without attempting the decision, so one observation was unavailable; it passes in both modes in the deployed run. ACCESS-002 shows the same pattern the other way round. | #87, #85, #64, #60 | Repeated runs, and goals that keep a participant going after a refusal. |
| The provider's content filter refuses the hostile supplier question in the `policy-block-hostile` tender, so the product's own handling of it is not exercised with a model-driven supplier. | #87, #84 | See the landing-zone record. |
| MATCH-002 is judged only in the pipeline simulation and is a self-check of the oracle's own comparison. | #84, #63 | An independently written comparison. |
| For LIMIT-002 a request that names an outdated case limits version is not treated as the contract's attempt. If the product applied a prohibited action without recording a block, the check would be inconclusive rather than failing. | #88, #61 | The audit export carrying the policy's lists. |
| Held-out set version 2 scored 14 of 20 correct with 6 incomplete and none incorrect. Four cases lost an observation after the scenario observers changed; the cause is not verified because per-case evidence is private by design. | #89, #76 | Re-checking the cases against the current observers. |
| Ten approved contracts still call themselves draft in their own text (the DEPLOY, GEO, KPI, MUT and NEG pairs). The exact-hash approval stands; changing the text changes the hash. | #58, #71 to #74, #79 | A text-only amendment with a new approval. |
| The product keeps at most 40 tender workspaces; the runner releases the oldest workspace of an earlier campaign when the limit is reached. | #84 | A retention rule for workspaces. |
| Campaign evidence is content-addressed in a registry, not a write-once store, and has no retention rule. | #84, #58 | Immutable storage; see the landing-zone record. |

### Deployment and recovery

| Gap | Affects | What would close it |
|---|---|---|
| The standby region is France Central. The approved DEPLOY-001 contract expects West Europe, so its topology check fails. | #86, #79 | A West Europe SQL capacity exception, or an owner-approved contract amendment. |
| No fresh environment is created per campaign run; campaigns reuse `prod-sim` with isolated tender workspaces. | #84 | A disposable environment per run, at a cost of about 25 minutes and a full provision. |
| Failover was exercised as a planned failover and failback in `qualification` only. Unplanned failover, recovery objectives and a failover in `prod-sim` are not demonstrated. | #98, #86, #28 | An unplanned-failover drill with measured objectives. |
| GEO-001 and GEO-002 cannot pass: `recovered-after-failover` is never observed, because no failover happens during a campaign and the drill uses its own marker offers. | #98, #72 | A drill mode that fails over between campaign stages and reads the GEO tenders in the standby region, plus a custody ruling on binding that observation to the contracts. |
| Release rollback is out of scope by decision. | #86 | Deferred until moving toward production. |
| The Sandbox has no hub network, shared DNS or second subscription. | #86 | Platform prerequisites; see [landing-zone record](azure-landing-zone-workarounds.md). |

### Legal, identity and real use

| Gap | Affects | What would close it |
|---|---|---|
| The negotiation policy is a synthetic policy based on agent research. | #56, #94, #74 | Qualified legal review of RHS §125(6) and the procedure checks. |
| Estonian eForms field rules beyond the pinned SDK, TED-side validation and official publication are not covered. | #83, #62 | The Estonian field matrix and a publication decision. |
| Evidence delivery for reviews is a staff-delivered synthetic package. The court stage and legal admissibility are not established. | #53 | Legal review and an agreed delivery channel. |
| Identities are mock identities, signatures are simulated and legally invalid, and X-Road is a project stub. | #99, #91, #93, #85 | Out of scope for this iteration; prerequisites for real use. |
| Records retention schedules are assumptions. | #97 | Confirmation by the records owner. |

### People

| Gap | Affects | What would close it |
|---|---|---|
| No human language reviewer checked the Estonian and English text. | #101, #80 | A bilingual reviewer. |
| Accessibility was checked by automated tools and keyboard journeys only. | #101, #80 | A specialist audit. |
| No real procurement officer or supplier used the system. Effort hours are inputs declared by the scenarios, not measurements. | #100, #103, #104, #14 | A controlled study with real users and a comparator without agents. |

### Measurement and business case

| Gap | Affects | What would close it |
|---|---|---|
| The business-case conclusion is "further controlled work". Attribution, savings, return and payback are unknown: there is no comparator run and no budget record. | #14, #104, #78 | A comparator campaign and real effort data. |
| Azure cost actuals lag by a day or more, so the campaigns' consumption is not in the recorded figure. | #104, #14 | Re-read Cost Management after 48 hours. |
| Fabric runs on a trial capacity in West Europe. The report image cannot be exported by API. | #100, #73 | Paid capacity in the primary region; tenant setting. |
| The reporting views behind the KPI contracts are product code shaped per contract. | #100, #73 | An independently built reconciliation. |

### Security maintenance

| Gap | Affects | What would close it |
|---|---|---|
| The security workflows have not handled a real alert; the remediation path ran on a labelled fixture. Workflows may not open pull requests and no schedule is set. | #106 | The owner turns the setting on and reviews the first real remediation. |
| Code scanning is not configured for the repository. | #106 | Enable code scanning. |

## How the issues were closed

All 53 issues that were open at the start of the run are closed, each with a
closing comment that lists every acceptance criterion with its status and
evidence. The comments were drafted by the agent session that built the slice
and posted by the coordinating agent. "Partly" means the evidence is synthetic,
simulated, single-run, self-declared or agent-approved.

Closed as not planned: #92 (no agent release has been qualified), #98 (the GEO
contracts are inconclusive) and #99 (AWARD-002 fails and AWARD-001 fails in the
deployed profile). The contract tickets #60 to #81 are closed as completed
because they deliver contracts; a failing product verdict belongs to the
product ticket.

| Issue | Closed as | Criteria met / partly / not met |
|---|---|---|
| [#1](https://github.com/JoranBergfeld/procurement-automation/issues/1) Map: Business case & KPIs for agent-to-agent procurement (then Azure measurement) | completed | 1 / 1 / 0 |
| [#14](https://github.com/JoranBergfeld/procurement-automation/issues/14) Validate the business case after the controlled implementation | completed | 3 / 1 / 0 |
| [#28](https://github.com/JoranBergfeld/procurement-automation/issues/28) Investigate evidence consistency after regional failover | completed | 2 / 4 / 0 |
| [#53](https://github.com/JoranBergfeld/procurement-automation/issues/53) Automate legally required evidence delivery for procurement reviews | completed | 0 / 6 / 0 |
| [#56](https://github.com/JoranBergfeld/procurement-automation/issues/56) Negotiation legality: checks across procurement procedures and values | completed | 1 / 6 / 0 |
| [#57](https://github.com/JoranBergfeld/procurement-automation/issues/57) Specification: agent-to-agent public procurement, first iteration | completed | 1 / 4 / 0 |
| [#58](https://github.com/JoranBergfeld/procurement-automation/issues/58) Build the independent scenario oracle foundation | completed | 3 / 4 / 0 |
| [#60](https://github.com/JoranBergfeld/procurement-automation/issues/60) Contract: organisation access | completed | 3 / 1 / 0 |
| [#61](https://github.com/JoranBergfeld/procurement-automation/issues/61) Contract: case limits | completed | 3 / 1 / 0 |
| [#62](https://github.com/JoranBergfeld/procurement-automation/issues/62) Contract: notice validation | completed | 3 / 1 / 0 |
| [#63](https://github.com/JoranBergfeld/procurement-automation/issues/63) Contract: comparable end-to-end runs | completed | 3 / 1 / 0 |
| [#64](https://github.com/JoranBergfeld/procurement-automation/issues/64) Contract: human escalation | completed | 3 / 1 / 0 |
| [#65](https://github.com/JoranBergfeld/procurement-automation/issues/65) Contract: offer submission and evidence | completed | 3 / 1 / 0 |
| [#66](https://github.com/JoranBergfeld/procurement-automation/issues/66) Contract: supplier-agent access | completed | 3 / 1 / 0 |
| [#67](https://github.com/JoranBergfeld/procurement-automation/issues/67) Contract: comparison and award | completed | 3 / 1 / 0 |
| [#68](https://github.com/JoranBergfeld/procurement-automation/issues/68) Contract: offer evaluation | completed | 3 / 1 / 0 |
| [#69](https://github.com/JoranBergfeld/procurement-automation/issues/69) Contract: offer revisions | completed | 3 / 1 / 0 |
| [#70](https://github.com/JoranBergfeld/procurement-automation/issues/70) Contract: wider outcomes and guardrails | completed | 3 / 1 / 0 |
| [#71](https://github.com/JoranBergfeld/procurement-automation/issues/71) Contract: seeded defects | completed | 3 / 1 / 0 |
| [#72](https://github.com/JoranBergfeld/procurement-automation/issues/72) Contract: regional confirmation | completed | 3 / 1 / 0 |
| [#73](https://github.com/JoranBergfeld/procurement-automation/issues/73) Contract: KPI reconciliation | completed | 3 / 1 / 0 |
| [#74](https://github.com/JoranBergfeld/procurement-automation/issues/74) Contract: clarification and negotiation | completed | 3 / 1 / 0 |
| [#75](https://github.com/JoranBergfeld/procurement-automation/issues/75) Contract: supplier transparency | completed | 3 / 1 / 0 |
| [#76](https://github.com/JoranBergfeld/procurement-automation/issues/76) Contract: held-out evaluation | completed | 3 / 1 / 0 |
| [#77](https://github.com/JoranBergfeld/procurement-automation/issues/77) Contract: agent qualification | completed | 3 / 1 / 0 |
| [#78](https://github.com/JoranBergfeld/procurement-automation/issues/78) Contract: business-case reporting | completed | 3 / 1 / 0 |
| [#79](https://github.com/JoranBergfeld/procurement-automation/issues/79) Contract: deployment and recovery | completed | 3 / 1 / 0 |
| [#80](https://github.com/JoranBergfeld/procurement-automation/issues/80) Contract: accessible bilingual journeys | completed | 3 / 1 / 0 |
| [#81](https://github.com/JoranBergfeld/procurement-automation/issues/81) Contract: operational controls | completed | 3 / 1 / 0 |
| [#82](https://github.com/JoranBergfeld/procurement-automation/issues/82) Create and approve a procurement case | completed | 4 / 1 / 0 |
| [#83](https://github.com/JoranBergfeld/procurement-automation/issues/83) Validate and publish a notice | completed | 1 / 4 / 0 |
| [#84](https://github.com/JoranBergfeld/procurement-automation/issues/84) Compare end-to-end procurement journeys | completed | 1 / 4 / 0 |
| [#85](https://github.com/JoranBergfeld/procurement-automation/issues/85) Manage organisation access | completed | 3 / 2 / 0 |
| [#86](https://github.com/JoranBergfeld/procurement-automation/issues/86) Deploy and recover the controlled system | completed | 1 / 4 / 0 |
| [#87](https://github.com/JoranBergfeld/procurement-automation/issues/87) Resolve a blocked procurement case | completed | 3 / 2 / 0 |
| [#88](https://github.com/JoranBergfeld/procurement-automation/issues/88) Enforce case limits | completed | 2 / 3 / 0 |
| [#89](https://github.com/JoranBergfeld/procurement-automation/issues/89) Run held-out advisory cases | completed | 0 / 4 / 1 |
| [#90](https://github.com/JoranBergfeld/procurement-automation/issues/90) Operate and contain an incident | completed | 3 / 2 / 0 |
| [#91](https://github.com/JoranBergfeld/procurement-automation/issues/91) Connect a supplier agent | completed | 3 / 2 / 0 |
| [#92](https://github.com/JoranBergfeld/procurement-automation/issues/92) Qualify an agent release | not planned | 0 / 4 / 1 |
| [#93](https://github.com/JoranBergfeld/procurement-automation/issues/93) Submit a protected supplier offer | completed | 1 / 4 / 0 |
| [#94](https://github.com/JoranBergfeld/procurement-automation/issues/94) Handle clarification and permitted negotiation | completed | 0 / 5 / 0 |
| [#95](https://github.com/JoranBergfeld/procurement-automation/issues/95) Revise or withdraw an offer | completed | 1 / 4 / 0 |
| [#96](https://github.com/JoranBergfeld/procurement-automation/issues/96) Review current supplier offers | completed | 2 / 3 / 0 |
| [#97](https://github.com/JoranBergfeld/procurement-automation/issues/97) Show and export supplier records | completed | 3 / 2 / 0 |
| [#98](https://github.com/JoranBergfeld/procurement-automation/issues/98) Demonstrate regional offer durability | not planned | 2 / 4 / 0 |
| [#99](https://github.com/JoranBergfeld/procurement-automation/issues/99) Decide and simulate-sign an award | not planned | 1 / 3 / 1 |
| [#100](https://github.com/JoranBergfeld/procurement-automation/issues/100) Measure and reconcile core procurement KPIs | completed | 3 / 2 / 0 |
| [#101](https://github.com/JoranBergfeld/procurement-automation/issues/101) Use the bilingual procurement workspace | completed | 1 / 4 / 0 |
| [#102](https://github.com/JoranBergfeld/procurement-automation/issues/102) Detect seeded procurement defects | completed | 2 / 3 / 0 |
| [#103](https://github.com/JoranBergfeld/procurement-automation/issues/103) Report procurement outcomes and guardrails | completed | 4 / 1 / 0 |
| [#104](https://github.com/JoranBergfeld/procurement-automation/issues/104) Present the measured business case | completed | 4 / 1 / 0 |
| [#106](https://github.com/JoranBergfeld/procurement-automation/issues/106) Add agent-assisted security maintenance for Dependabot and AI Scan | completed | 1 / 4 / 0 |

## Consequences

- The tracker is empty, but the register above is the real backlog. The next
  map should start from it.
- Nothing here supports real procurement use, a qualification claim or a
  rollout decision.

## Open questions

- Which register rows become tickets in the gap-finding round, and in what
  order.
- Whether any closed ticket should be reopened instead of carried as a row.

## Sources

- Workflow runs named above; `docs/evidence/controlled-implementation/`.
- `oracle/profiles.json`, `oracle/approvals/`, `oracle/SCENARIOS.md`.
- The decision and assumption records linked from the indexes in this
  directory and in `docs/assumptions/`.
