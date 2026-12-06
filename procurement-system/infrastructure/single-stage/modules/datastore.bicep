targetScope = 'resourceGroup'

@minLength(1)
@maxLength(2)
param locations string[]
param namePrefix string
param serverNameOverrides string[] = []
param failoverGroupNameOverride string = ''
param privateEndpointSubnetIds string[]
param virtualNetworkIds string[]
param administratorPrincipalId string
param tags object

// The standby name is region-scoped so moving the standby region never collides with a server name held elsewhere.
var suffix = take(uniqueString(subscription().id, resourceGroup().id), 4)
var serverNames = empty(serverNameOverrides) ? map(range(0, length(locations)), i => '${namePrefix}-${i == 0 ? 'pri' : 'sby'}-${suffix}') : serverNameOverrides
// ARM still resolves the inactive single-region secondary, so it must never share the primary database's ID.
var secondaryServerName = length(locations) > 1 ? serverNames[length(locations) - 1] : '${namePrefix}-sby-${suffix}'
var databaseName = 'procurement'
var failoverGroupName = empty(failoverGroupNameOverride) ? '${namePrefix}-fog-${suffix}' : failoverGroupNameOverride

// Native resources keep the Basic SKU and Entra-only administrator explicit; no SQL passwords exist.
resource servers 'Microsoft.Sql/servers@2023-08-01' = [for (location, i) in locations: {
  name: serverNames[i]
  location: location
  tags: union(tags, { 'procurement-datastore-role': i == 0 ? 'primary' : 'secondary' })
  properties: {
    version: '12.0'
    minimalTlsVersion: '1.2'
    publicNetworkAccess: 'Disabled'
    administrators: {
      administratorType: 'ActiveDirectory'
      principalType: 'Application'
      login: 'procurement-deployment-bootstrap'
      sid: administratorPrincipalId
      tenantId: tenant().tenantId
      azureADOnlyAuthentication: true
    }
  }
}]

resource primary 'Microsoft.Sql/servers/databases@2023-08-01' = {
  name: '${serverNames[0]}/${databaseName}'
  location: locations[0]
  tags: tags
  sku: { name: 'Basic', tier: 'Basic', capacity: 5 }
  properties: {
    collation: 'SQL_Latin1_General_CP1_CI_AS'
    maxSizeBytes: 2147483648
    requestedBackupStorageRedundancy: 'Local'
  }
  dependsOn: [servers[0]]
}

resource secondary 'Microsoft.Sql/servers/databases@2023-08-01' = if (length(locations) > 1) {
  name: '${secondaryServerName}/${databaseName}'
  location: locations[length(locations) - 1]
  tags: tags
  sku: { name: 'Basic', tier: 'Basic', capacity: 5 }
  properties: {
    createMode: 'Secondary'
    sourceDatabaseId: primary.id
    requestedBackupStorageRedundancy: 'Local'
  }
  dependsOn: [servers[length(locations) - 1]]
}

resource failoverGroup 'Microsoft.Sql/servers/failoverGroups@2023-08-01' = if (length(locations) > 1) {
  name: '${serverNames[0]}/${failoverGroupName}'
  tags: tags
  properties: {
    databases: [primary.id]
    partnerServers: [{ id: servers[length(locations) - 1].id }]
    readWriteEndpoint: { failoverPolicy: 'Manual' }
    readOnlyEndpoint: { failoverPolicy: 'Disabled' }
  }
  dependsOn: [secondary]
}

resource dns 'Microsoft.Network/privateDnsZones@2024-06-01' = {
  name: 'privatelink${environment().suffixes.sqlServerHostname}'
  location: 'global'
  tags: tags
}
resource links 'Microsoft.Network/privateDnsZones/virtualNetworkLinks@2024-06-01' = [for (location, i) in locations: {
  parent: dns
  name: 'sql-${location}'
  location: 'global'
  tags: tags
  properties: { registrationEnabled: false, virtualNetwork: { id: virtualNetworkIds[i] } }
}]
resource endpoints 'Microsoft.Network/privateEndpoints@2024-05-01' = [for (location, i) in locations: {
  name: 'pe-${serverNames[i]}'
  location: location
  tags: tags
  properties: {
    subnet: { id: privateEndpointSubnetIds[i] }
    privateLinkServiceConnections: [{
      name: 'sql'
      properties: { privateLinkServiceId: servers[i].id, groupIds: ['sqlServer'] }
    }]
  }
}]
resource zoneGroups 'Microsoft.Network/privateEndpoints/privateDnsZoneGroups@2024-05-01' = [for (location, i) in locations: {
  name: '${endpoints[i].name}/default'
  properties: { privateDnsZoneConfigs: [{ name: 'sql', properties: { privateDnsZoneId: dns.id } }] }
}]
module endpointInterfaceTags '../../modules/network-interface-tags.bicep' = [for (location, i) in locations: {
  name: 'nic-tags-sql-${location}'
  params: { networkInterfaceId: endpoints[i].properties.networkInterfaces[0].id, tags: tags }
}]

output server string = length(locations) > 1 ? '${failoverGroupName}${environment().suffixes.sqlServerHostname}' : '${serverNames[0]}${environment().suffixes.sqlServerHostname}'
output primaryServer string = '${serverNames[0]}${environment().suffixes.sqlServerHostname}'
output secondaryServer string = length(locations) > 1 ? serverNames[length(locations) - 1] : ''
// Both logical servers of the failover group; either can hold the primary role after a failover.
output geoPartners string = length(locations) > 1 ? join(serverNames, ',') : ''
output database string = databaseName
output failoverGroup string = length(locations) > 1 ? failoverGroupName : ''
