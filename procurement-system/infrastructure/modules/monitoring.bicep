targetScope = 'resourceGroup'

param location string
param environmentName string
param namePrefix string
param nameSuffix string = ''
param workspaceId string
param otherWorkspaceIds string[]
param allWorkspaceIds string[]
param allLocations string[]
param allInsightsIds string[]
param publisherPrincipalIds string[]
param alwaysOnRegions string[]
param actionGroupId string
param primary bool
param tags object
// utcNow() is only permitted as a parameter default. It moves the heartbeat grace window on every deployment.
param deployedAt string = utcNow('o')

resource insights 'Microsoft.Insights/components@2020-02-02' = {
  name: 'ai-${namePrefix}${empty(nameSuffix) ? '' : '-${nameSuffix}'}'
  location: location
  kind: 'web'
  tags: tags
  properties: {
    Application_Type: 'web'
    WorkspaceResourceId: workspaceId
    IngestionMode: 'LogAnalytics'
    DisableLocalAuth: true
    // Sanitized telemetry, Entra-authenticated HTTPS only. AMPLS is not an approved platform prerequisite today.
    publicNetworkAccessForIngestion: 'Enabled'
    publicNetworkAccessForQuery: 'Enabled'
    RetentionInDays: 30
  }
}

resource cap 'Microsoft.Insights/components/CurrentBillingFeatures@2015-05-01' = {
  parent: insights
  name: 'CurrentBillingFeatures'
  properties: {
    CurrentBillingFeatures: ['Basic']
    DataVolumeCap: { Cap: 1, StopSendNotificationWhenHitCap: false }
  }
}

// Application Insights creates this rule itself, untagged and routed to a subscription-wide smart detection group.
// Declaring it under the same name adopts it so it carries the cost allocation tags and pages the environment's group (#156).
resource failureAnomalies 'Microsoft.AlertsManagement/smartDetectorAlertRules@2021-04-01' = {
  name: 'Failure Anomalies - ${insights.name}'
  location: 'global'
  tags: tags
  properties: {
    description: 'Failure Anomalies notifies you of an unusual rise in the rate of failed HTTP requests or dependency calls.'
    state: 'Enabled'
    severity: 'Sev3'
    frequency: 'PT1M'
    detector: { id: 'FailureAnomaliesDetector' }
    scope: [insights.id]
    actionGroups: { groupIds: [actionGroupId] }
  }
}

var publisherRoleId = subscriptionResourceId('Microsoft.Authorization/roleDefinitions', '3913510d-42f4-4e42-8a64-420c390055eb')
resource publishers 'Microsoft.Authorization/roleAssignments@2022-04-01' = [for principal in publisherPrincipalIds: {
  name: guid(insights.id, principal, publisherRoleId)
  scope: insights
  properties: { principalId: principal, principalType: 'ServicePrincipal', roleDefinitionId: publisherRoleId }
}]

var scopeFilter = '| where _ResourceId =~ "${insights.id}"\n| where tostring(Properties["deployment.environment"]) == "${environmentName}"\n'
var liveFilter = concat(scopeFilter, '| where tostring(Properties["monitoring.drill"]) != "true"\n')
// Test-only drill twins evaluate the same rule body over drill-marked telemetry only, so a drill proves the live
// rule's logic without ever paging through it.
var drillFilter = concat(scopeFilter, '| where tostring(Properties["monitoring.drill"]) == "true"\n')
var agentLatencyBody = '''
| where Name == "agent.run"
| where tostring(Properties["agent.outcome"]) in ("proposed", "failed")
| summarize completed=count(), p95=percentile(todouble(Properties["agent.duration_ms"]), 95) by agent=tostring(Properties["agent.id"])
| where completed >= 20 and p95 > 60000
'''
var agentStuckBody = '''
| where Name in ("agent.started", "agent.run")
| summarize started=minif(TimeGenerated, Name == "agent.started"), ended=countif(Name == "agent.run"), timeout=max(tolong(Properties["execution.timeout_ms"])) by OperationId, run=tostring(Properties["run.id"]);
runs
| where ended == 0 and isnotnull(started) and now() - started > timeout * 1ms
'''
var dependencyFailuresBody = '''
| where Name == "model.dependency"
| where tostring(Properties["dependency.outcome"]) != "refused"
| summarize completed=count(), failed=countif(tostring(Properties["dependency.outcome"]) == "failed")
| where completed >= 20 and 100.0 * failed / completed > 10
'''
var requestFailuresBody = '''
| where Name !endswith "/healthz"
| summarize completed=count(), failed=countif(tostring(Properties["request.outcome"]) == "failed")
| where completed >= 20 and 100.0 * failed / completed > 10
'''
// A redeployment replaces the always-on replica; its heartbeat gap is expected, not an outage.
var heartbeatGraceMinutes = 30
var crossDependencies = concat('union isfuzzy=true AppDependencies', join(map(otherWorkspaceIds, id => ', workspace("${id}").AppDependencies'), ''), '\n')
var crossFilter = concat('| where _ResourceId in~ (', join(map(allInsightsIds, id => '"${id}"'), ','), ')\n| where tostring(Properties["deployment.environment"]) == "${environmentName}"\n')
var healthTemplate = loadTextContent('health-model.kql')
var localHealth = replace(replace(replace(replace(replace(replace(replace(healthTemplate,
  '__REQUESTS__', 'AppRequests'), '__DEPENDENCIES__', 'AppDependencies'),
  '__INSIGHTS__', insights.id), '__ENVIRONMENT__', environmentName), '__REGION__', location),
  '__HEARTBEAT_EXPECTED__', empty(alwaysOnRegions) ? 'false' : 'true'), '\r\n', '\n')
var catalogue = [
  {
    id: 'agent-failures'
    severity: 2
    window: 'PT5M'
    enabled: true
    query: concat('AppDependencies\n', liveFilter, '''
| where Name == "agent.run"
| where tostring(Properties["agent.outcome"]) in ("proposed", "failed")
| summarize completed=count(), failed=countif(tostring(Properties["agent.outcome"]) == "failed")
| where completed >= 20 and 100.0 * failed / completed > 10
''')
  }
  {
    id: 'agent-latency'
    severity: 3
    window: 'PT10M'
    enabled: true
    query: concat('AppDependencies\n', liveFilter, agentLatencyBody)
  }
  {
    id: 'agent-stuck'
    severity: 2
    window: 'P1D'
    enabled: true
    query: concat('let runs = AppDependencies\n', liveFilter, agentStuckBody)
  }
  {
    id: 'dependency-failures'
    severity: 2
    window: 'PT5M'
    enabled: true
    query: concat('AppDependencies\n', liveFilter, dependencyFailuresBody)
  }
  {
    id: 'request-failures'
    severity: 2
    window: 'PT5M'
    enabled: true
    query: concat('AppRequests\n', liveFilter, requestFailuresBody)
  }
  {
    id: 'missing-heartbeat'
    severity: 2
    window: 'PT30M'
    enabled: !empty(alwaysOnRegions)
    query: concat('let expected = datatable(region:string) [${join(map(alwaysOnRegions, region => '"${region}"'), ',')}];\nlet seen = AppDependencies\n', liveFilter, '''
| where Name == "workload.heartbeat"
| summarize lastSeen=max(TimeGenerated) by region=tostring(Properties["deployment.region"]);
expected
| join kind=leftouter seen on region
| where isnull(lastSeen) or lastSeen < ago(10m)
''', '| where now() > datetime(${deployedAt}) + ${heartbeatGraceMinutes}m\n')
  }
  {
    id: 'ingestion-budget'
    severity: 3
    window: 'P1D'
    enabled: true
    query: concat('union isfuzzy=true AppRequests, AppDependencies\n', scopeFilter, '''
| summarize bytes=sum(_BilledSize)
| where bytes > 800000000
''')
  }
  {
    // The dependency-failures twin; the name predates the other twins and is referenced by the SRE agent runbook.
    id: 'controlled-drill'
    severity: 4
    window: 'PT5M'
    enabled: environmentName == 'test'
    query: concat('AppDependencies\n', drillFilter, dependencyFailuresBody)
  }
  {
    id: 'controlled-drill-latency'
    severity: 4
    window: 'PT10M'
    enabled: environmentName == 'test'
    query: concat('AppDependencies\n', drillFilter, agentLatencyBody)
  }
  {
    // A shorter window than the live P1D rule so the twin auto-resolves once the abandoned run ages out.
    id: 'controlled-drill-stuck'
    severity: 4
    window: 'PT30M'
    enabled: environmentName == 'test'
    query: concat('let runs = AppDependencies\n', drillFilter, agentStuckBody)
  }
  {
    id: 'controlled-drill-availability'
    severity: 4
    window: 'PT5M'
    enabled: environmentName == 'test'
    query: concat('AppRequests\n', drillFilter, requestFailuresBody)
  }
  {
    id: 'cross-region-failures'
    severity: 2
    window: 'PT5M'
    enabled: !empty(otherWorkspaceIds)
    query: concat(crossDependencies, crossFilter, '''
| where tostring(Properties["monitoring.drill"]) != "true" and Name == "agent.run"
| where tostring(Properties["agent.outcome"]) in ("proposed", "failed")
| summarize completed=count(), failed=countif(tostring(Properties["agent.outcome"]) == "failed") by region=tostring(Properties["deployment.region"])
| where completed >= 20 and 100.0 * failed / completed > 10
| summarize affectedRegions=dcount(region)
| where affectedRegions >= 2
''')
  }
]

resource alerts 'Microsoft.Insights/scheduledQueryRules@2023-12-01' = [for rule in catalogue: {
  name: 'alert-${namePrefix}-${rule.id}${empty(nameSuffix) ? '' : '-${nameSuffix}'}'
  location: location
  tags: union(tags, { signal: rule.id, thresholds: 'provisional' })
  properties: {
    displayName: '${environmentName} ${location}: ${rule.id}'
    description: 'Owner: procurement owner. Runbook: https://github.com/JoranBergfeld/procurement-automation/blob/main/docs/operations/application-insights.md#${rule.id}. Provisional thresholds; auto-resolves when the query returns no violating rows.'
    enabled: rule.enabled
    severity: rule.severity
    scopes: [workspaceId]
    evaluationFrequency: 'PT5M'
    windowSize: rule.window
    autoMitigate: true
    // The first deployment precedes telemetry table creation. Validate the queries against live data after promotion.
    skipQueryValidation: true
    criteria: {
      allOf: [{
        query: rule.query
        timeAggregation: 'Count'
        operator: 'GreaterThan'
        threshold: 0
        failingPeriods: { numberOfEvaluationPeriods: 1, minFailingPeriodsToAlert: 1 }
      }]
    }
    actions: { actionGroups: [actionGroupId] }
  }
}]

var healthSeverities = [
  { state: 'unhealthy', severity: 2 }
  { state: 'degraded', severity: 3 }
]
resource healthAlerts 'Microsoft.Insights/scheduledQueryRules@2023-12-01' = [for rule in healthSeverities: {
  name: 'alert-${namePrefix}-health-${rule.state}${empty(nameSuffix) ? '' : '-${nameSuffix}'}'
  location: location
  tags: union(tags, { signal: 'regional-health', thresholds: 'provisional' })
  properties: {
    displayName: 'alert-${namePrefix}-health-${rule.state}'
    description: 'Regional health transition; provisional, incomplete evidence. https://github.com/JoranBergfeld/procurement-automation/blob/main/docs/operations/application-insights.md#regional-health'
    enabled: true
    severity: rule.severity
    scopes: [workspaceId]
    evaluationFrequency: 'PT5M'
    windowSize: 'PT10M'
    autoMitigate: true
    skipQueryValidation: true
    criteria: {
      allOf: [{
        query: concat(localHealth, '\n| where Type == "region" and State == "${rule.state}"')
        timeAggregation: 'Count'
        operator: 'GreaterThan'
        threshold: 0
        failingPeriods: { numberOfEvaluationPeriods: 1, minFailingPeriodsToAlert: 1 }
      }]
    }
    actions: { actionGroups: [actionGroupId] }
  }
}]

var healthWorkbookItems = [for (region, i) in allLocations: {
  type: 3
  content: {
    version: 'KqlItem/1.0'
    title: 'Health: ${region} (unknown is not healthy)'
    query: replace(replace(replace(replace(replace(replace(healthTemplate,
      '__REQUESTS__', 'workspace("${allWorkspaceIds[i]}").AppRequests'),
      '__DEPENDENCIES__', 'workspace("${allWorkspaceIds[i]}").AppDependencies'),
      '__INSIGHTS__', allInsightsIds[i]), '__ENVIRONMENT__', environmentName), '__REGION__', region),
      '__HEARTBEAT_EXPECTED__', empty(alwaysOnRegions) ? 'false' : 'true')
    queryType: 0
    resourceType: 'microsoft.operationalinsights/workspaces'
    crossComponentResources: [workspaceId]
    timeContext: { durationMs: 3600000 }
  }
}]

resource workbook 'Microsoft.Insights/workbooks@2023-06-01' = {
  name: primary ? guid(resourceGroup().id, 'procurement-operational-monitoring') : guid(resourceGroup().id, 'procurement-operational-monitoring', location)
  location: location
  kind: 'shared'
  tags: tags
  properties: {
    displayName: '${environmentName} procurement operations (${location})'
    category: 'workbook'
    sourceId: workspaceId
    serializedData: string({
      version: 'Notebook/1.0'
      items: concat([
        {
          type: 1
          content: { json: '# Procurement operational monitoring\nSanitized execution signals, not business KPIs, oracle results or proof of applied actions. Thresholds are provisional. [Runbooks](https://github.com/JoranBergfeld/procurement-automation/blob/main/docs/operations/application-insights.md).' }
        }
        {
          type: 3
          content: {
            version: 'KqlItem/1.0'
            title: 'Correlated agent runs and model dependencies'
            query: concat(crossDependencies, crossFilter, '''
| where Name in ("agent.run", "model.dependency")
| project TimeGenerated, OperationId, ParentId, Name, DurationMs, Success, Properties
| order by TimeGenerated desc
''')
            queryType: 0
            resourceType: 'microsoft.operationalinsights/workspaces'
            crossComponentResources: [workspaceId]
            timeContext: { durationMs: 3600000 }
          }
        }
      ], healthWorkbookItems)
    })
  }
}

output resourceId string = insights.id
output connectionString string = insights.properties.ConnectionString
output alertResourceIds string[] = [for (rule, i) in concat(catalogue, healthSeverities): i < length(catalogue) ? alerts[i].id : healthAlerts[i - length(catalogue)].id]
output workbookResourceId string = workbook.id
