# Model successor

**Status:** Conditional. These assumptions support the delegated
[gpt-4.1-mini successor decision](../decisions/model-successor-gpt-5-4-mini.md)
for [#207](https://github.com/JoranBergfeld/procurement-automation/issues/207),
pending owner ratification.

**Validation owner:** repository owner (@JoranBergfeld).
**Trigger:** ratification of #207, the first shared promotion after
[#192](https://github.com/JoranBergfeld/procurement-automation/issues/192),
or any model upgrade.

## Assumptions

1. **Reasoning off approximates the old determinism.** With
   `reasoning_effort: "none"` and `temperature: 0`, `gpt-5.4-mini` is assumed
   to be deterministic enough for matched scripted and model-driven runs.
   - *Evidence:* live probes accepted these settings and reported zero
     reasoning tokens.
   - *Uncertainty:* repeat-run variance has not been measured.
   - *If false:* matched-pair comparisons need more runs or a wider tolerance.

2. **Campaign pass rate is a sufficient behavioural gate.** The synthetic
   campaign and the oracle checks are assumed to cover the behaviours that a
   model change could break.
   - *Evidence:* none yet. No comparative campaign against the `gpt-4.1-mini`
     baseline has been recorded on #207.
   - *Uncertainty:* the held-out set was not rerun, and the campaign covers a
     small number of tenders.
   - *If false:* a regression could reach qualification unnoticed.

3. **Parameter rules are inferred from the model name.** The clients treat
   names matching GPT-5 or later, or the o-series, as reasoning models.
   - *Evidence:* the documented and probed behaviour of `gpt-5.4-mini` and
     the existing judge.
   - *Uncertainty:* a deployment name that differs from its model name is
     covered, because the clients read the configured model name, not the
     deployment. A future model family with other parameter rules is not
     covered.
   - *If false:* requests fail with a provider error. They fail closed and
     never fall back silently.

4. **List price is indicative of cost.** Retail list prices are assumed to
   indicate relative cost.
   - *Evidence:* the Azure retail prices API on 2026-12-06.
   - *Uncertainty:* agreement pricing, cached-input discounts, and any
     additional output tokens are not included.
   - *If false:* the cost comparison misstates the change.

5. **Direct creation matches what the managed template would produce.** The
   deployments created directly with `az rest` are assumed to be what
   `foundry.bicep` would create.
   - *Evidence:* the request body copies the template resource, and the
     shared manifest names the same values.
   - *Uncertainty:* no shared what-if has run, because #192 is still open.
   - *If false:* the first shared promotion shows drift, and the owner
     reviews it before applying.

6. **The rollback deployment is worth its quota.** Keeping `gpt-4.1-mini` is
   assumed to be worth reserving its quota until the successor is ratified.
   - *Evidence:* none beyond the rollback need.
   - *If false:* retire it through a reviewed manifest change. The gated
     retirement path does not apply to EU data-zone deployments.
