# Foundry inference

**Status:** Planning assumptions for the synthetic sandbox; unvalidated.

## Assumptions

1. **Data-zone label is not residency evidence.** The deployment uses the `DataZoneStandard` SKU in Sweden Central so that processing stays within the EU data zone. The SKU label alone does not prove where prompts and completions are processed or stored. It must be checked against current Microsoft documentation and contractual terms, as required by the [region and data boundary decision](../decisions/azure-region-and-data-boundary.md).
2. **The served model is unverified.** The runtime records the model name the provider reports in each reply. It treats that as evidence to inspect, not as verified identity. The pinned binding is the deployment configuration, which uses `NoAutoUpgrade`. Whether the provider can still change the served model under a fixed deployment version (for example at version retirement) is unverified.
3. **The sandbox model is a stand-in.** The region decision names a different initial inference candidate. The sandbox deploys whichever compatible model and version is available for `DataZoneStandard` in Sweden Central. The release records its choice, so it is visible in every run record and pin. Agent qualification evidence obtained on the stand-in model does not carry over to another model.
4. **Non-strict JSON schema.** Requests use `response_format: json_schema` with `strict: false`, because strict mode rejects some keywords the agent schemas use. The runtime's own validator is the gate; the provider-side schema is only guidance.
5. **Separate deployment capacity is available.** The actor and persona deployments need 500 and 30 thousand tokens per minute respectively in the shared subscription's DataZoneStandard quota pool. On 2026-12-06 Azure reported 500 used of a 6,000 limit for this model in Sweden Central. This is a point-in-time quota report, not a capacity reservation or a successful deployment. If false, shared promotion or model-driven campaigns fail. Validation owner: the owner; trigger: before approving shared promotion and after quota or model changes.

## Impact if false

If data-zone processing does not satisfy the boundary, the deployment cannot hold real procurement content. If the served model can change silently, version pinning does not by itself guarantee that an in-flight tender stays on one model, and qualification evidence may not apply.

## Validation

Owner: Unknown. Trigger: before any non-synthetic content is sent to the deployment, and at each model-version change.

## Sources

- [Foundry agent runtime decision](../decisions/foundry-agent-runtime.md)
- [#57 specification](https://github.com/JoranBergfeld/procurement-automation/issues/57)
