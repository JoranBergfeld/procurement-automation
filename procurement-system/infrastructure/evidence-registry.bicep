// Protected campaign evidence store, outside the promoted environments (decision: campaign-evidence-store).
// One content-addressed OCI artifact per campaign. Each environment's journey identity may push; its release
// (CI) identity may pull; the product runtime identities have no role here. A storage account cannot serve this
// purpose in the sandbox: a tenant policy forces storage public network access off, so a hosted runner could not read it.
// The shared-resource pipeline deploys the registry with environments=[]; grants remain an owner action.
targetScope = 'resourceGroup'

param location string = 'swedencentral'

@minLength(1)
param costCenter string = 'procurement-synthetic'
@minLength(1)
param owner string = 'JoranBergfeld'

@description('Basic is enough for synthetic evidence. The registry stays reachable by hosted runners and by the private jobs.')
@allowed(['Basic', 'Standard', 'Premium'])
param sku string = 'Basic'

@description('Fresh default; shared-resources.json explicitly pins the adopted evidence registry.')
param registryName string = 'crprocevid${take(uniqueString(subscription().id, resourceGroup().id), 4)}'

@description('Promoted environments whose journey identity writes evidence and whose release identity retrieves it.')
param environments string[] = ['test', 'qualification', 'prod-sim']

var abbreviation = { test: 'tst', qualification: 'qual', 'prod-sim': 'psim' }
var acrPush = '8311e382-0749-4cb8-b61a-304f252e45ec'
var acrPull = '7f951dda-4ed3-4680-a7ca-43fe172d538d'
var tags = {
  'cost-center': costCenter
  owner: owner
  'data-classification': 'synthetic-only'
  'not-production': 'true'
  purpose: 'campaign-evidence'
}

resource journeys 'Microsoft.ManagedIdentity/userAssignedIdentities@2023-01-31' existing = [for environment in environments: {
  scope: resourceGroup('rg-procurement-${environment}-synthetic')
  name: 'id-procurement-${abbreviation[environment]}-journey'
}]

resource releases 'Microsoft.ManagedIdentity/userAssignedIdentities@2023-01-31' existing = [for environment in environments: {
  scope: resourceGroup('rg-procurement-${environment}-synthetic')
  name: 'id-procurement-${environment}-release'
}]

resource registry 'Microsoft.ContainerRegistry/registries@2025-06-01-preview' = {
  name: registryName
  location: location
  tags: tags
  sku: { name: sku }
  properties: {
    adminUserEnabled: false
    anonymousPullEnabled: false
    dataEndpointEnabled: false
    publicNetworkAccess: 'Enabled'
    roleAssignmentMode: 'LegacyRegistryPermissions'
    encryption: {
      status: 'disabled'
    }
    policies: {
      azureADAuthenticationAsArmPolicy: {
        status: 'enabled'
      }
    }
  }
}

// AcrPush has no delete permission: a journey identity can add artifacts but cannot remove an existing manifest.
resource writers 'Microsoft.Authorization/roleAssignments@2022-04-01' = [for (environment, i) in environments: {
  scope: registry
  name: guid(registry.id, environment, 'journey', acrPush)
  properties: {
    principalId: journeys[i].properties.principalId
    principalType: 'ServicePrincipal'
    roleDefinitionId: subscriptionResourceId('Microsoft.Authorization/roleDefinitions', acrPush)
  }
}]

resource readers 'Microsoft.Authorization/roleAssignments@2022-04-01' = [for (environment, i) in environments: {
  scope: registry
  name: guid(registry.id, environment, 'release', acrPull)
  properties: {
    principalId: releases[i].properties.principalId
    principalType: 'ServicePrincipal'
    roleDefinitionId: subscriptionResourceId('Microsoft.Authorization/roleDefinitions', acrPull)
  }
}]

output registryName string = registry.name
output loginServer string = registry.properties.loginServer
