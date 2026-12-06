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

SQL, the SQL failover group, Key Vault and the evidence registry are decided by
the synthetic probes below. X-Road and Fabric refresh aren't deployed: their
probes report `not-configured`, shown as `not-deployed`, which never raises or decides a flow or a region. Evidence
registry and Fabric are included as regional supporting components; their
availability is not assumed to be a synchronous dependency of every transaction.
Flows use the provisional dependency map below. A flow is its worst dependency
combined with its own read probe. Without a flow probe sample it stays unknown,
even when every dependency is healthy.

| Flow | Provisional dependencies |
|---|---|
| Create and approve a case | Container App, SQL, Key Vault |
| Publish a notice | Container App, SQL, Key Vault |
| Submit an offer | Container App, SQL, failover group, Key Vault, X-Road |
| Clarify, negotiate, evaluate, award | Container App, SQL, Key Vault, Foundry |

This is a candidate target map, not a claim that every external integration is
deployed or that each action always calls Foundry. It requires the application
owner's review. Region health is the worst component or flow state ordered
unhealthy, degraded, unknown, healthy; `not-deployed` is ignored. Missing evidence cannot conceal an
observed bad state, but it prevents a healthy rollup. A regional alert resolves
when its bad-state query stops matching; a fall to unknown can therefore resolve
an alert without proving recovery. Operators must check the workbook and the
separate missing-heartbeat alert.

## Synthetic probes (follow-up, pending owner ratification)

Each application region runs a scheduled Container Apps job,
[`probe.ts`](../../procurement-system/src/monitoring/probe.ts), every five
minutes. It emits one `component.probe` or `flow.probe` span per result, with a
coded outcome (`completed`, `failed` or `not-configured`) and reason, and no
error text. A probed component is unhealthy at two failures in ten minutes,
degraded at one, unknown without a sample, and otherwise healthy.

- **SQL:** reads the checkpoint version as the runtime identity.
- **Failover group:** passes when the other geo partner is readable and reaches
  the primary's version within 30 seconds. Single-region test has no partner,
  so it reports `not-configured` (shown as `not-deployed`) there.
- **Key Vault:** reads the version metadata of the synthetic access-key secret,
  never its value.
- **Evidence registry:** signs in as the journey identity with a pull-only
  scope and reads `/v2/`. Nothing is listed, read or written.
- **Container App:** reads `/healthz`. Real traffic still decides it; the probe
  decides only while traffic is under 20 samples, and a failed probe always
  counts.
- **Foundry:** stays decided by real model-call telemetry. A synthetic model call
  would cost tokens, so it is probed only by a drill.
- **Flows:** one authenticated read of each core flow's page, as a fixture
  identity on the internal app URL. The synthetic identities and routes live in
  [`health-probes.ts`](../../procurement-system/src/campaign/fixtures/health-probes.ts).
  Reads don't create records, so the journey's mutation and retention problem
  doesn't apply. A read doesn't prove the write path; see the assumptions.

The job reuses the runtime and journey identities and the existing secret
reference, so it adds no role assignment and no promotion input. A
scale-to-zero environment (test) probes components only on its schedule, so the
probe never keeps the app warm. Always-on environments probe flows every five
minutes.

### Self flow probes on scale-to-zero (follow-up, pending owner ratification)

While a test replica is already awake, the app reads each core flow itself
every five minutes over loopback (`HEALTH_PROBE_SELF_FLOWS`, set from
`minReplicas`, so exactly one source reads flows per environment). The read is
the same fixture read the job makes and is reported as the same `flow.probe`
signal. Loopback requests don't pass the ingress whose traffic the scaler
counts, so they are expected not to wake or hold the replica. This is
unverified until observed after promotion (assumption 8). While it is asleep there is no
sample and flows stay unknown, which doesn't alert. A drill still raises the
alert: two failures in the window decide unhealthy regardless of self-probe
successes.

The probes use mock fixture identities, so they need a mock listener. They
start only once every listener is bound and target the harness listener's
resolved port, including an ephemeral `HARNESS_PORT=0`. Without a harness they
use the main listener only when it runs mock sign-in. With Entra sign-in and no
harness they are skipped and the skip is reported (`health.self_probe.skipped`,
and `self_flow_probes` in the startup line). They never run against the Entra
listener, where they would fail sign-in and report false unhealthy flows
(`selfProbeTarget` in
[`server.ts`](../../procurement-system/src/officer-workspace/server.ts)). Deployed apps run either Entra with the harness (port 3100) or mock sign-in, so
both reach a mock listener.

Flow probes must not write. In checkpoint storage (`WORKSPACE_STORAGE=azure-sql-checkpoint`)
every officer request, including a GET, commits a full checkpoint image with a
compare-and-swap. Without a guard, one probe round would add seven checkpoint
writes that contend with real work. This applies to self probes and to the
scheduled job in always-on environments (qualification and prod-sim). Probe
flow reads therefore send `x-health-probe: read-only`. The header alone selects
nothing. The officer harness honours it only for a GET of an exact health-flow
route, or its drill route, with no query string, made as that flow's own
fixture identity and outside any tender workspace (`healthProbeRead` in
[`server.ts`](../../procurement-system/src/officer-workspace/server.ts)). Any
other request with the header is served and committed as usual, so ordinary
callers can't select a commit-free read of business routes.

A selected read is served from a read-only copy of the latest checkpoint and
commits nothing (`serveReadOnlyRequest` in
[`http.ts`](../../procurement-system/src/storage/http.ts)). Two properties of
the normal path are kept:

- **The authorization fence.** After the read, the checkpoint version is read
  again. If another replica committed meanwhile (for example a revocation), the
  answer is refused, as a failed compare-and-swap would refuse it. The read is
  retried up to three times and then returns 500.
- **Fail closed.** Any write, including an authorization or audit write, throws
  on the read-only database. A deferred or gated handler is also refused. Either
  case returns 500, which the probe reports as a failed flow. A required write
  is never silently dropped; a route that needs one can't be probed this way.

Stores without a read-only path, such as local SQLite and the ledger modes,
fall back to the normal commit.

Two further steps were considered and left for the owner:

- **Scheduled flow probes on test.** Any external read wakes the app and resets
  its idle timer, which ends scale-to-zero: a cost decision. Probing less often
  doesn't help, because the alert queries can only see their ten-minute window,
  so hourly samples would leave flows unknown most of the time or flap.
- **Write-path probes.** Case events are append-only
  ([`escalation.ts`](../../procurement-system/src/officer-workspace/escalation.ts)),
  so any synthetic write leaves a permanent record in the shared synthetic store
  and would enter campaign and KPI measurement. A write probe needs an approved
  probe-only case design, a retention rule and exclusion from measurement.

## Fault drills (follow-up, pending owner ratification)

Every component and flow can be drilled on the test environment only.
[`scripts/health-drills.mjs`](../../procurement-system/scripts/health-drills.mjs)
starts the probe job once with `HEALTH_PROBE_FAULT=<entity>` and two rounds. It
then waits for the injected failures in Log Analytics, the regional
unhealthy alert to fire, and the alert to resolve once the samples leave the
ten-minute window. Drills run one at a time and stop when one fails or when the
alert was already firing.

- A component fault replaces the check with a lookup of the reserved
  `health-probe-fault.invalid` host, so no credential is sent anywhere unreal.
- A flow fault reads a route the real app doesn't have, so the app itself
  answers the failure.
- Drilled spans carry `probe.fault=true` but aren't excluded like other drill
  spans: the point is to raise the real alert.
- X-Road, Fabric refresh and, in single-region test, the failover group aren't
  deployed. Their drills prove only the signal path from a failure to the alert,
  not the component.

## Gaps and consequences

- The existing private journey mutates cases and recovery offers and is manual;
  automatically scheduling it would accumulate records and is not an isolated
  probe. The scheduled flow probes are read-only, so write-path failures are
  still found only by real traffic and the journey.
- Neither the contracted 24/7 operations team nor agreed destinations or named
  rota have been supplied. The fallback stays in place. Owner confirmation,
  routing changes, human receipt and independent SRE Agent validation remain
  open; no actual on-call cover is asserted.
- The probe job deploys with the next gated promotion; until then, and until the
  drills are run on test, deployed probe results and alert firing and
  resolution are unverified. A failover-group drill needs a multi-region
  environment. Receipt and alert-cost/noise acceptance remain owner actions.
- The new rules and probe spans increase evaluation and ingestion cost, and
  overlap the existing signal rules. Their suitability and the thresholds
  require operational review. Do not disable existing alerts solely because
  this partial model is deployed.

## Sources

[#162](https://github.com/JoranBergfeld/procurement-automation/issues/162),
[#39 resolution](https://github.com/JoranBergfeld/procurement-automation/issues/39#issuecomment-7347145450),
[#45 resolution](https://github.com/JoranBergfeld/procurement-automation/issues/45#issuecomment-7344337554),
[regional monitoring decision](application-insights-and-alerts.md),
[SRE Agent decision](sre-agent-incident-reporting.md), and
[health assumptions](../assumptions/regional-health-model.md).
