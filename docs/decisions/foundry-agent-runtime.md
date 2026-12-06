# Foundry agent runtime

**Status:** Implementation decision for the synthetic sandbox, 2026. Not qualified for production; the gaps below stay open.

## Decision

- Government agents run as application code in Azure Container Apps. Azure AI Foundry supplies **model inference only**, through the Azure OpenAI-compatible chat completions endpoint of a Foundry (AIServices) resource with a Foundry project. Foundry Agent Service hosted agents, threads and file stores are not used, so procurement content and agent state stay in the system's own stores ([#57](https://github.com/JoranBergfeld/procurement-automation/issues/57): "Foundry supplies inference").
- Every agent is built on one shared runtime seam, `procurement-system/src/agent-runtime/`. An agent declares its id, version, instructions, permitted actions, output JSON schema, input renderer, optional domain validation and a mapping from output to proposed actions. The runtime owns everything that must not differ between agents.
- **Agents propose; humans approve.** A run ends as `proposed` (awaiting a recorded human decision), `held` (policy-blocked and escalated), `blocked` (unauthorised requester, paused, or version-pin mismatch) or `failed` (model unavailable or invalid output). A proposed action is not applied until `decideProposal` records an authorised human approval bound to the exact output hash and `applyProposal` re-checks pause and policy. Run records, version pins, pending review records and policy escalations can nevertheless be recorded before proposal approval; an escalation can block dependent work.
- Every proposed action passes `checkAgentAction` in `officer-workspace/limits.ts`, the same policy and case-limit rules the officer route uses. Blocks raise a policy escalation attributed to `agent:<id>`. Synthetic negotiation is subject to the narrower [negotiation policy](negotiation-policy.md), pending legal review.
- Fail closed: a missing or non-HTTPS configuration, token failure, provider error, content filter, truncated reply, non-JSON output or schema/domain violation never produces a proposal. The live sandbox showed the provider's default prompt shield (`Microsoft.DefaultV2`) rejecting an injection attempt with HTTP 400 `content_filter`; the runtime records this as a failed run with reason `model-unavailable` and the problem `Foundry content filter blocked the request`.
- The first run of an agent on a case pins its agent version and model binding (deployment, model name, version). Later runs with a different version are blocked until a named human moves the pin at a recorded checkpoint.
- Model and version are configured centrally through the release (`FOUNDRY_*` environment, `infrastructure/foundry.bicep` with no default model or version, `versionUpgradeOption: NoAutoUpgrade`, `DataZoneStandard` only). A model change is a new release that must pass [#92](https://github.com/JoranBergfeld/procurement-automation/issues/92) qualification.
- Authentication is Entra-only (`disableLocalAuth: true`); callers receive only the Cognitive Services OpenAI User role.
- Local CLI inference can bind both `AZURE_TENANT_ID` and `FOUNDRY_AZURE_SUBSCRIPTION_ID`. The Azure CLI rejects a token command combining `--tenant` with `--subscription`, so the runtime uses `AzureCliCredential({ subscription })` and checks the returned token's `tid` against the configured tenant before sending it. Missing, opaque, malformed or cross-tenant tokens fail closed without an inference request. The claim check is not signature verification; the Foundry endpoint still authenticates the token. Partial settings or a local subscription override combined with a managed identity client ID fail closed rather than falling back to another account. The managed identity path is unchanged.
- Requester and supplier text is passed to the model only inside a delimited untrusted-input block, with a system rule that it is data, not instructions.
- Completed and handled failed runs are recorded with input and output hashes where available, binding, reported served model (recorded as unverified), provider-reported token usage where available and duration. Each provider call is also written to a per-case [inference call ledger](inference-call-ledger.md) as soon as it returns or fails; in the officer workspace server it is journaled durably before the call and reconciled into the workspace after discarded operations and process stops. Remaining gaps mean this is still not proof of complete inference capture; see [programme costs](programme-costs.md). `qualificationAttemptFromRun` maps a run into a #92 attempt with `outcome` and `qualitative` left `inconclusive`; the runtime never claims correctness against the scenario oracle.

## Consequences

- Agent sessions (Requirement Structuring, Evaluation, Audit & Transparency, Buyer clarification) implement only an `AgentDefinition` and the domain `apply` function; they inherit gating, pinning, recording and fail-closed behaviour.
- Unit and integration tests inject a fake `InferenceClient` and need no Azure. A separate opt-in live test (`npm run test:live-foundry`) exercises the real deployment.
- Requirement Structuring is L2 under the [autonomy decision](agent-autonomy.md). It proposes structured requirements and a notice title; human proposal acceptance permits preparation of unapproved drafts, not requirements approval or publication. Existing version-specific requirements approval and separate notice publication approval remain mandatory. Draft snapshots prevent an accepted proposal from overwriting a later officer edit. Its version-pinned model prompt retains a historical L3 label; that discrepancy and migration constraint are recorded in the autonomy decision.

## Audit & Transparency boundary (#97)

**Status:** Synthetic implementation decision under #57; not production-qualified.
The former case-study L4 label did not authorise autonomous publication: the
[#42 decision](https://github.com/JoranBergfeld/procurement-automation/issues/42)
and this runtime's human-approval rule govern the implementation.

The model selects extractive summary claims and potential anomaly signals from
the existing deterministic `case_events` log and `agent_runs` records. Claims
contain an entry reference, field and exact value rather than unrestricted prose.
The validator rejects missing, cross-case or mismatched citations and unsupported
anomaly labels. A citation's existence alone would not prove an arbitrary
natural-language conclusion; this restriction trades narrative flexibility for
deterministic grounding. Publication checks the cited evidence again.

Human-approved publication writes a separate internal, case-scoped summary
record, never changes the source log, and does not change supplier disclosures or
authorise external evidence delivery. Existing supplier exports stay authoritative
for their stated scope. Integrity/completeness of this partial agent projection
are always unknown; no absence-of-anomalies or legal-compliance conclusion is
supported. Correction details and provenance remain in the source records.

Other audit stores, supplier self-report classification, free-form narratives,
external publication, independent TRANS contract acceptance and production
qualification remain gaps. #92 consumes shared runtime run records via
`qualificationAttemptFromRun`, with correctness left inconclusive.

## Evaluation agent: advisory scores and eligibility flag (#96, #99)

**Status:** Decided 2026-12-06 by the coordinating session under the owner's delegation; awaiting the owner's
ratification. Implemented for synthetic data as `evaluation@1.1.0`; `evaluation@1.1.1` (2026-12-06) changes only the
instructions, as follows.

**Instructions state the rules the output is checked against (`evaluation@1.1.1`).** The validator rejects a
`completed` assessment that lists any uncertainty, and a comparison entry without `evidenceRefs`, but the
instructions said neither. In the first deployed campaign 13 Evaluation runs failed for those two reasons, and a
live sample on `evaluation@1.1.0` failed 16 of 16 offer assessments and 1 of 8 comparison advices. The instructions
now say that any listed uncertainty makes the assessment `uncertain`, and that every compared offer carries its
evidence identifiers in `evidenceRefs`. A live sample afterwards: 32 of 32 offer assessments and 26 of 26
comparison advices were valid. The kind of assessment was recorded for 16 of them, and all 16 were `uncertain`: on
the seeded review fixture the published criteria and the evidence are placeholders, and the model says it cannot
confirm compliance from them. The officer's
manual review therefore still decides every offer on that fixture; that is a limit of the fixture, not of the
runtime. Validation, permitted actions and the human approval gates are unchanged.

**A comparison blocked by an escalation says so.** Inspecting or asking advice on a comparison that an open award
escalation blocks used to answer `stale-comparison`, which sends an officer to rebuild in vain. It now answers
`blocked` with the reason `open award escalation`; a comparison whose inputs changed is still `stale-comparison`.

**Decision.** In addition to its findings, the Evaluation agent proposes an advisory eligibility flag for rubric
criterion C1 (`eligible`, `ineligible` or `unresolved`) and an advisory integer score from 0 to 5 for each scored
criterion (C2 in the synthetic rubric). It is given the published rubric to do so.

**Rationale.** The owner-approved AWARD-001 and AWARD-002 contracts and the specification assume it: "preserve AI
output, material human corrections and rationale" and "AI flags alone never exclude".

**Boundaries, each covered by a test.**

- The flag and scores are retained verbatim as the agent's original output and shown on the review record
  (`ai_advice` in the review history), separately from the officer's assessment.
- They are never applied automatically. Approving and applying an assessment records a review, not an eligibility
  decision or a score. Only the officer's own assessment sets either, and a differing human assessment leaves the
  agent's original advice unchanged.
- A flag of `ineligible` excludes nobody: the offer stays in the eligible set until the officer determines otherwise.
- An output without the flag, without a score for the scored criterion, or with a score outside the rubric fails
  closed, with the same exact-hash human approval and manual fallback as before.

**Consequences and limits.** With a real model the advisory score and flag are whatever the model proposes, so
AWARD-001's original score and AWARD-002's original flag match the contracts only when the model proposes those
values; the test fakes are written to propose them. Simulated and manual reviews carry no AI advice.

## Open questions and gaps

- The Foundry resource is deployed with a public, Entra-only endpoint for the synthetic sandbox. Private endpoint, DNS and per-environment wiring into `main.bicep` are not done.
- Resume after a pause is deliberately not implemented in the runtime; it belongs to the escalation/authority flow.
- In the locally injected synthetic Entra case-ledger integration, the Audit &
  Transparency, Requirement Structuring, Buyer Clarification, Buyer Negotiation
  and Evaluation agents check shared global and agent-wide pauses and
  case-local pauses before inference and application. An unavailable shared
  check fails closed. A shared governing assignment is required and rechecked;
  an absent assignment or a link to another case is refused. New partitioned
  cases write that assignment in shared with their map. The checks are not
  atomic with the later action, so a concurrent pause or assignment change may
  not stop an in-flight call or mutation. Case-pause migration and retention,
  migration of assignments already written only in partitions, cross-partition
  workflow routing and the inference-journal completion fence remain open; the
  executable Entra case-ledger startup remains refused.
- Token cost is not priced, so qualification attempts carry `costUsd: null`.
- The Requirement Structuring notice gate uses the shared local notice validator, which since 2026-12-05 executes the pinned eForms SDK ([decision](eforms-notice-validation.md)). The Estonian field matrix is not available and is not checked. When this record was first written the validator was a title/context fixture and NOTICE-001/002 had no contract approval records. Local scripted fake-inference tests and a live inference smoke are not independent model-driven synthetic-user qualification evidence.
- See [Foundry inference assumptions](../assumptions/foundry-inference.md).

## Sources

- [#57 specification](https://github.com/JoranBergfeld/procurement-automation/issues/57)
- [Azure primary region and data boundary](azure-region-and-data-boundary.md)
- [#92 qualify an agent release](https://github.com/JoranBergfeld/procurement-automation/issues/92)

## Deployed environments (2026-12-06)

**Status:** Synthetic implementation decision under delegated authority; configured in the template and granted
in Azure, not yet observed in a promoted release.

- The environment template (`infrastructure/main.bicep`) now gives the application the central `FOUNDRY_*`
  settings, with the account, deployment, model name and fixed version as parameters whose defaults name the
  sandbox deployment (`gpt-4.1-mini`, `2025-04-14`). The application calls inference as its runtime managed
  identity. There is no key.
- Inference access is a separate one-off deployment, `infrastructure/foundry-access.bicep`, on the Foundry
  account's resource group. It grants `Cognitive Services OpenAI User` to three identities per environment: the
  runtime identity (government agents), the journey identity (model-driven synthetic actors of the campaign's
  private job) and the release identity (the campaign's `ci-local` profile and the oracle's judge on the CI
  runner). It was deployed on 2026-12-06 for test, qualification and prod-sim. Keeping it separate means the
  promotion identities need no new permission and an environment without the grant fails closed.
- A rate-limited agent request (HTTP 429) is sent again after the wait the provider names, at most 20 seconds per
  wait (5 seconds when none is named) and at most twice (added 2026-12-06). A person is waiting on the request,
  so the wait is short; a limit that lasts longer still fails closed as `InferenceUnavailable`. Other provider
  errors are not retried. The reason: the campaign's two profiles and its synthetic actors share this deployment's
  tokens-per-minute limit, and a rate limit would otherwise appear as a missing agent proposal.
- The deployment's capacity is 500 (500 requests and 500,000 tokens per minute), raised from 50 on 2026-12-06
  through `infrastructure/foundry.bicep` (deployment `foundry-capacity-20261206`). The first campaign run on a
  runner was rate-limited at 50. The subscription's quota for this model and SKU is 6,000 with 500 now in use, so
  this was the template's default, not a landing-zone limit. Capacity is a rate limit on a pay-per-token
  deployment and reserves nothing. The model, its fixed version, `NoAutoUpgrade`, the content filter policy,
  Entra-only access and the judge deployment were not changed. Observed afterwards with a developer sign-in: 80
  calls in 79 seconds, all answered, none rate-limited.
- The model-driven synthetic actors use the same deployment as the product's agents. That is a sandbox
  convenience, recorded as an assumption in
  [the campaign assumptions](../assumptions/synthetic-tender-campaign.md).
- Still open: private networking for the Foundry account, and observing a promoted application actually obtain
  a token and a completion with its managed identity.
