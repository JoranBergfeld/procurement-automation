// Managed by the shared-resource path of the attested promotion workflow.
// Decision #43: a single Premium registry, admin user and anonymous pull disabled, deploy by digest only.
targetScope = 'resourceGroup'

param location string = 'swedencentral'

@minLength(1)
param costCenter string = 'procurement-synthetic'
@minLength(1)
param owner string = 'JoranBergfeld'

@description('Principal IDs (e.g. each environment\'s deployment identity) allowed to re-grant only AcrPull on this registry.')
param pullDelegatePrincipalIds string[] = []

var acrPull = '7f951dda-4ed3-4680-a7ca-43fe172d538d'
var rbacAdministrator = 'f58310d9-a9f6-439a-9e8d-f62e7b41a168'

@description('Fresh default; shared-resources.json explicitly pins the adopted registry for existing promotions.')
param registryName string = 'crprocurementsyn${take(uniqueString(subscription().id, resourceGroup().id), 4)}'

module registry 'br/public:avm/res/container-registry/registry:0.13.3' = {
  name: 'acr'
  params: {
    name: registryName
    location: location
    acrSku: 'Premium'
    acrAdminUserEnabled: false
    anonymousPullEnabled: false
    roleAssignmentMode: 'LegacyRegistryPermissions'
    // Decision: authenticated (Entra/RBAC-only) public endpoint. ARM rejects disabled exports while public
    // network access is enabled, and AVM defaults exports to disabled, so all three are set explicitly.
    // Exports remain gated by RBAC; a Deny default with no IP rules would block every push and pull.
    publicNetworkAccess: 'Enabled'
    networkRuleSetDefaultAction: 'Allow'
    exportPolicyStatus: 'enabled'
    tags: {
      'cost-center': costCenter
      owner: owner
      'data-classification': 'synthetic-only'
      'not-production': 'true'
    }
  }
}

resource registryResource 'Microsoft.ContainerRegistry/registries@2023-07-01' existing = {
  name: registryName
  dependsOn: [registry]
}

resource pullDelegation 'Microsoft.Authorization/roleAssignments@2022-04-01' = [
  for principalId in pullDelegatePrincipalIds: {
    scope: registryResource
    name: guid(registryResource.id, principalId, rbacAdministrator)
    properties: {
      principalId: principalId
      principalType: 'ServicePrincipal'
      roleDefinitionId: subscriptionResourceId('Microsoft.Authorization/roleDefinitions', rbacAdministrator)
      conditionVersion: '2.0'
      condition: '((!(ActionMatches{\'Microsoft.Authorization/roleAssignments/write\'})) OR (@Request[Microsoft.Authorization/roleAssignments:RoleDefinitionId] ForAnyOfAnyValues:GuidEquals {${acrPull}})) AND ((!(ActionMatches{\'Microsoft.Authorization/roleAssignments/delete\'})) OR (@Resource[Microsoft.Authorization/roleAssignments:RoleDefinitionId] ForAnyOfAnyValues:GuidEquals {${acrPull}}))'
    }
  }
]

output registryResourceId string = registry.outputs.resourceId
output loginServer string = registry.outputs.loginServer
