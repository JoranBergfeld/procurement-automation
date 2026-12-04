targetScope = 'resourceGroup'

param environmentName string
param locations string[]
param imageReference string
param registryLoginServer string
param agentVersion string
param githubRepository string
param minReplicas int
@secure()
param syntheticAccessKey string
param tags object

var abbreviation = { test: 'tst', qualification: 'qual', 'prod-sim': 'psim' }[environmentName]
var suffix = take(uniqueString(resourceGroup().id), 6)
var oidcSubject = 'repo:${githubRepository}:environment:${environmentName}'

// Role definitions granted by this module.
var contributor = 'b24988ac-6180-42a0-ab88-20f7382dd24c'
var rbacAdministrator = 'f58310d9-a9f6-439a-9e8d-f62e7b41a168'
var keyVaultSecretsUser = '4633458b-17de-408a-b874-0445c86b69e6'
var acrPull = '7f951dda-4ed3-4680-a7ca-43fe172d538d'

module runtimeIdentity 'br/public:avm/res/managed-identity/user-assigned-identity:0.6.0' = {
  name: 'id-runtime'
  params: { name: 'id-procurement-${abbreviation}-runtime', location: locations[0], tags: tags }
}

// Holds no data-plane rights: no durable datastore is deployed yet, so schema-change-only scope cannot be granted.
module migrationIdentity 'br/public:avm/res/managed-identity/user-assigned-identity:0.6.0' = {
  name: 'id-migration'
  params: { name: 'id-procurement-${abbreviation}-migration', location: locations[0], tags: tags }
}

module journeyIdentity 'br/public:avm/res/managed-identity/user-assigned-identity:0.6.0' = {
  name: 'id-journey'
  params: { name: 'id-procurement-${abbreviation}-journey', location: locations[0], tags: tags }
}

module deploymentIdentity 'br/public:avm/res/managed-identity/user-assigned-identity:0.6.0' = {
  name: 'id-deployment'
  params: {
    name: 'id-procurement-${abbreviation}-deployment'
    location: locations[0]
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

module workspace 'br/public:avm/res/operational-insights/workspace:0.16.2' = {
  name: 'log'
  params: {
    name: 'log-procurement-${abbreviation}-${suffix}'
    location: locations[0]
    tags: tags
    dataRetention: 30
  }
}

module networks 'br/public:avm/res/network/virtual-network:0.10.2' = [
  for (location, i) in locations: {
    name: 'vnet-${location}'
    params: {
      name: 'vnet-procurement-${abbreviation}-${location}'
      location: location
      tags: tags
      addressPrefixes: ['10.${40 + i}.0.0/16']
      subnets: [
        { name: 'container-apps', addressPrefix: '10.${40 + i}.0.0/23', delegation: 'Microsoft.App/environments' }
        { name: 'private-endpoints', addressPrefix: '10.${40 + i}.2.0/27' }
      ]
    }
  }
]

module vaultDns 'br/public:avm/res/network/private-dns-zone:0.8.1' = {
  name: 'dns-vault'
  params: {
    name: 'privatelink.vaultcore.azure.net'
    tags: tags
    virtualNetworkLinks: [
      for (location, i) in locations: { virtualNetworkResourceId: networks[i].outputs.resourceId, registrationEnabled: false }
    ]
  }
}

module regions 'region.bicep' = [
  for (location, i) in locations: {
    name: 'region-${location}'
    params: {
      location: location
      role: i == 0 ? 'primary' : 'warm-standby'
      environmentName: environmentName
      namePrefix: 'procurement-${abbreviation}-${i == 0 ? 'pri' : 'sby'}'
      vaultName: 'kvproc${abbreviation}${i == 0 ? 'pri' : 'sby'}${suffix}'
      containerAppsSubnetId: networks[i].outputs.subnetResourceIds[0]
      privateEndpointSubnetId: networks[i].outputs.subnetResourceIds[1]
      vaultDnsZoneId: vaultDns.outputs.resourceId
      workspaceId: workspace.outputs.resourceId
      runtimeIdentityId: runtimeIdentity.outputs.resourceId
      runtimePrincipalId: runtimeIdentity.outputs.principalId
      journeyIdentityId: journeyIdentity.outputs.resourceId
      journeyPrincipalId: journeyIdentity.outputs.principalId
      imageReference: imageReference
      registryLoginServer: registryLoginServer
      agentVersion: agentVersion
      minReplicas: minReplicas
      syntheticAccessKey: syntheticAccessKey
      tags: tags
    }
  }
]

output runtimePrincipalId string = runtimeIdentity.outputs.principalId
output journeyPrincipalId string = journeyIdentity.outputs.principalId
output deploymentPrincipalId string = deploymentIdentity.outputs.principalId
output deploymentClientId string = deploymentIdentity.outputs.clientId
output oidcSubject string = oidcSubject
output appNames string[] = [for (location, i) in locations: regions[i].outputs.appName]
output journeyJobNames string[] = [for (location, i) in locations: regions[i].outputs.journeyJobName]
