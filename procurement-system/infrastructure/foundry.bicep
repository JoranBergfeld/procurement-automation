// Azure AI Foundry inference for government agents (decision: foundry-agent-runtime). Agents run in Container Apps
// and call this deployment for inference only; no agent state, threads or procurement content live in Foundry.
//   az deployment group create --subscription <id> --resource-group rg-procurement-foundry-synthetic \
//     --template-file infrastructure/foundry.bicep --parameters modelName=<model> modelVersion=<version> inferencePrincipals=[...]
targetScope = 'resourceGroup'

@description('EU data zone; global inference routing is out of scope for the spec.')
@allowed(['swedencentral'])
param location string = 'swedencentral'

@minLength(1)
param costCenter string = 'procurement-synthetic'
@minLength(1)
param owner string = 'JoranBergfeld'

@description('Model chosen centrally through the SDLC. A change is a new qualified release (#92), never an auto-upgrade.')
param modelName string

@description('Fixed model version. Deliberately has no default so the release must name it.')
param modelVersion string

param deploymentName string = '${modelName}-${take(uniqueString(subscription().id, resourceGroup().id), 4)}'
@description('Fresh names by default. The reviewed shared manifest pins the existing account and project.')
param accountName string = 'aif-procurement-syn-${take(uniqueString(subscription().id, resourceGroup().id), 4)}'
param projectName string = 'proj-procurement-syn-${take(uniqueString(subscription().id, resourceGroup().id), 4)}'

@description('Data-zone processing only. The label is not evidence of residency; see docs/assumptions.')
@allowed(['DataZoneStandard'])
param deploymentSku string = 'DataZoneStandard'

@description('Thousands of tokens per minute, and requests per minute. Pay-per-token; capacity is a rate limit, not a reservation. One synthetic campaign stream alone uses more than 50.')
@minValue(1)
param capacity int = 500

@description('Public endpoint with Entra-only auth for the synthetic sandbox. Private endpoint wiring is a documented gap.')
@allowed(['Enabled', 'Disabled'])
param publicNetworkAccess string = 'Enabled'

@description('Identities allowed to call inference (runtime identities, or a named developer for the opt-in live test).')
param inferencePrincipals { principalId: string, principalType: ('ServicePrincipal' | 'User' | 'Group') }[] = []

var cognitiveServicesOpenAiUser = '5e0bd9bd-7b93-4f28-af87-19fc36ad61bd'
var tags = {
  'cost-center': costCenter
  owner: owner
  'data-classification': 'synthetic-only'
  'not-production': 'true'
}

resource account 'Microsoft.CognitiveServices/accounts@2025-06-01' = {
  name: accountName
  location: location
  kind: 'AIServices'
  sku: { name: 'S0' }
  identity: { type: 'SystemAssigned' }
  tags: tags
  properties: {
    customSubDomainName: accountName
    allowProjectManagement: true
    disableLocalAuth: true
    publicNetworkAccess: publicNetworkAccess
    networkAcls: { defaultAction: 'Allow' }
  }
}

resource project 'Microsoft.CognitiveServices/accounts/projects@2025-06-01' = {
  parent: account
  name: projectName
  location: location
  identity: { type: 'SystemAssigned' }
  tags: tags
  properties: {
    displayName: 'Procurement agents (synthetic)'
    description: 'Inference for government procurement agents. Synthetic data only.'
  }
}

resource deployment 'Microsoft.CognitiveServices/accounts/deployments@2025-06-01' = {
  parent: account
  // The account accepts one child operation at a time.
  dependsOn: [project]
  name: deploymentName
  tags: tags
  sku: { name: deploymentSku, capacity: capacity }
  properties: {
    model: { format: 'OpenAI', name: modelName, version: modelVersion }
    versionUpgradeOption: 'NoAutoUpgrade'
    raiPolicyName: 'Microsoft.DefaultV2'
  }
}

resource inferenceAccess 'Microsoft.Authorization/roleAssignments@2022-04-01' = [
  for principal in inferencePrincipals: {
    scope: account
    name: guid(account.id, principal.principalId, cognitiveServicesOpenAiUser)
    properties: {
      principalId: principal.principalId
      principalType: principal.principalType
      roleDefinitionId: subscriptionResourceId('Microsoft.Authorization/roleDefinitions', cognitiveServicesOpenAiUser)
    }
  }
]

output accountName string = account.name
output projectName string = project.name
output openAiEndpoint string = 'https://${accountName}.openai.azure.com/'
output projectEndpoint string = 'https://${accountName}.services.ai.azure.com/api/projects/${project.name}'
output modelDeployment string = deployment.name
output modelName string = modelName
output modelVersion string = modelVersion
