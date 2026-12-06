# Application Insights and application alerts

**Status:** Implementation decision under delegated ticket execution (#131,
2026-12-06). Not an owner-ratified SLO, notification policy or cost envelope.
Live acceptance evidence is recorded separately in the operations runbook.

## Decision and ownership

Procurement owns one workspace-based Application Insights component per synthetic
region, linked to a regional 30-day Log Analytics workspace. It owns
application scheduled-query alerts, a shared operational workbook and
Monitoring Metrics Publisher assignments scoped to that component for the
runtime and journey identities. Names and resource-ID outputs are stable.

### Regional monitoring (#161)

**Status:** Implementation decision made under delegation, pending owner
ratification and an approved live failover drill. The primary workspace,
component, alert and workbook names remain unchanged; a standby gets its own
workspace, component, publisher assignments, local alert rules and workbook.
Each Container Apps environment sends diagnostic logs to its local workspace,
and its app and test drill job use its local component. Existing historical
telemetry remains in the primary workspace; it is not replicated or migrated.

Each regional rule evaluates its own workspace, so a failed cross-workspace
query cannot prevent standby-local alerts. A supplemental mirrored query detects
simultaneous high agent failure in both regions, and each regional workbook
queries both workspaces. These cross-region queries may be partial or fail when
a workspace is unavailable; they are not the failover alarm. Mirrored
cross-region alerts may produce two notifications. The single-region test
environment has no enabled cross-region rule.

The existing action group remains shared and the SRE Agent remains in the
primary region. Neither their independent availability nor notification
delivery during a regional outage is established. Local alert evaluation is
not proof that either notification path survives. The health model, new routing
destinations and synthetic flow probes belong to #162, not this change.
30-day retention and the 1 GB/day component cap apply per region, so the
environment's aggregate possible ingestion and alert-evaluation costs increase.
The cap is not a spend limit; owner review is still required.

Sources: [#161](https://github.com/JoranBergfeld/procurement-automation/issues/161),
[cross-workspace query documentation](https://learn.microsoft.com/en-us/azure/azure-monitor/logs/cross-workspace-query),
and [regional monitoring assumptions](../assumptions/regional-monitoring.md).

The landing zone owns shared action groups and routing, but #132's inspection
found none. Under the implementation delegation, provision an **interim**
procurement action group per environment with a common-alert-schema email to the
owner. The destination is an environment secret (`MONITORING_OWNER_EMAIL`),
not public documentation or a committed parameter. `MONITORING_ACTION_GROUP_ID`
selects the future platform group. Switching it redirects all rules; explicitly
remove the unreferenced interim group after a successful routing test, because
incremental ARM deployment does not delete it.

Resolve the destination at the protected initialization step and inherit secrets
across reusable promotion calls. Missing email and shared-group configuration
must stop initialization before any provisioning. The landing-zone/RBAC owner
must supply publisher-assignment administration restricted to the workload's
components, publisher role and intended runtime/journey principals. The failed
first promotion established that the federated deployer's existing permissions
are insufficient; no broader administrative grant is authorized by this record.
The runbook records the partial deployment and outstanding retry verification.

## Telemetry and networking

Use the standalone Azure Monitor OpenTelemetry trace exporter with
OpenTelemetry's Node tracer provider, not automatic instrumentation. This is a
deliberate deviation from the general distro recommendation: strict construction
of request, lifecycle and dependency spans prevents accidental payload, console,
exception, database, header or generative-AI capture. Node 24 is the deployed
runtime. The pinned exporter is a beta; upgrades require these privacy tests and
a deployed ingestion test.

Load SDK packages only during explicit telemetry initialization. Unconfigured
local execution remains dependency-free, so the seeded-defect lane retains its
source-only tmpfs and network isolation. The initial eager imports caused its
baseline to fail with a missing OpenTelemetry package; the dependency-free
import regression test locks down this seam without weakening the lane.

The connection string identifies the destination, not an ingestion credential:
local auth is disabled and the exporter uses the selected managed identity.
Only sanitized operational telemetry uses public HTTPS ingestion/query.
The application's ingress and SQL, Key Vault and storage protections are
unchanged. No policy exemption, public business endpoint or Front Door change is
included. Private monitoring connectivity is **not** assumed available: the
landing-zone work has not supplied AMPLS/DNS. ARM validation and live ingestion
must establish whether the Sandbox permits this path. If it does not, promotion
is blocked until the platform supplies an approved private-monitoring path;
never silently re-enable anonymous ingestion or relax policy.

## Signals, retention and cost

Use unsampled traces and finite request/agent categories. Random run and trace IDs
are correlation fields, not metric dimensions. No case references, actors,
prompts, replies, hashes of business content or protected oracle evidence are
exported. Model identity is the configured binding, not a verified provider
assertion. Token counts are exported only when supplied.

Proposed thresholds become explicitly labelled **provisional** rules: failure
rates above 10% with at least 20 samples, agent p95 above 60 seconds with 20
samples, execution beyond its declared timeout, request failures excluding
health probes and a missing heartbeat only for declared always-on regions.
Guardrail refusals, policy holds, unauthorised requests and human approval waits
are not execution outages. A proposal is explicitly not an applied action.

Retain 30 days and set a 1 GB/day Application Insights cap with a warning at
0.8 GB of recorded request/dependency ingestion. This is not a hard spend limit:
caps can overshoot, alert evaluation costs money, workspace console ingestion
has no workspace daily quota in this template and the component cap stops
useful telemetry. No production cost
approval is claimed.

## Consequences and limits

- A missing deployment configuration fails startup, not business operations
  mid-request. Export failures log fixed content-free events; they do not
  trigger business retries. Bounded in-memory buffering has no disk spill.
- Stuck detection joins lifecycle start/end telemetry over a day. It is not a
  durable business-state monitor; a lost lifecycle event may produce a false
  alert, and a run older than the window needs independent investigation.
- Scale-to-zero test is deliberately not paged for missing heartbeats.
  An always-on environment's planned stop requires an alert maintenance window.
- A test-only private job drives one scenario at a time through the real
  inference client, agent runtime or request wrapper against loopback stubs.
  Each drilled rule (`dependency-failures`, `agent-latency`, `agent-stuck`,
  `request-failures`) has a severity-4, test-only twin sharing its rule body
  but scoped to drill telemetry, so a drill exercises the live logic without
  paging through the live rule. The stuck drill simulates a killed replica by
  exiting after `agent.started` is exported. `missing-heartbeat` has no drill
  in test; its post-deployment fire and resolve in an always-on environment is
  the evidence. Live alert firing and recovery do not establish human email
  receipt, private synthetic-journey availability or SLO suitability.
- `missing-heartbeat` suppresses results for 30 minutes after each monitoring
  deployment, using a `utcNow()` parameter default embedded in the query. The
  first deployment fired it in qualification and prod-sim before any heartbeat
  could exist, and every replica replacement leaves a gap. The trade-off is a
  report up to 30 minutes late for an outage that begins during a deployment,
  and a rule update on every deployment. See
  [the monitoring assumptions](../assumptions/application-alert-thresholds.md).
- Healthy and idle quietness is checked by running every enabled live rule's
  deployed query and listing fired live alert instances
  (`npm run monitoring:noise-check`). Passing is evidence, not owner noise
  acceptance.
- The workbook is operational, not a replacement for Fabric campaign KPIs.
  SRE Agent (#133) consumes the resource IDs and retains human fallback.

## Sources

- [#131](https://github.com/JoranBergfeld/procurement-automation/issues/131), including its unratified initial alert catalogue.
- [#132 ownership inspection](https://github.com/JoranBergfeld/procurement-automation/issues/132#issuecomment-7454332184).
- [Landing-zone restrictions](azure-landing-zone-workarounds.md).
- [Entra ingestion and Monitoring Metrics Publisher](https://learn.microsoft.com/en-us/azure/azure-monitor/app/azure-ad-authentication).
- [OpenTelemetry configuration](https://learn.microsoft.com/en-us/azure/azure-monitor/app/opentelemetry-configuration).
