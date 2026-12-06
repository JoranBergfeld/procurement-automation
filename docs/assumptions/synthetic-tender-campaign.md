# Synthetic tender campaign

**Status:** Assumptions for the synthetic campaign; unvalidated unless stated. Recorded 2026-12-06 with the
[campaign decision](../decisions/synthetic-tender-campaign.md) and the
[evidence store decision](../decisions/campaign-evidence-store.md).

## Assumptions

1. **A composed tender is a fair stand-in for a tender.** A campaign tender joins a need case, a case-limits
   fixture and the review fixture inside one workspace. The award therefore runs on the review fixture's seeded
   offers, not on the offers submitted earlier in the same tender. Evidence: the product code, which fixes these
   identifiers. Inference: that lifecycle-level observations from such a tender are meaningful for KPI reporting.
2. **Route-level actors behave like portal users.** Actors use the product's HTTP routes with the page's hidden
   form fields. This does not exercise rendering, keyboard use, layout or accessibility, and a browser could
   expose barriers these actors cannot see.
3. **The private job can reach the model and the evidence registry.** Validated for prod-sim on 2026-12-06: the
   job called the Foundry endpoint and pushed to the evidence registry from the private environment. Still
   assumed for test and qualification, which use the same template.
4. **A managed identity can use the registry's token exchange.** Validated for prod-sim on 2026-12-06: the
   journey managed identity pushed the evidence artifact.
5. **The CI sign-in can be refreshed during a long run.** GitHub's OIDC assertion is short-lived. The first
   deployed run showed the effect: a token first requested 22 minutes after sign-in could not be obtained. The
   workflow scripts now request a fresh assertion and sign the Azure CLI in again at their start, every 30
   minutes and right before retrieving evidence, and obtain the inference and registry tokens at each sign-in.
   The refresh itself has not been observed on a runner.
6. **One deployed run fits the job's limits.** Validated for the current catalogue on 2026-12-06: 40 scenarios in
   both modes took 21 minutes in prod-sim against a three-hour limit. A larger catalogue or more retained
   workspaces would take longer; every request rewrites the whole checkpoint.
7. **The checkpoint stays within its size limit.** A fresh workspace image is about 12 KB compressed. Twelve
   retained tender workspaces per campaign are assumed to keep the shared checkpoint far below 16 MiB. The
   product caps the number of workspaces at 40; when the cap is reached the campaign releases the oldest
   workspace of an earlier campaign. Not observed in a deployed environment, where the cap has not been reached.
8. **The stand-in model is adequate for synthetic actors.** The model-driven actors use the sandbox
   `gpt-5.4-mini` deployment (`gpt-4.1-mini` before #207), the same model as the product's agents. A different model may behave differently,
   and results do not carry over. The provider-served model identity is unverified.
9. **Mock observers are acceptable for a first iteration.** Read-only observers are mock identities of the same
   application. This is why matched pairs are reported `inconclusive`; it is assumed the owner prefers that to a
   pass that rests on impersonable observers.
10. **Declared effort values are scenario inputs.** The hours posted to the effort endpoint are fixed synthetic
    estimates labelled `stubbed-estimate`. They say nothing about real effort.
11. **Content-addressed evidence is protected enough for synthetic data.** The registry is append-only by role
    and tamper-evident by digest, but not locked against an Owner and without a retention rule.

12. **A self-declared client header is acceptable evidence of the SDK route.** The gateway shows which client a
    request said it was. A different client could send the same header, so this shows what was declared, not
    what was verified. Evidence: the header is set only by the SDK in this repository.
13. **An inference token obtained at sign-in outlives the browser journeys.** The journeys do not refresh their
    sign-in. The workflow obtains the token right after a fresh sign-in and bounds the step to 60 minutes.
    Inference: Entra access tokens for a workload identity are valid for about an hour. Not verified on a runner.
14. **One deployment's rate limit is enough for every caller at once.** The sandbox deployment now allows 500
    requests and 500,000 tokens per minute. Evidence: one campaign stream used about 53,000 input tokens per
    minute for its actors on a runner, and the browser journeys about 280,000 tokens in total, as their owner
    reports. Inference: both profiles, the product's agents and the journeys together stay under the limit, and
    where they do not, the waits make runs slower rather than failing. Not measured under concurrent load.

## Impact if false

- 1 or 2 false: campaign results overstate how much of a real tender or a real user journey was exercised.
- 3, 4 or 5 false: the deployed job or the workflow fails; nothing is reported as passed, but no deployed
  evidence exists until it is fixed.
- 6 or 7 false: the deployed run times out or the checkpoint write fails; the run is reported as an
  infrastructure failure or incomplete.
- 8 false: model-driven results are not representative of the intended model.
- 9 or 11 false: the evidence cannot support a qualification claim. None is made.
- 12 false: a check about the SDK route needs evidence the gateway cannot give, such as an attested client.
- 13 false: model-driven browser journeys end as incomplete for a sign-in reason; nothing is reported as passed.
- 14 false: stages end as infrastructure failures (`HTTP 429`) or agent proposals are missing for a quota
  reason. `cost.model_throttled_waits` and the stage reasons show it; dispatch the profiles separately.

## Validation

Owner: Unknown. Triggers: the first run of the "Synthetic tender campaign" workflow against a promoted
environment (3 to 7); before any result is used for agent qualification (1, 2, 8, 9, 11); before effort figures
are quoted anywhere (10); before the SDK route is cited as verified (12); the first workflow run with both
profiles and the browser journeys (13, 14).

## Sources

- [Synthetic tender campaign decision](../decisions/synthetic-tender-campaign.md)
- [Campaign evidence store decision](../decisions/campaign-evidence-store.md)
- [#57 specification](https://github.com/JoranBergfeld/procurement-automation/issues/57)
