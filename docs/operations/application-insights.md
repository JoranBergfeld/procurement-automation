# Application Insights operations (#131)

Owner/escalation: procurement owner through the selected action group; platform
connectivity and shared routing failures go to the landing-zone team. All
thresholds are provisional pending owner ratification. This is synthetic
operational monitoring, not procurement audit evidence, legal qualification or
Fabric business KPIs.

## Deployment and outputs

Use `.github/workflows/attested-promotion.yml` with its existing build/test/
qualification/prod-sim gates. Do not update images or deploy instrumentation
outside the attested promotion. Store the interim email in each environment's
`MONITORING_OWNER_EMAIL` secret. Set `MONITORING_ACTION_GROUP_ID` as an environment
variable when the platform provides the replacement group; no receiver address
is committed here.

`infrastructure/main.bicep` outputs:

| Output | Resource |
|---|---|
| `APPLICATION_INSIGHTS_RESOURCE_ID` | `ai-procurement-{tst,qual,psim}-{RG suffix}` |
| `APPLICATION_INSIGHTS_RESOURCE_IDS`, `MONITORING_WORKSPACE_RESOURCE_IDS` | Regional component and workspace IDs in deployment order (primary, then standby when deployed) |
| `MONITORING_ACTION_GROUP_RESOURCE_ID` | Shared supplied ID, otherwise `ag-procurement-{abbreviation}-{suffix}-owner` |
| `MONITORING_ALERT_RESOURCE_IDS` | Local and cross-region rule IDs from every deployed region |
| `MONITORING_WORKBOOK_RESOURCE_ID`, `MONITORING_WORKBOOK_RESOURCE_IDS` | Primary workbook and the regional workbook IDs |
| `MONITORING_DRILL_JOB_NAME`, `MONITORING_DRILL_JOB_NAMES` | Primary and regional test-only drill job names; empty outside test |

Each component uses its regional `log-procurement-*` workspace. The primary
keeps its existing name; standby workspace and component names end in `-sby`.
Runtime and
journey identities receive **Monitoring Metrics Publisher** on the component,
not subscription-wide rights. Local auth is disabled. Never publish the
connection string, notification destination, access key or raw exported spans.

Queries are versioned in `infrastructure/modules/monitoring.bicep`. Bootstrap
uses `skipQueryValidation` because AppRequests/AppDependencies may not exist
until the first ingestion. After promotion, execute **every enabled rule's
actual deployed query** against its workspace and check for KQL/schema errors.
ARM compilation alone does not validate KQL or policy-modified properties.

The promotion identity must be allowed to create the two **Monitoring Metrics
Publisher** assignments on each Application Insights component. Contributor
alone does not permit `Microsoft.Authorization/roleAssignments/write`.
Ask the landing-zone/RBAC owner for role-definition- and principal-restricted
delegation at the workload scope; do not grant subscription-wide Owner or
unrestricted access administration as a deployment workaround. Template
validation of the monitoring module as an owner does not prove that the
federated promotion identity has this permission.

Reusable promotion calls inherit secrets, and the owner destination is resolved
in the protected environment's initialization step, not the job-level environment.
Initialization fails before azd environment mutation when both routing settings
are absent or whitespace-only. A shared group ID intentionally makes the email
optional. Secret propagation must still be verified on the next gated run;
never print the destination to establish it.

## Queries and dashboard

Open either regional workbook ID in Azure Monitor. Both query their local
workspace and explicitly reference the other when deployed. Cross-workspace
access requires query permissions on both. During an outage, check for query
errors or partial results and use the surviving region's local workspace;
absence from a combined view is not proof of health. AppRequests represent manually
sanitized incoming requests; AppDependencies contain `agent.started`,
`agent.run`, `model.dependency` and `workload.heartbeat`. Join by `OperationId`
and `ParentId`. `Properties["run.id"]` links a lifecycle start to its completion;
no case reference or person is in the monitoring store.

```kusto
AppDependencies
| where tostring(Properties["deployment.environment"]) == "test"
| where Name in ("agent.run", "model.dependency")
| project TimeGenerated, OperationId, ParentId, Name, DurationMs, Success,
    outcome=Properties["agent.outcome"], dependency=Properties["dependency.outcome"],
    release=Properties["release.digest"], region=Properties["deployment.region"]
| order by TimeGenerated desc
```

Restrict `_ResourceId` to the output component when querying a shared workspace.
Do not dimension metrics by run IDs. Model/token fields are configured identity
and actual provider usage respectively, not a cost price or independently
verified served-model version.

## Runbooks

### agent-failures

Severity 2, >10% failed among at least 20 proposed/failed runs over 5 minutes.
Inspect correlated dependencies, release and region. Holds, safe provider
refusals, authorisation blocks and approval waits are excluded. Do not retry
business actions or auto-approve proposals. Pause the affected agent with the
existing human authority control; revert the release through the approved
promotion/rollback path if necessary.

### agent-latency

Severity 3, p95 >60 seconds with 20 completions over 10 minutes, per agent
category. Compare dependency duration/throttling and legitimate workflow length.
Tune only after owner review; do not apply campaign duration as an agent timeout.

### agent-stuck

Severity 2, started run without completion beyond its declared execution budget.
Budget is three request timeouts plus two capped 20-second rate-limit waits.
The query retains a day of starts; telemetry is not durable lifecycle state.
Check heartbeat and exporter failures before treating a missing end as stuck.
Human approval occurs after `agent.run` ends and is never a stuck execution.
Escalate for a human-safe recovery; never start a replacement business action
solely because a span is missing.

### dependency-failures

Severity 2, >10% failed among 20 dependencies over 5 minutes. Inspect the numeric
HTTP status, retry/throttle count and configured model version. Successful
retried calls are successes; exhausted 429s are failures. Safe content-filter
refusals are excluded. Check model quota, managed-identity access and egress;
do not change content filters or capture prompts as a diagnostic shortcut.

### request-failures

Severity 2, >10% failed among 20 non-health requests over 5 minutes. 4xx business
stops are not availability failures; 5xx and aborted responses are. Health probes
are excluded. Check SQL checkpoint/revision health from the existing private
journey job, not by exposing the origin. An independent approved private
synthetic-user-journey availability probe remains a platform/access prerequisite.

### missing-heartbeat

Severity 2, no heartbeat for 10 minutes in any declared always-on region.
Heartbeat is every minute. Disabled when `minReplicas=0` (default test);
manually disable during planned stops and re-enable after recovery. The
query returns nothing for 30 minutes after each deployment of the monitoring
module (`deployedAt` grace): a replaced or first replica's gap is expected,
not an outage. A real outage starting inside that window is reported late.
Check
revision health, ingestion cap and fixed `monitoring.export.failed`,
`monitoring.sdk.failed`/`monitoring.sdk.warning` console events. An exporter
failure must not cause a business retry or discard persisted procurement state.

### ingestion-budget

Severity 3, billed request/dependency bytes exceed 0.8 GB in the last day.
The component cap is 1 GB/day per region, retention 30 days. Review usage before
a cap stops observability. The workspace daily quota remains unlimited, as in
the prior template; other workspace logs and alert-evaluation charges are not
included in the component cap. This is not a guaranteed currency ceiling.

### controlled-drill

Severity 4, test only. Each drilled live rule has a test-only twin that
evaluates the same Bicep rule body (one shared variable) over drill-marked
telemetry only; every live rule excludes drill telemetry. A drill proves
the live rule's logic on real span shapes without paging through it.

| Twin | Live rule body | `MONITORING_DRILL_SCENARIO` | Drill (loopback stubs only) |
|---|---|---|---|
| `controlled-drill` | `dependency-failures` | `dependency-failures` (default) | 20 inference-client calls to a 503 stub |
| `controlled-drill-latency` | `agent-latency` | `agent-latency` | 20 real `runAgent` runs; the stub answers validly after 62 s |
| `controlled-drill-stuck` | `agent-stuck` | `agent-stuck` | a real `runAgent` run against a stub that never answers; the job exits after exporting `agent.started`, as a killed replica would |
| `controlled-drill-availability` | `request-failures` | `request-failures` | 20 `GET /cases` through the real request wrapper to a 503 handler |

Scenarios are isolated by span shape: latency runs and their dependencies
succeed, the stuck run ends no span, and the dependency and availability
drills make no agent run. The stuck twin uses a 30-minute window so it
resolves once the abandoned run ages out; it fires once the run exceeds its
100-second execution budget. `missing-heartbeat` has no test drill: the rule
is disabled in test (`minReplicas=0`). Its evidence is the natural fire and
resolve after a deployment in qualification or prod-sim (see below).

After approved test promotion:

```powershell
npm run monitoring:drill -- --subscription <subscription> --scenario agent-latency --execute
```

The script starts the private job with a scenario override and polls Azure
Monitor until the twin's alert instance is Fired and then Resolved (stateful
resolution can take several evaluation periods; default timeout 45 minutes).
Without `--execute` it prints the plan only. Record the printed timestamps,
job execution, alert instance and immutable release digest. Confirm human
email receipt separately with the owner; sending or an alert instance is not
proof of receipt. Stateful alerts prevent repeated pages while continuously
firing; assess duplicates from actual alert history.

### Healthy and idle noise check

```powershell
npm run monitoring:noise-check -- --subscription <subscription> --environment test --time-range 1d
```

Runs every enabled live rule's deployed query over its own window and lists
live alert instances in the look-back range (`1h`, `1d` or `7d`). It exits
non-zero if any live rule returns violating rows, fails to query or fired.
Drill twins and disabled rules are excluded. Run it after idle periods and
after healthy campaigns; it is evidence for, not a substitute for, owner
noise acceptance.

### cross-region-failures

Severity 2 when each of two regions exceeds the provisional agent-failure
threshold in the same five-minute window. Both regions evaluate the query,
which can produce duplicate notifications and may fail or return incomplete
results if a workspace is inaccessible. It supplements, never replaces, the
independent per-region rules. Disabled for a single-region deployment.

### regional-health

The [partial model](../decisions/regional-health-model.md) adds local
severity-2 unhealthy and severity-3 degraded rules and one workbook query per
region. Both use the existing human action group; the test rule name keeps the
SRE Agent intake prefix. The prior signal rules stay enabled and may duplicate
notifications. Open the regional workbook and inspect the component and flow
rows, sample counts, data age and existing signal alerts before diagnosis.
Unknown means there is not enough evidence, not that an asset is healthy.
The rule can resolve when a bad observation becomes unknown; check actual
telemetry and missing-heartbeat independently before calling an incident
recovered. Query failures and missing cross-workspace permissions are not
healthy results. Use the local workbook if the other workspace is unavailable.

Before acceptance, run the exact deployed KQL in each workspace and the fault
drills below, then verify action-group receipt and SRE intake. Do not simulate
coverage by mutating real procurements or scheduling the existing
record-writing journey. The 24/7 contracted operations destination and named
on-call rota remain owner actions; the interim email is not proof of receipt or
round-the-clock staffing.

#### Probes

Each region's health-probe job (`HEALTH_PROBE_JOB_NAMES` output) runs every
five minutes. It probes SQL, the failover group, Key Vault and the evidence
registry, and in always-on environments `/healthz` and one read of each core
flow. Its results appear as `component.probe` and `flow.probe` dependencies
with a coded `probe.reason`. A `not-configured` outcome shows as `not-deployed` (X-Road, Fabric refresh, and the
failover group in single-region test) is ignored by the rollup. In test, the
schedule doesn't wake the app. Instead an awake replica reads its own flows
over loopback every five minutes (`HEALTH_PROBE_SELF_FLOWS=true`); while it is
asleep the flows stay unknown. To probe them once, start the job with
`HEALTH_PROBE_FLOWS=true`. A self-probe failure that is not a flow result is
logged as `health.self_probe.failed`. Self probes run only against a mock
listener: the harness (its bound port) or a mock-mode main listener. Without
one, for example Entra without `HARNESS_PORT`, they are skipped and logged as
`health.self_probe.skipped` with `reason: no-mock-listener`; the startup line
shows `self_flow_probes`. Flow reads send
`x-health-probe: read-only`. The app honours it only for the exact health-flow
reads as their fixture identities. With checkpoint storage those reads use a
snapshot and commit nothing. They are refused if the checkpoint changes during
the read. A route that would write fails the probe with 500 instead of dropping
the write. Write paths aren't probed; see the
[decision](../decisions/regional-health-model.md).

#### Drills

Test only. The operator needs rights to start the Container Apps job and to
read Log Analytics and alerts; this work grants none. The plan reads only; `--execute` runs each
drill in turn and records a JSON-lines log:

```powershell
cd procurement-system
node scripts/health-drills.mjs --subscription <subscription>                    # plan
node scripts/health-drills.mjs --subscription <subscription> --execute         # every component
node scripts/health-drills.mjs --subscription <subscription> --execute --flows # and every flow
node scripts/health-drills.mjs --subscription <subscription> --execute --entities key-vault
```

A drill passes when two faulted probe failures reach Log Analytics, the
unhealthy alert fires, and it resolves after recovery. Each drill takes about
15 to 30 minutes. A drill doesn't start while the unhealthy alert is already
firing, and the run stops at the first failure. Check human receipt of each
fired alert separately. Drills of X-Road, Fabric refresh and the single-region
failover group prove only the path from a failure to the alert.

### cost-alerts

Disabled by default (`PROCUREMENT_COST_ALERTS_MODE=disabled`) pending owner
ratification in [#192](https://github.com/JoranBergfeld/procurement-automation/issues/192);
see the [cost decision](../decisions/cost-tags-and-alerts.md). When enabled, the
daily job `job-procurement-<abbr>-cost` (or `job-c-…`) queries the environment
resource group's actual cost for the day two days back and emits a `cost.daily`
span; three severity-3 rules notify the monitoring action group:

- `cost-daily-threshold`: the day's cost exceeds `PROCUREMENT_COST_DAILY_THRESHOLD`.
- `cost-anomaly`: with at least 7 baseline days, the day exceeds both
  `PROCUREMENT_COST_ANOMALY_FLOOR` and `PROCUREMENT_COST_ANOMALY_PERCENT`% of the
  baseline mean.
- `cost-collection`: no successful collection in 26 hours, or a newer
  `cost.collection.failed` span. Inspect the job's execution logs and the span's
  `cost.error`; a missing Cost Management Reader grant returns 403.

Amounts cover only the environment resource group in the configured currency,
not Container Apps managed (`ME_*`) groups, shared resources or other
subscriptions. Cost data lags; a quiet alert is not proof of low spend. Check
Cost Management directly before acting. Thresholds are provisional.

## Regional failover verification

After an approved promotion, verify each workspace's final policy-modified
settings, local authentication, 30-day retention, component cap, local
diagnostic destination, local connection string wiring and both publisher
assignments. Execute all deployed alert and workbook queries against actual
telemetry, including cross-workspace access; `skipQueryValidation` does not
validate KQL. Confirm both workbooks show region-labelled signals and test the
single-region and idle cases.

In an owner-approved isolated environment, plan a primary-monitoring outage
and recovery without changing RBAC, tenant settings or business data. Record
the approved fault, timing and affected resources. Produce sanitized standby
telemetry and a controlled standby-local rule violation; verify its local
workspace, Fired and Resolved instances, and actual human receipt while the
primary monitoring path is unavailable. Verify SRE intake separately, including
the possibility that its primary-region host is unavailable. Restore the
primary path and verify recovery. A controlled drill job exists in both
regions only when test is explicitly deployed with standby enabled. The
default single-region test and compilation/what-if cannot satisfy this drill.
Record evidence without connection strings, notification addresses or payloads.

## Verification register

- #161 regional templates: qualification what-if completed with placeholder
  deployment inputs on 2026-12-06. ARM marked publisher and existing registry
  and vault role assignments unsupported because their IDs depend on deployment
  outputs; what-if does not establish release-identity authorization. No
  deployment, regional ingestion, cross-workspace query, alert or outage drill
  is claimed. Confirm the already-delegated Monitoring Metrics Publisher
  assignment permissions cover the new standby component before promotion.
- #161 live check (read-only, 2026-12-06 12:30–12:55Z) after promotion
  [47645052975](https://github.com/JoranBergfeld/procurement-automation/actions/runs/47645052975)
  at `c2e453d` (includes #171 and the single-region fix #184). Evidence was
  captured while follow-up promotion 47649629079 was running; nothing below
  depends on its outcome.
  - Inventory: qualification and prod-sim each have a primary (Sweden Central)
    and `-sby` (France Central) workspace, component, nine scheduled-query
    rules and workbook; test has one region and its `cross-region-failures`
    rule is disabled. Every rule scopes its own regional workspace and uses the
    environment's owner action group.
  - Both standby workspaces: 30-day retention, local auth disabled, no daily
    cap (`-1`). Both standby components: local auth disabled, 30-day retention,
    linked to the local workspace, two Monitoring Metrics Publisher assignments.
  - Every deployed #161 rule query (45 across three environments) ran through
    the Log Analytics query API against its scoped workspace without KQL,
    schema or access errors. Only test `controlled-drill` returned rows.
  - Cross-workspace access: a non-fuzzy union of `AppRequests` and
    `AppDependencies` across both workspaces succeeded from each of the four
    two-region workspaces. `cross-region-failures` itself uses
    `isfuzzy=true`, so a zero-row result alone would not prove access.
  - Regional ingestion: France Central telemetry stopped arriving in the
    primary component (qualification last 12:10:59Z, prod-sim 12:26:46Z) and
    arrives in the `-sby` component since, with requests and heartbeat
    dependencies tagged `deployment.region=francecentral`.
  - Standby `missing-heartbeat` fired on first standby deployment
    (qualification 12:07:50Z–12:28:55Z, prod-sim 12:19:51Z–12:40:55Z) in the
    standby workspace, and alert history records the owner action group
    executing on fire and resolve. This repeats the bootstrap noise noted
    below for #131.
  - Not verified: human receipt; the planned primary-monitoring outage drill
    (needs an owner-approved fault, and standby drill jobs exist only in a test
    deployed with standby enabled); workbook rendering; SRE Agent intake of
    standby alerts, because its filter matches only `alert-procurement-tst-`
    and test has no standby region.
- Shared action-group notification and the primary-hosted SRE Agent are not
  independent failover paths. Human receipt and SRE investigation during
  primary monitoring loss remain unverified; #162 owns the health model and
  replacement routing.

- Promotion [47634460350](https://github.com/JoranBergfeld/procurement-automation/actions/runs/47634460350)
  on 2026-12-06 verified provenance and SBOM for
  `sha256:efa48537a58ea6ea8eff7c0d77adbcdd9b8f19ca4ffb755827f92e9bbbffbcc4`
  from merge revision `f0b98cfe3f80d1a918317d7d2a2ed18ca2d3118f`, but stopped in
  the datastore provision phase. ARM `procurement-test/monitoring` rejected
  publisher role-assignment writes by the federated promotion identity.
  SQL datastore and DNS deployments succeeded; no Application Insights,
  scheduled-query rules or action group existed in the test resource group
  when inspected after the failure. The application provision/migration/
  journey steps were not reached. This was a partial infrastructure deployment,
  not a successful application release. The protected email secret existed,
  but the workflow exposed an empty routing value; inheritance/step resolution
  and fail-fast validation are added for the retry.
- Promotion [47635938456](https://github.com/JoranBergfeld/procurement-automation/actions/runs/47635938456)
  from merge revision `ac83802` succeeded in test, qualification and prod-sim
  after the landing-zone owner added Monitoring Metrics Publisher
  (`3913510d-42f4-4e42-8a64-420c390055eb`) to each release identity's ABAC
  role allowlist. All three environments run
  `sha256:4f7ecca79609d0ec3548cd746a19bb69f8f97783e229eb096f9a35d049d9bb72`
  (test `ca-procurement-tst-pri--0000011`, qualification `--0000007`, prod-sim
  `--0000006`). Each component has local auth disabled, 30-day retention, the
  owner action group and eight scheduled-query rules. `controlled-drill` is
  enabled only in test. `missing-heartbeat` is disabled in test (`minReplicas=0`).
- Managed-identity ingestion verified on 2026-12-06 in all three workspaces:
  `AppRequests` and `workload.heartbeat` dependencies carry the expected
  `deployment.environment`, `deployment.region` (both regions outside test)
  and release digest. The promotion journey's `/cases` requests arrived.
  Every rule's deployed query ran without KQL/schema errors in every
  environment. Only test `controlled-drill` returned rows, which confirms that
  normal rules exclude drill spans.
- Test drill `job-procurement-tst-pri-monitor-b2a4642` started 10:22:34Z and
  emitted 20 failed drill `model.dependency` spans. `controlled-drill` fired at
  10:25:50Z and resolved at 10:41:51Z. Alert history records the
  `ag-procurement-tst-zycb3j-owner` action group executing on both transitions.
  Human email receipt is not verified. A second drill,
  `job-procurement-tst-pri-monitor-4oyqwd9` (started 10:45:34Z), was run for
  the #133 SRE Agent investigation check.
- Observed noise: `missing-heartbeat` fires once on an environment's first
  monitored deployment, because no heartbeat exists before first ingestion.
  It fired in qualification from 10:24:43Z to 10:40:43Z, and in prod-sim at
  10:38:54Z while its query already returned zero rows. The later standby-region
  deployment repeated this: qualification `sby-missing-heartbeat` from 12:07:50Z
  to 12:28:55Z, and prod-sim `sby-missing-heartbeat` from 12:19:51Z to 12:40:55Z.
  Every post-deployment fire lasted 16 to 21 minutes and resolved on its own.
  This led to the 30-minute post-deployment grace (see `missing-heartbeat`).
- Live agent-to-model correlation verified on 2026-12-06: test tender campaign
  execution `job-procurement-tst-pri-tenders-gnlkjjj` (`open-two-suppliers`,
  13:04:43Z to 13:07:46Z, Succeeded) produced 12 non-drill `agent.run` spans:
  requirement-structuring 2, buyer-clarification 2, evaluation 6 and
  audit-transparency 2, all `proposed`. Each has a `model.dependency` child
  in the same operation whose `ParentId` is the run span id (12 of 12).
- Healthy and idle noise check (`npm run monitoring:noise-check`, 1-day
  look-back) on 2026-12-06, after the campaign above:
  - Test at 13:28Z: all 8 enabled live rules returned 0 rows and no live
    alert fired. Exit 0.
  - Qualification at 13:32Z: all 16 primary and standby rules returned 0 rows.
    The only fired instances in the look-back were the post-deployment
    `missing-heartbeat` fires above.
  - Prod-sim at 13:39Z: all 16 primary and standby rules returned 0 rows.
    The only fired instances in the look-back were the post-deployment
    `missing-heartbeat` fires above.
- Latency, stuck and availability twin drills, and the heartbeat grace, need
  this change merged and promoted before they can run live. Afterwards, run
  `npm run monitoring:drill -- --subscription <id> --scenario <s> --execute`
  for each scenario in test.
- Owner ratification of catalogue/destination/retention/cost, human email
  receipt and noise acceptance: pending (#192). Do not close #131 solely on
  the drills.
