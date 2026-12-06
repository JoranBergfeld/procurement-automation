# Regional monitoring assumptions

**Status:** Conditional, pending owner ratification and an approved live drill
for [#161](https://github.com/JoranBergfeld/procurement-automation/issues/161).

1. A standby-local workspace, component and alert evaluator can ingest and
   evaluate during loss of primary-region monitoring. The template isolates
   local rule queries from the other workspace, but compilation and a what-if
   are not evidence of live service availability. If false, failover loses
   alert coverage. Validation owner: procurement operations owner. Trigger:
   approved failover drill after gated promotion, including ingestion, alert
   firing and resolution.
2. The existing shared action group and primary-hosted SRE Agent are adequate
   interim routing for regional alerts. Their availability in a primary-region
   failure is not established, and the SRE Agent is itself in the primary
   region. If false, alerts may fire without reaching a human or investigation
   agent. Validation owner: procurement operations owner. Trigger: the failover
   drill and the routing/health-model work in
   [#162](https://github.com/JoranBergfeld/procurement-automation/issues/162).
3. The existing 30-day retention and 1 GB/day component cap remain suitable
   when applied independently in each deployed region. This is not a financial
   approval or legal retention determination; total usage and rule costs may
   rise. Validation owner: procurement product owner. Trigger: first regional
   usage and cost review, before non-synthetic use.

## Evidence and inference

The prior implementation uses one workspace/component and one shared action
group, with provisional thresholds. The template now declares one workspace,
component and set of local queries per region; it also declares explicitly
scoped cross-workspace queries. Microsoft documents cross-resource queries with
the current scheduled-query-rules API, but this does not prove outage behavior,
permissions, ingestion or notification delivery in this tenant. The test
environment is single-region by default and cannot by itself demonstrate
standby monitoring.

Sources: [monitoring decision](../decisions/application-insights-and-alerts.md),
[runbook](../operations/application-insights.md), and
[Azure Monitor cross-workspace queries](https://learn.microsoft.com/en-us/azure/azure-monitor/logs/cross-workspace-query).
