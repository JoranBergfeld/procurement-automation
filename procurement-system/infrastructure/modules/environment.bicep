targetScope = 'resourceGroup'

param environmentName string
param locations string[]
param imageReference string
param registryLoginServer string
param agentVersion string
param minReplicas int
param frontDoorOriginMode string
param frontDoorId string
param deployApplication bool
param runtimeIdentityId string
param runtimePrincipalId string
param runtimeClientId string
param migrationIdentityId string
param migrationClientId string
param bootstrapIdentityId string
param bootstrapClientId string
param sqlAdminGroupId string
param sqlAdminGroupName string
param journeyIdentityId string
param journeyPrincipalId string
param journeyClientId string
param foundry { endpoint: string, deployment: string, modelName: string, modelVersion: string }
param evidenceRegistryLoginServer string
@secure()
param monitoringOwnerEmail string
param monitoringActionGroupId string
@secure()
param syntheticAccessKey string
param auth { mode: string, clientId: string, publicBaseUrl: string, bootstrapPlatformAdminOid: string, privilegedMfa: string }
param tags object

var abbreviation = { test: 'tst', qualification: 'qual', 'prod-sim': 'psim' }[environmentName]
var suffix = take(uniqueString(resourceGroup().id), 6)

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

module monitoring 'monitoring.bicep' = {
  name: 'monitoring'
  params: {
    location: locations[0]
    environmentName: environmentName
    namePrefix: 'procurement-${abbreviation}-${suffix}'
    workspaceId: workspace.outputs.resourceId
    publisherPrincipalIds: [runtimePrincipalId, journeyPrincipalId]
    alwaysOnRegions: minReplicas > 0 ? locations : []
    ownerEmail: monitoringOwnerEmail
    sharedActionGroupId: monitoringActionGroupId
    tags: tags
  }
}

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

module datastore 'datastore.bicep' = {
  name: 'sql-datastore'
  params: {
    locations: locations
    namePrefix: 'sql-procurement-${abbreviation}'
    privateEndpointSubnetIds: [for (location, i) in locations: networks[i].outputs.subnetResourceIds[1]]
    virtualNetworkIds: [for (location, i) in locations: networks[i].outputs.resourceId]
    administratorPrincipalId: sqlAdminGroupId
    administratorLogin: sqlAdminGroupName
    tags: tags
  }
}

// Both regions must reach either private SQL endpoint after a manual failover.
resource regionalVnets 'Microsoft.Network/virtualNetworks@2024-05-01' existing = [for location in locations: {
  name: 'vnet-procurement-${abbreviation}-${location}'
}]
resource peerings 'Microsoft.Network/virtualNetworks/virtualNetworkPeerings@2024-05-01' = [for (location, i) in locations: if (length(locations) > 1) {
  name: '${regionalVnets[i].name}/sql-peer'
  properties: {
    allowVirtualNetworkAccess: true
    allowForwardedTraffic: false
    allowGatewayTransit: false
    useRemoteGateways: false
    remoteVirtualNetwork: { id: networks[1 - i].outputs.resourceId }
  }
  dependsOn: [networks]
}]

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
      applicationInsightsConnectionString: monitoring.outputs.connectionString
      runtimeIdentityId: runtimeIdentityId
      runtimePrincipalId: runtimePrincipalId
      runtimeClientId: runtimeClientId
      sqlServer: datastore.outputs.server
      sqlDatabase: datastore.outputs.database
      sqlGeoPartners: datastore.outputs.geoPartners
      journeyIdentityId: journeyIdentityId
      journeyPrincipalId: journeyPrincipalId
      journeyClientId: journeyClientId
      foundry: foundry
      evidenceRegistryLoginServer: evidenceRegistryLoginServer
      imageReference: imageReference
      registryLoginServer: registryLoginServer
      agentVersion: agentVersion
      minReplicas: minReplicas
      frontDoorOriginMode: frontDoorOriginMode
      frontDoorId: frontDoorId
      deployApplication: deployApplication
      syntheticAccessKey: syntheticAccessKey
      auth: auth
      tags: tags
    }
  }
]

module storageJobs 'storage-jobs.bicep' = {
  name: 'sql-jobs'
  params: {
    location: locations[0]
    namePrefix: 'procurement-${abbreviation}'
    environmentResourceId: regions[0].outputs.environmentId
    imageReference: imageReference
    registryLoginServer: registryLoginServer
    primaryServer: datastore.outputs.primaryServer
    secondaryServer: datastore.outputs.secondaryServer
    geoPartners: datastore.outputs.geoPartners
    database: datastore.outputs.database
    runtimeIdentityId: runtimeIdentityId
    runtimeClientId: runtimeClientId
    migrationIdentityId: migrationIdentityId
    migrationClientId: migrationClientId
    bootstrapIdentityId: bootstrapIdentityId
    bootstrapClientId: bootstrapClientId
    tags: tags
  }
}

output appNames string[] = [for (location, i) in locations: regions[i].outputs.appName]
output journeyJobNames string[] = [for (location, i) in locations: regions[i].outputs.journeyJobName]
output campaignJobNames string[] = [for (location, i) in locations: regions[i].outputs.campaignJobName]
output storageJobNames string[] = storageJobs.outputs.names
output sqlServer string = datastore.outputs.server
output monitoringDrillJobName string = regions[0].outputs.monitoringDrillJobName
output applicationInsightsResourceId string = monitoring.outputs.resourceId
output monitoringAlertResourceIds string[] = monitoring.outputs.alertResourceIds
output monitoringActionGroupResourceId string = monitoring.outputs.actionGroupResourceId
output monitoringWorkbookResourceId string = monitoring.outputs.workbookResourceId
