# Successor to gpt-4.1-mini

**Status:** Delegated decision for [#207](https://github.com/JoranBergfeld/procurement-automation/issues/207), pending owner ratification. The three new deployments exist in Azure. They were created directly because the shared promotion environments are not configured ([#192](https://github.com/JoranBergfeld/procurement-automation/issues/192)). The code is merged ([#225](https://github.com/JoranBergfeld/procurement-automation/pull/225), [#226](https://github.com/JoranBergfeld/procurement-automation/pull/226)). No comparative campaign against the `gpt-4.1-mini` baseline, application promotion or held-out run has been recorded on #207.

## Decision

Replace `gpt-4.1-mini` (`2025-04-14`) with **`gpt-5.4-mini` (`2026-03-17`)** for
the product agents, the campaign actors and the browser personas. All three
deployments are pinned DataZoneStandard deployments with `NoAutoUpgrade` on
the shared Sweden Central Foundry account. This follows the
[EU data-zone model deployments](eu-model-deployments.md) decision.

| Role | Deployment | Capacity (thousand tokens per minute) |
|---|---|---|
| Product agents | `gpt-5.4-mini` | 450 |
| Campaign actors | `campaign-actors-gpt-5-4-mini` | 450 |
| Browser personas | `journey-persona-gpt-5-4-mini` | 30 |
| Oracle judge (unchanged) | `oracle-judge-gpt-6-1-sol` | 20 |
| Rollback (retained) | `gpt-4.1-mini` | 500 |

The judge stays on `gpt-6.1-sol`. That keeps the judge on a model other than
the model under test, and no oracle contract changes.

## Rationale

- **EU availability and quota.** On 2026-12-06 the subscription quota for
  Sweden Central DataZoneStandard listed `gpt-5.4-mini` at 1,000 thousand
  tokens per minute. The 930 needed for the three roles fit within that.
  `gpt-5-mini` offered 670, and `gpt-5.4`, `gpt-5.5` and the `gpt-5.6`
  variants offered 333 to 667. None of them fits the existing capacity
  without cutting throughput.
- **Determinism.** Live probes showed that `gpt-5.4-mini` accepts
  `temperature: 0` while reasoning is off (`reasoning_effort: "none"`, which
  is also its default). Behaviour therefore stays closest to the
  deterministic `gpt-4.1-mini` baseline that the campaign evidence assumes.
  It rejects `temperature: 0` with any other reasoning effort, and it always
  rejects `max_tokens`.
- **Recency.** It is the newest mini model with sufficient EU data-zone
  quota.

## Client changes

All clients now derive request parameters from the configured model name:

- A GPT-5-family (or o-series) model gets `max_completion_tokens` and an
  explicit `reasoning_effort`.
- Temperature 0 is sent only while reasoning is off.
- Older models keep `temperature: 0` and `max_tokens`.

The effort is configurable through `FOUNDRY_MODEL_REASONING_EFFORT` (product),
`CAMPAIGN_MODEL_REASONING_EFFORT` (campaign actors) and
`MATCH_MODEL_REASONING_EFFORT` (matched journeys). The TypeScript clients
default to `none`. The parameters are recorded in each actor's model
description, so campaign evidence states what was sent. Setting an effort for
a non-reasoning model fails closed.

## Rollback

`gpt-4.1-mini` stays deployed and is listed as the `foundry-product-rollback`
manifest target. Rollback is a parameter change:

1. Set the protected environment variables `PROCUREMENT_FOUNDRY_MODEL_DEPLOYMENT`
   and `PROCUREMENT_FOUNDRY_MODEL_NAME` to `gpt-4.1-mini`.
2. Set `PROCUREMENT_FOUNDRY_MODEL_VERSION` to `2025-04-14`.
3. Set `PROCUREMENT_CAMPAIGN_MODEL_DEPLOYMENT` to `gpt-4.1-mini`.
4. Promote the application again. Leave the reasoning-effort variables unset.

The campaign workflow names its models in its environment block, so a
runner-side rollback is a one-line workflow change.

## Consequences

- **Cost.** Azure retail list prices for Sweden Central data-zone tokens
  were checked on 2026-12-06 (USD, before any agreement discount):

  | Model | Input per 1M tokens | Output per 1M tokens |
  |---|---|---|
  | `gpt-4.1-mini` | 0.44 | 1.76 |
  | `gpt-5.4-mini` | 0.825 | 4.95 |

  That is about 1.9× for input and 2.8× for output per token. Token use per
  campaign has not been measured.
- **Latency.** Single-call probes were slower: about 0.9–1.3 s warm, against
  about 0.6 s for `gpt-4.1-mini`.
- **Quota.** The new deployments use 930 of the 1,000 quota. A capacity
  increase needs a quota request.
- **Retention.** The retained `gpt-4.1-mini` deployment keeps 500 of its own
  model quota. It cannot be removed through the gated `retirements` path,
  which by design rejects DataZoneStandard entries on the managed Foundry
  account. Removing it needs owner ratification of this decision followed by
  a reviewed manifest change. The planned dedicated `gpt-4.1-mini` actor and
  persona deployments were never created, so they need no retirement.
- **Unmanaged creation.** The deployments were created with a direct ARM
  `PUT` whose body matches the `foundry.bicep` deployment resource, including
  tags. A later shared promotion should show no change for them. This is
  unverified until #192 is resolved.

## Sources

- [#207](https://github.com/JoranBergfeld/procurement-automation/issues/207),
  [#160](https://github.com/JoranBergfeld/procurement-automation/issues/160),
  [#192](https://github.com/JoranBergfeld/procurement-automation/issues/192)
- [Model successor assumptions](../assumptions/model-successor.md)
- [Azure retail prices API](https://learn.microsoft.com/en-us/rest/api/cost-management/retail-prices/azure-retail-prices)
