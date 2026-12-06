// Azure SRE Agent for governed incident investigation and GitHub issue reporting (issue #133).
// Interim hosting in the Sandbox subscription; see docs/decisions/sre-agent-incident-reporting.md.
// Run by a human with Owner (or Contributor + User Access Administrator) rights:
//   az deployment sub create --subscription <id> --location swedencentral \
//     --template-file infrastructure/sre-agent.bicep --parameters infrastructure/sre-agent.parameters.json
// Then apply the data-plane configuration with infrastructure/sre-agent/apply-config.ps1.
targetScope = 'subscription'

param location string = 'swedencentral'
@description('Set in sre-agent.parameters.json, the single home of the agent name.')
param resourceGroupName string
@description('Set in sre-agent.parameters.json, the single home of the agent name.')
param agentName string

@minLength(1)
param costCenter string = 'procurement-synthetic'
@minLength(1)
param owner string = 'JoranBergfeld'

@description('Resource groups the agent may read. It gets Reader, Monitoring Reader and Log Analytics Reader on each, nothing else.')
param monitoredResourceGroups string[]

@description('Object IDs of users who administer the agent (SRE Agent Administrator on the agent resource only).')
param administratorObjectIds string[] = []

var tags = {
  'cost-center': costCenter
  owner: owner
  'data-classification': 'synthetic-only'
  'not-production': 'true'
  workload: 'procurement-sre-agent'
}

resource rg 'Microsoft.Resources/resourceGroups@2024-03-01' = {
  name: resourceGroupName
  location: location
  tags: tags
}

module identity 'modules/sre-agent-identity.bicep' = {
  name: 'sre-agent-identity'
  scope: rg
  params: {
    location: location
    agentName: agentName
    tags: tags
  }
}

// Read access must exist before the agent builds its knowledge graph.
module uamiReader 'modules/sre-agent-reader.bicep' = [
  for (name, i) in monitoredResourceGroups: {
    name: 'sre-agent-uami-reader-${i}'
    scope: resourceGroup(name)
    params: {
      principalId: identity.outputs.principalId
    }
  }
]

module agent 'modules/sre-agent.bicep' = {
  name: 'sre-agent'
  scope: rg
  params: {
    location: location
    agentName: agentName
    identityId: identity.outputs.identityId
    monitoredResourceGroupIds: [for name in monitoredResourceGroups: subscriptionResourceId('Microsoft.Resources/resourceGroups', name)]
    administratorObjectIds: administratorObjectIds
    tags: tags
  }
  dependsOn: [uamiReader]
}

// The system-assigned identity runs connector queries (Application Insights, Log Analytics).
module samiReader 'modules/sre-agent-reader.bicep' = [
  for (name, i) in monitoredResourceGroups: {
    name: 'sre-agent-sami-reader-${i}'
    scope: resourceGroup(name)
    params: {
      principalId: agent.outputs.systemPrincipalId
    }
  }
]

output resourceGroupName string = rg.name
output agentId string = agent.outputs.agentId
output agentEndpoint string = agent.outputs.agentEndpoint
output identityPrincipalId string = identity.outputs.principalId
output systemPrincipalId string = agent.outputs.systemPrincipalId
