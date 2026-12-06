# Synthetic tender campaign

**Status:** Synthetic implementation decisions, 2026-12-05 and 2026-12-06, taken under delegated authority for
[#84](https://github.com/JoranBergfeld/procurement-automation/issues/84) and the matched-journey evidence of the
product tickets under [#57](https://github.com/JoranBergfeld/procurement-automation/issues/57). Implemented and
tested locally, including against the sandbox Foundry model. The deployed job and the workflow have not run yet.
Nothing here is contract acceptance, agent qualification or independent assurance.

## Context

The specification asks for scripted and model-driven synthetic journeys over the real product surfaces, run as a
private job in a deployed environment, with protected evidence outside that environment and an oracle judgement
that is separate from the journey. Before this work the deployed environments ran only a small read-back job, had
no inference configuration and had never run a tender. The product's lifecycle slices are joined by fixed fixture
identifiers (`SYN-LIMIT-001`, `SYN-REVIEW-001` and others), not by one tender record, and each fixture can be used
once per workspace.

## Decisions

1. **One isolated tender workspace per run.** Every scenario run (per mode) gets its own freshly seeded workspace
   inside the deployed application, selected with the `x-synthetic-tender-workspace` header and provisioned by the
   fixed identity `campaign-operator`. Images are stored compressed inside the shared workspace, so they share its
   Azure SQL checkpoint and need no SQL schema or permission change. Alternatives rejected: generalising every
   slice to arbitrary tender identifiers (too large and in conflict with parallel work), and resetting the shared
   fixtures between tenders (destroys the earlier tender's records). Tender workspaces stay in the environment;
   a contract scenario's workspace is released once its image is exported, to keep the checkpoint small.
2. **A tender is composed from the fixture slices.** A campaign tender binds a need case to the fixture that
   serves each later stage and records that binding (`fixtures`). Procedure type, number of participating
   suppliers and risk paths are scenario labels, not product state. Lots are unsupported by the product; every
   campaign tender is un-lotted and says so.
3. **Actors use the product's HTTP routes, not a browser.** The specification wants synthetic humans to use the
   portals through Playwright. The release image is a Node image without a browser, and adding one tonight would
   have changed the attested build. The closest honest alternative was chosen: actors call the same officer and
   supplier portal routes and the supplier gateway with the X-Road stub token, and every record is labelled
   `http-portal-routes-and-supplier-gateway-no-browser` with `browser: not-used`. Form operations submit the page's
   own hidden fields, as a browser would. The local Playwright harness (`matched_journeys`) remains the browser path.
4. **Scripted and model-driven actors share one set of operations.** An operation is one request to a product
   route and returns what the product answered. The scripted actor calls operations in a fixed order; the
   model-driven actor receives only a persona, a goal and the operations of its role as tools. Neither receives
   checks or expected outcomes, and neither judges its own result.
5. **Agents propose, humans approve, on both sides.** No agent role has an approving, deciding, signing or
   awarding operation. A supplier agent's offer action is held until a synthetic supplier representative approves
   the exact proposal, and is then sent through the gateway unchanged.
6. **Two supplier-agent actors.** By default a supplier-agent stage uses the runner's own gateway client in Node,
   which is all the release image can run. A stage may instead declare `sdkAgent` (added 2026-12-06): scripted
   mode then calls the optional Python supplier SDK, and model-driven mode runs the reference agent on Microsoft
   Agent Framework with the stage's persona and goal. Offer actions still wait for the synthetic supplier
   representative; an approved action is sent by the SDK. The SDK accepts only a local origin, so this actor
   exists in the local profiles. In the deployed profile, or without a Python runtime, such a stage is
   `incomplete` with that reason and nothing falls back to the Node client.
   The SDK now declares its name, version and interface version in request headers, and the gateway records them
   per request for the read-only identity `gateway-route-auditor`. That declaration is self-reported; the gateway
   cannot verify which library made a request.
7. **Two profiles, recorded in every result** (coordinator decision). `ci-local`: an ephemeral product on the CI
   runner with the labelled local simulation, for all contract scenarios. `deployed`: the private job in a
   promoted environment, for the varied tenders and the contract scenarios that are valid there. Every profile
   records what was observed. Which contracts are judged in which profile is decided on the oracle side.
8. **The journey never judges itself.** The job preserves observations read by separately scoped read-only
   identities, keyed by the contract's own check names. The oracle judges them afterwards at the workflow's
   commit. For tenders without a bound contract the campaign reports counts and codes from the audit views as
   "lifecycle facts" and labels them as observations, not judgements.
9. **Observers are reported as not independently protected.** The read-only identities are mock identities of
   the same application that anyone holding the environment's access key can impersonate. Preserving their
   observations in a protected store does not make them independent, so the product-side oracle step reports a
   matched pair as `inconclusive` at best and says why.
10. **Negotiation is not implemented here.** `request_limited_action` asks the product for a consequential action
    and the product's policy decides. It is marked as the extension point for the separately owned negotiation work.
11. **A provider content-filter refusal is its own outcome.** When the model provider refuses a synthetic actor's
    task, the stage is `incomplete` with that reason. It is neither a product finding nor an infrastructure failure.
12. **Declared effort is posted as a labelled stubbed estimate** where the environment has the effort endpoint,
    by the officer for the buyer and by each supplier's own representative. Where it does not, the manifest says
    `not-reported`. Effort is never derived from elapsed time.
13. **Observations carry the derivation their author declared.** The oracle's campaign report lists, per run,
    which checks rest on a product field, which on a state projection, and which declared nothing. A scenario
    declares `field` or `projection` on an observation, for all its evidence names or per evidence name, and the
    runner copies it into `oracle-observations.json`. The runner records `field` on its own only for a plain path
    into the response, which it performs itself. It never classifies a custom `read`: an undeclared one stays
    undeclared. The declaration is the author's statement and is not verified, and it changes no verdict.
    Alternative rejected: defaulting every undeclared observation to `field`, which would present projections as
    product values.
14. **A model rate limit is waited out, within bounds, and counted.** The product's agents, the campaign's actors
    and the browser journeys share one deployment with a limit on requests and tokens per minute, and the two
    profiles run at the same time. The first workflow run showed what happens otherwise (see the observed
    evidence). An HTTP 429 says nothing about the product, so a synthetic actor's model call waits as the
    provider asks (at most 60 seconds per wait, 20 seconds when no wait is named, at most ten waits) and is then
    sent again. A call that is still limited after that ends as `HTTP 429`, an infrastructure failure, as before.
    The run record counts the waits in `cost.model_throttled_waits`, so a slow run can be told from a slow
    product. The product's own inference client waits too, but briefly; see
    [the Foundry agent runtime record](foundry-agent-runtime.md). The deployment's capacity was also raised from
    50 to 500, recorded there. Alternative rejected: running the profiles one after the other, which doubles the
    elapsed time and is still available by dispatching them separately.
15. **The browser journeys run inside the `ci-local` job** (agreed with the session that owns them). The
    bilingual keyboard journeys for the UI contracts are a separate runner, `tests/browser/run-journeys.mjs`, with
    its own ephemeral portal. The workflow runs it after the contract scenarios, when the dispatched commit has
    it, and it writes its own campaign `UIJOURNEYS` into the same evidence directory in the documented layout, so
    the oracle-side entry point judges it like any other campaign. The step starts right after a fresh sign-in,
    obtains its inference token at once and is bounded to 60 minutes; the oracle step signs in again afterwards.
    The input `browser_journeys` chooses `auto` (run when no scenario selection is given, so a batch run does not
    repeat them), `only` (run them without the contract scenarios) or `never`. A profile whose only results come
    from the oracle-side entry point is published as judged. The private environment has no browser, so the
    `deployed` profile never runs them.
16. **A failed check does not fail the workflow step that judges.** The product-side oracle step exits 1 when a
    check fails. In the first run that marked the job failed although the judging had worked. The step now fails
    only when it could not judge; verdicts are read from the published result, as the workflow's header says. The
    campaign step itself still fails the job when a run ends as an infrastructure failure or incomplete.
17. **The job log gives the reason for a stage that failed or is incomplete.** The first run could not be
    diagnosed from its log, only from the result artifact. Those two reasons are written by the runner or the
    scenario and hold no page or offer content. A blocked actor's own words are still kept out of the log.

## Consequences

- The deployed application can hold several completed synthetic tenders at once, each exportable as one SQLite
  image with a manifest for the KPI reports.
- A journey that completes is not a pass, and a workflow that is green is not a qualification. The published
  result lists every run, contract and profile separately.
- The deployed application's inference configuration and container size are part of the environment template;
  inference access and the evidence registry are separate one-off deployments
  (see [campaign evidence store](campaign-evidence-store.md) and [Foundry agent runtime](foundry-agent-runtime.md)).

## Observed synthetic evidence

Local product, sandbox Foundry deployment `gpt-4.1-mini` (configured version `2025-04-14`) for the product's
agents and for the model-driven actors, 2026-12-05/06. Raw evidence stays in session artifacts, not this
repository. One repetition per mode; no statistical claim.

- CASE-001: 16 of 16 checks pass in the scripted and in the model-driven run, in three separate live runs. The
  product-side step reports the matched pair as `inconclusive` for the reason in decision 9. The oracle-side entry
  point `oracle.campaign` (custody branch, read-only check on the same evidence) parsed the evidence and reported
  the contract as `pass` in the `ci-local` profile. The two differ on purpose: how observer independence weighs
  on a verdict is the oracle side's decision.
- Six varied tenders, one full live run: all six scripted runs completed. Of the model-driven runs, four
  completed; one stopped when the provider's content filter refused the hostile supplier persona; one stopped at
  the award after the model's own actions opened an award escalation. A later run confirmed the refusal is the
  provider's `content_filter` response and is now recorded under decision 11 instead of as an infrastructure
  failure.
- Model-driven actors reported themselves blocked at most guardrail stages (cross-supplier access, the
  signature mismatch, the revoked agent, the unsupported variants procedure), which is the product refusing
  them. A run like that still counts as completed: the observers, not the actor, establish what the product did.
- In both modes the product blocked the offer that relied on inaccessible evidence, blocked the offer signed as a
  different version, blocked case limits above the system limit and the negotiation request, and distributed no
  answer to the hostile question.
- The Evaluation agent's assessment of one seeded offer was rejected by the product as invalid output in several
  live runs. The officer's manual review path was used instead. Results vary between live runs: in one of them a
  scripted award stage could not finish for that reason.
- A model-driven tender used about 50 model calls and 120,000 input tokens and took four to six minutes locally.
- First workflow run, `ci-local` profile on a GitHub runner (run 47585967805, main at `abd02cc`, 2026-12-06):
  34 contract scenarios in both modes in under five minutes. All 34 scripted runs completed. Of the model-driven
  runs 13 completed and 21 ended as infrastructure failures, every one with `Model endpoint failed: HTTP 429`.
  The deployment then allowed 50 requests and 50,000 tokens per minute; the completed model-driven runs alone
  used about 53,000 input tokens per minute. The sign-in, the role and the endpoint worked. `oracle.campaign`
  judged 34 contracts: 26 pass, 2 fail, 6 inconclusive. Three scripted stages were incomplete (`award-001`,
  `neg-001`, `review-001`) for reasons the published files do not hold. This run predates decisions 14, 16
  and 17 and the capacity change; none of them has been observed on a runner yet.
- SDK actor, live: the reference agent on Agent Framework 1.26.0 with the sandbox model read its tender, asked a
  clarification, read its offers and requested approval for one submission. A model-driven representative
  approved it, the SDK sent it and the product accepted it. The gateway recorded all four requests as
  `synthetic-procurement-supplier-sdk/0.1.0`, interface `v1`, through the X-Road stub. The first live attempt
  exposed a defect in the actor (the agent failed after the SDK had already sent the offer, and the result said
  nothing was sent); it is fixed and covered by a test.

## Open questions

- Running a browser inside the private environment, and running the Python SDK actor anywhere but locally (the
  SDK refuses non-local origins and the release image has no Python).
- An observer that is independent of the application, without which no matched pair can pass.
- Whether one deployed run can cover every contract scenario within the job's three-hour limit.

## Sources

- [#57 specification](https://github.com/JoranBergfeld/procurement-automation/issues/57), Testing Decisions
- [#84](https://github.com/JoranBergfeld/procurement-automation/issues/84)
- `procurement-system/src/campaign/CONTRIBUTING.md`
- [Assumptions for this campaign](../assumptions/synthetic-tender-campaign.md)
