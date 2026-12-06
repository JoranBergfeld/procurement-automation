targetScope = 'resourceGroup'

// Identities are created before the registry grants and the apps/jobs, so AcrPull exists before the first image pull.
param environmentName string
param location string
param githubRepository string
param resourceNames object
param costCollection bool = false
param tags object

var oidcSubject = 'repo:${githubRepository}:environment:${environmentName}'

// Role definitions granted by this module.
var contributor = 'b24988ac-6180-42a0-ab88-20f7382dd24c'
var rbacAdministrator = 'f58310d9-a9f6-439a-9e8d-f62e7b41a168'
var keyVaultSecretsUser = '4633458b-17de-408a-b874-0445c86b69e6'
var acrPull = '7f951dda-4ed3-4680-a7ca-43fe172d538d'

module runtimeIdentity 'br/public:avm/res/managed-identity/user-assigned-identity:0.6.0' = {
  name: 'id-runtime'
  params: { name: resourceNames.runtime, location: location, tags: tags }
}

// SQL bootstrap grants only the procurement schema's DDL and migration ledger access.
module migrationIdentity 'br/public:avm/res/managed-identity/user-assigned-identity:0.6.0' = {
  name: 'id-migration'
  params: { name: resourceNames.migration, location: location, tags: tags }
}

module journeyIdentity 'br/public:avm/res/managed-identity/user-assigned-identity:0.6.0' = {
  name: 'id-journey'
  params: { name: resourceNames.journey, location: location, tags: tags }
}

// Reads this resource group's cost only; exists only while the gated cost alerts are enabled.
module costIdentity 'br/public:avm/res/managed-identity/user-assigned-identity:0.6.0' = if (costCollection) {
  name: 'id-cost'
  params: { name: resourceNames.cost, location: location, tags: tags }
}

module deploymentIdentity 'br/public:avm/res/managed-identity/user-assigned-identity:0.6.0' = {
  name: 'id-deployment'
  params: {
    name: resourceNames.deployment
    location: location
    tags: tags
    federatedIdentityCredentials: [
      {
        name: 'github-environment-${environmentName}'
        issuer: 'https://token.actions.githubusercontent.com'
        subject: oidcSubject
        audiences: ['api://AzureADTokenExchange']
      }
    ]
  }
}

resource deploymentContributor 'Microsoft.Authorization/roleAssignments@2022-04-01' = {
  name: guid(resourceGroup().id, 'deployment', contributor)
  properties: {
    principalId: deploymentIdentity.outputs.principalId
    principalType: 'ServicePrincipal'
    roleDefinitionId: subscriptionResourceId('Microsoft.Authorization/roleDefinitions', contributor)
  }
}

// The deployment identity may only (re)assign the two roles this template grants.
resource deploymentRoleDelegation 'Microsoft.Authorization/roleAssignments@2022-04-01' = {
  name: guid(resourceGroup().id, 'deployment', rbacAdministrator)
  properties: {
    principalId: deploymentIdentity.outputs.principalId
    principalType: 'ServicePrincipal'
    roleDefinitionId: subscriptionResourceId('Microsoft.Authorization/roleDefinitions', rbacAdministrator)
    conditionVersion: '2.0'
    condition: '((!(ActionMatches{\'Microsoft.Authorization/roleAssignments/write\'})) OR (@Request[Microsoft.Authorization/roleAssignments:RoleDefinitionId] ForAnyOfAnyValues:GuidEquals {${keyVaultSecretsUser}, ${acrPull}})) AND ((!(ActionMatches{\'Microsoft.Authorization/roleAssignments/delete\'})) OR (@Resource[Microsoft.Authorization/roleAssignments:RoleDefinitionId] ForAnyOfAnyValues:GuidEquals {${keyVaultSecretsUser}, ${acrPull}}))'
  }
}

output runtimeIdentityId string = runtimeIdentity.outputs.resourceId
output runtimePrincipalId string = runtimeIdentity.outputs.principalId
output journeyIdentityId string = journeyIdentity.outputs.resourceId
output journeyPrincipalId string = journeyIdentity.outputs.principalId
output journeyClientId string = journeyIdentity.outputs.clientId
output deploymentPrincipalId string = deploymentIdentity.outputs.principalId
output deploymentClientId string = deploymentIdentity.outputs.clientId
output oidcSubject string = oidcSubject
output runtimeClientId string = runtimeIdentity.outputs.clientId
output migrationIdentityId string = migrationIdentity.outputs.resourceId
output migrationPrincipalId string = migrationIdentity.outputs.principalId
output migrationClientId string = migrationIdentity.outputs.clientId
output deploymentIdentityId string = deploymentIdentity.outputs.resourceId
output costIdentityId string = costCollection ? costIdentity!.outputs.resourceId : ''
output costPrincipalId string = costCollection ? costIdentity!.outputs.principalId : ''
output costClientId string = costCollection ? costIdentity!.outputs.clientId : ''
