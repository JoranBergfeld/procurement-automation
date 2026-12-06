targetScope = 'resourceGroup'

param location string
param agentName string
param identityId string
param monitoredResourceGroupIds string[]
param administratorObjectIds string[]
param tags object

var sreAgentAdministrator = 'e79298df-d852-4c6d-84f9-5d13249d1e55'

// The agent's own audit telemetry (its actions and tool calls). This is not the application's
// Application Insights from issue #131, which the agent reads through a connector.
resource workspace 'Microsoft.OperationalInsights/workspaces@2023-09-01' = {
  name: 'log-${agentName}'
  location: location
  tags: tags
  properties: {
    sku: { name: 'PerGB2018' }
    retentionInDays: 30
  }
}

resource telemetry 'Microsoft.Insights/components@2020-02-02' = {
  name: 'appi-${agentName}'
  location: location
  tags: tags
  kind: 'web'
  properties: {
    Application_Type: 'web'
    Request_Source: 'SreAgent'
    WorkspaceResourceId: workspace.id
  }
}

resource agent 'Microsoft.App/agents@2026-07-01' = {
  name: agentName
  location: location
  tags: tags
  identity: {
    type: 'SystemAssigned, UserAssigned'
    userAssignedIdentities: { '${identityId}': {} }
  }
  properties: {
    defaultModel: {
      name: 'Automatic'
      provider: 'OpenAI'
    }
    knowledgeGraphConfiguration: {
      identity: identityId
      managedResources: monitoredResourceGroupIds
    }
    // Review: every write action needs a human approval. Low: the managed identity only holds read roles.
    actionConfiguration: {
      mode: 'Review'
      accessLevel: 'Low'
      identity: identityId
    }
    logConfiguration: {
      applicationInsightsConfiguration: {
        appId: telemetry.properties.AppId
        connectionString: telemetry.properties.ConnectionString
      }
    }
    upgradeChannel: 'Stable'
    // Code execution may reach GitHub only; no other outbound hosts or package registries.
    sandboxConfiguration: {
      egress: {
        mode: 'Limited'
        allowedHosts: []
        allowedRegistries: []
        allowedCodeRepositories: ['Github']
        allowHttpMcpServerNetworkAccess: false
      }
    }
  }
}

resource administrators 'Microsoft.Authorization/roleAssignments@2022-04-01' = [
  for objectId in administratorObjectIds: {
    name: guid(agent.id, objectId, sreAgentAdministrator)
    scope: agent
    properties: {
      principalId: objectId
      principalType: 'User'
      roleDefinitionId: subscriptionResourceId('Microsoft.Authorization/roleDefinitions', sreAgentAdministrator)
    }
  }
]

output agentId string = agent.id
output agentEndpoint string = agent.properties.agentEndpoint
output systemPrincipalId string = agent.identity.principalId
