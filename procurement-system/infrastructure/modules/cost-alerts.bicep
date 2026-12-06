targetScope = 'resourceGroup'

// Gated daily infrastructure-cost alerts (#156). Cost Management anomaly alerts notify only by email and budgets are excluded,
// so a scheduled job publishes this resource group's daily cost to Application Insights and log alerts route it to the action group.
param location string
param environmentName string
param environmentResourceId string
param imageReference string
param registryLoginServer string
param agentVersion string
param costIdentityId string
param costPrincipalId string
param costClientId string
param applicationInsightsId string
param applicationInsightsConnectionString string
param workspaceId string
param actionGroupId string
param jobName string
param namePrefix string
param currency string
param dailyThreshold int
param anomalyPercent int
param anomalyFloor int
param tags object

var costReader = '72fafb9e-0641-4937-9268-a91bfd8191a3'
var metricsPublisher = '3913510d-42f4-4e42-8a64-420c390055eb'

// The release identity's delegation must allow Cost Management Reader before this deploys (owner action; see docs/decisions/cost-tags-and-alerts.md).
resource costReading 'Microsoft.Authorization/roleAssignments@2022-04-01' = {
  name: guid(resourceGroup().id, costPrincipalId, costReader)
  properties: {
    principalId: costPrincipalId
    principalType: 'ServicePrincipal'
    roleDefinitionId: subscriptionResourceId('Microsoft.Authorization/roleDefinitions', costReader)
  }
}

resource insights 'Microsoft.Insights/components@2020-02-02' existing = {
  name: last(split(applicationInsightsId, '/'))
}

resource publishing 'Microsoft.Authorization/roleAssignments@2022-04-01' = {
  name: guid(insights.id, costPrincipalId, metricsPublisher)
  scope: insights
  properties: {
    principalId: costPrincipalId
    principalType: 'ServicePrincipal'
    roleDefinitionId: subscriptionResourceId('Microsoft.Authorization/roleDefinitions', metricsPublisher)
  }
}

module collector 'br/public:avm/res/app/job:0.7.2' = {
  name: 'cost-collector'
  dependsOn: [costReading, publishing]
  params: {
    name: jobName
    location: location
    tags: tags
    environmentResourceId: environmentResourceId
    workloadProfileName: 'Consumption'
    triggerType: 'Schedule'
    // Cost records lag usage; the job evaluates the day two days back once a day.
    scheduleTriggerConfig: { cronExpression: '30 6 * * *', parallelism: 1, replicaCompletionCount: 1 }
    replicaTimeout: 600
    replicaRetryLimit: 1
    managedIdentities: { userAssignedResourceIds: [costIdentityId] }
    registries: [{ server: registryLoginServer, identity: costIdentityId }]
    containers: [{
      name: 'cost-collector'
      image: imageReference
      command: ['node', 'src/monitoring/cost-check.ts']
      resources: { cpu: '0.25', memory: '0.5Gi' }
      env: [
        { name: 'DEPLOYMENT_ENVIRONMENT', value: environmentName }
        { name: 'DEPLOYMENT_REGION', value: location }
        { name: 'RELEASE_IMAGE', value: imageReference }
        { name: 'AGENT_VERSION', value: agentVersion }
        { name: 'AZURE_CLIENT_ID', value: costClientId }
        { name: 'APPLICATIONINSIGHTS_CONNECTION_STRING', value: applicationInsightsConnectionString }
        { name: 'COST_SCOPE', value: resourceGroup().id }
        { name: 'COST_CURRENCY', value: currency }
        { name: 'COST_LOOKBACK_DAYS', value: '14' }
      ]
    }]
  }
}

var latest = '''
| where Name == "cost.daily" and tostring(Properties["cost.currency"]) == "__CURRENCY__"
| summarize arg_max(TimeGenerated, Properties)
| extend amount=todouble(Properties["cost.amount"]), baseline=todouble(Properties["cost.baseline"]), baselineDays=toint(Properties["cost.baseline_days"])
'''
var scope = 'AppDependencies\n| where _ResourceId =~ "${applicationInsightsId}"\n| where tostring(Properties["deployment.environment"]) == "${environmentName}"\n'
var rules = [
  {
    id: 'cost-daily-threshold'
    description: 'Latest daily cost of this resource group exceeds ${dailyThreshold} ${currency}.'
    query: concat(scope, replace(latest, '__CURRENCY__', currency), '| where amount > ${dailyThreshold}\n')
  }
  {
    id: 'cost-anomaly'
    description: 'Latest daily cost exceeds ${anomalyPercent}% of the preceding mean and ${anomalyFloor} ${currency}, with at least 7 baseline days.'
    query: concat(scope, replace(latest, '__CURRENCY__', currency), '| where baselineDays >= 7 and amount > ${anomalyFloor} and amount * 100 > baseline * ${anomalyPercent}\n')
  }
  {
    id: 'cost-collection'
    description: 'No successful ${currency} cost collection in the last 26 hours, or the latest run failed. Cost alerts are blind until this clears.'
    query: concat(scope, '| where TimeGenerated > ago(26h)\n| summarize lastSuccess=maxif(TimeGenerated, Name == "cost.daily" and tostring(Properties["cost.currency"]) == "${currency}"), lastFailure=maxif(TimeGenerated, Name == "cost.collection.failed")\n| where isnull(lastSuccess) or lastFailure > lastSuccess\n')
  }
]

resource alerts 'Microsoft.Insights/scheduledQueryRules@2023-12-01' = [for rule in rules: {
  name: 'alert-${namePrefix}-${rule.id}'
  location: location
  tags: union(tags, { signal: rule.id, thresholds: 'provisional' })
  properties: {
    displayName: '${environmentName}: ${rule.id}'
    description: '${rule.description} Provisional, pending owner ratification (#192). Runbook: https://github.com/JoranBergfeld/procurement-automation/blob/main/docs/operations/application-insights.md#cost-alerts'
    enabled: true
    severity: 3
    scopes: [workspaceId]
    evaluationFrequency: 'PT1H'
    windowSize: 'P2D'
    autoMitigate: true
    // The first deployment precedes the cost signals. Validate the queries against live data after enabling.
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

output jobName string = collector.outputs.name
output alertResourceIds string[] = [for (rule, i) in rules: alerts[i].id]
