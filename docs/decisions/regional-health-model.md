# Regional health model

**Status:** Partial synthetic implementation for [#162](https://github.com/JoranBergfeld/procurement-automation/issues/162),
made under delegation and pending owner ratification. It is not an accepted
service-level indicator, an on-call arrangement or evidence of live recovery.

## Decision

Each regional workspace evaluates the same versioned
[`health-model.kql`](../../procurement-system/infrastructure/modules/health-model.kql)
against only its local Application Insights component. Each workbook has a
separate query per configured region; a remote query failure is visible as a
query failure, not a healthy region. Keep the #131 alerts alongside two new
stateful regional health alerts: severity 2 for unhealthy, severity 3 for
degraded. Names retain `alert-procurement-tst-` for the test SRE Agent filter.
Both use the existing supplied action group or interim owner-email fallback.
No new promotion input is required. This is additive until an owner validates
the replacement catalogue, routing and noise; duplicate notifications and
additional query cost are possible.

## Model and boundaries

Health is an operational observation, not the 99% monthly availability measure,
the four-hour recovery time, a legal decision, or proof of a completed user
action. In five minutes, at least 20 eligible requests or model dependencies
are required: all failed is unhealthy, more than 10% failed is degraded, and
otherwise healthy. Fewer than 20 is unknown. A normally always-on container
also needs a heartbeat in the last ten minutes before it can be healthy.
Drill spans, health endpoint requests and model refusals are excluded. Existing
telemetry identifies broad request and model categories, not individual journeys
or root causes; a container status is not a diagnosis of the underlying service.
Heartbeat absence or insufficient samples means unknown, not failure or
recovery. The existing missing-heartbeat alert remains separate.

SQL, SQL failover group, Key Vault, X-Road, evidence registry and Fabric refresh
have no suitable current health signal in this model and remain unknown. Evidence
registry and Fabric are included as regional supporting components; their
availability is not assumed to be a synchronous dependency of every transaction.
Flows use the provisional dependency map below. A flow cannot be healthy until
an independent private flow probe exists. Unknown dependencies and an absent
probe make it unknown unless a worse observed state exists.

| Flow | Provisional dependencies |
|---|---|
| Create and approve a case | Container App, SQL, Key Vault |
| Publish a notice | Container App, SQL, Key Vault |
| Submit an offer | Container App, SQL, failover group, Key Vault, X-Road |
| Clarify, negotiate, evaluate, award | Container App, SQL, Key Vault, Foundry |

This is a candidate target map, not a claim that every external integration is
deployed or that each action always calls Foundry. It requires the application
owner's review. Region health is the worst component or flow state ordered
unhealthy, degraded, unknown, healthy. Missing evidence cannot conceal an
observed bad state, but it prevents a healthy rollup. A regional alert resolves
when its bad-state query stops matching; a fall to unknown can therefore resolve
an alert without proving recovery. Operators must check the workbook and the
separate missing-heartbeat alert.

## Gaps and consequences

- The existing private journey mutates cases and recovery offers and is manual;
  automatically scheduling it would accumulate records and is not an isolated
  probe. No recurring private critical-flow probes are added here. A safe
  bounded fixture, authority, cleanup/retention and production-like access path
  need design and approval.
- Neither the contracted 24/7 operations team nor agreed destinations or named
  rota have been supplied. The fallback stays in place. Owner confirmation,
  routing changes, human receipt and independent SRE Agent validation remain
  open; no actual on-call cover is asserted.
- Per-component fault injection, deployed-query verification, alert firing and
  resolution, receipt, failover and alert-cost/noise acceptance require an
  owner-approved gated promotion and controlled drills. No live fault or
  environment change was made by this work.
- The new rules increase evaluation cost and overlap the existing signal rules.
  Their suitability and the 20-sample threshold require operational review.
  Do not disable existing alerts solely because this partial model is deployed.

## Sources

[#162](https://github.com/JoranBergfeld/procurement-automation/issues/162),
[#39 resolution](https://github.com/JoranBergfeld/procurement-automation/issues/39#issuecomment-7347145450),
[#45 resolution](https://github.com/JoranBergfeld/procurement-automation/issues/45#issuecomment-7344337554),
[regional monitoring decision](application-insights-and-alerts.md),
[SRE Agent decision](sre-agent-incident-reporting.md), and
[health assumptions](../assumptions/regional-health-model.md).
