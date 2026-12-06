targetScope = 'resourceGroup'

param location string = 'swedencentral'
param secondaryLocation string = 'westeurope'
param deploySecondary bool = true
@minLength(36)
@maxLength(36)
param sqlAdminGroupId string
@minLength(1)
param sqlAdminGroupName string
@minLength(1)
param costCenter string = 'procurement-synthetic'
@minLength(1)
param owner string = 'JoranBergfeld'

var locations = deploySecondary ? [location, secondaryLocation] : [location]
var adoptionInventory = loadJsonContent('resource-adoptions.json')
var adoptionKey = '${toLower(subscription().subscriptionId)}/${toLower(resourceGroup().name)}'
var adoption = adoptionInventory.validation[?adoptionKey] ?? {}
var suffix = take(uniqueString(subscription().id, resourceGroup().id), 4)
var tags = { 'cost-center': costCenter, owner: owner, 'data-classification': 'synthetic-only', 'not-production': 'true', purpose: 'datastore-validation' }

resource identities 'Microsoft.ManagedIdentity/userAssignedIdentities@2023-01-31' = [for role in ['runtime', 'migration', 'bootstrap']: {
  name: 'id-procurement-datastore-${role}${empty(adoption) ? '-${suffix}' : ''}'
  location: location
  tags: tags
}]

resource vnets 'Microsoft.Network/virtualNetworks@2024-05-01' = [for (region, i) in locations: {
  name: 'vnet-procurement-datastore-${i}${empty(adoption) ? '-${suffix}' : ''}'
  location: region
  tags: tags
  properties: {
    addressSpace: { addressPrefixes: ['10.${80 + i}.0.0/16'] }
    subnets: [
      { name: 'private-endpoints', properties: { addressPrefix: '10.${80 + i}.0.0/24', privateEndpointNetworkPolicies: 'Disabled' } }
      {
        name: 'runner'
        properties: {
          addressPrefix: '10.${80 + i}.1.0/24'
          delegations: [{ name: 'aci', properties: { serviceName: 'Microsoft.ContainerInstance/containerGroups' } }]
        }
      }
    ]
  }
}]
resource peerings 'Microsoft.Network/virtualNetworks/virtualNetworkPeerings@2024-05-01' = [for (region, i) in locations: if (deploySecondary) {
  name: '${vnets[i].name}/sql-peer'
  properties: {
    allowVirtualNetworkAccess: true
    allowForwardedTraffic: false
    allowGatewayTransit: false
    useRemoteGateways: false
    remoteVirtualNetwork: { id: vnets[1 - i].id }
  }
  dependsOn: [vnets]
}]

module datastore 'modules/datastore.bicep' = {
  name: 'durable-datastore'
  params: {
    locations: locations
    namePrefix: 'sql-procurement-durable'
    serverNameOverrides: empty(adoption) ? [] : take(adoption.serverNames, length(locations))
    failoverGroupNameOverride: empty(adoption) ? '' : adoption.failoverGroupName
    privateEndpointSubnetIds: [for (region, i) in locations: '${vnets[i].id}/subnets/private-endpoints']
    virtualNetworkIds: [for (region, i) in locations: vnets[i].id]
    administratorPrincipalId: sqlAdminGroupId
    administratorLogin: sqlAdminGroupName
    tags: tags
  }
}

output primaryServer string = datastore.outputs.primaryServer
output secondaryServer string = datastore.outputs.secondaryServer
output server string = datastore.outputs.server
output database string = datastore.outputs.database
output geoPartners string = datastore.outputs.geoPartners
output identityIds array = [for (region, i) in ['runtime', 'migration', 'bootstrap']: {
  role: region
  id: identities[i].id
  principal: identities[i].properties.principalId
  client: identities[i].properties.clientId
}]
output runnerSubnet string = '${vnets[0].id}/subnets/runner'
