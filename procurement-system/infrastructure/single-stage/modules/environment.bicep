targetScope = 'resourceGroup'

import { environmentResourceNames } from 'resource-names.bicep'

param environmentName string
param locations string[]
@description('Explicit existing-scope adoption from resource-adoptions.json. Empty uses fresh four-character names.')
param namingAdoption object = {}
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
param deploymentIdentityId string
param deploymentClientId string
param deploymentPrincipalId string
param journeyIdentityId string
param journeyPrincipalId string
param journeyClientId string
@description('Gated daily cost alerts. Disabled leaves no collector, identity grant or rule.')
param costAlerts { enabled: bool, currency: string, dailyThreshold: int, anomalyPercent: int, anomalyFloor: int, identityId: string, principalId: string, clientId: string } = { enabled: false, currency: '', dailyThreshold: 0, anomalyPercent: 0, anomalyFloor: 0, identityId: '', principalId: '', clientId: '' }
param foundry { endpoint: string, deployment: string, modelName: string, modelVersion: string, campaignDeployment: string, campaignModelName: string, campaignModelVersion: string }
param evidenceRegistryLoginServer string
@secure()
param monitoringOwnerEmail string
param monitoringActionGroupId string
@secure()
param syntheticAccessKey string
param auth { mode: string, clientId: string, publicBaseUrl: string, bootstrapPlatformAdminOid: string, privilegedMfa: string }
param tags object

var abbreviation = { test: 'tst', qualification: 'qual', 'prod-sim': 'psim' }[environmentName]
var suffix = take(uniqueString(subscription().id, resourceGroup().id), 4)
var names = environmentResourceNames(environmentName, locations, suffix, namingAdoption)

module workspaces 'br/public:avm/res/operational-insights/workspace:0.16.2' = [for (location, i) in locations: {
  name: 'log-${location}'
  params: {
    name: names.regions[i].workspace
    location: location
    tags: tags
    dataRetention: 30
  }
}]

module networks 'br/public:avm/res/network/virtual-network:0.10.2' = [
  for (location, i) in locations: {
    name: 'vnet-${location}'
    params: {
      name: names.regions[i].network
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

resource interimGroup 'Microsoft.Insights/actionGroups@2023-01-01' = if (empty(monitoringActionGroupId)) {
  name: names.actionGroup
  location: 'global'
  tags: union(tags, { ownership: 'interim-workload-notification' })
  properties: {
    groupShortName: 'proc-${take(environmentName, 6)}'
    enabled: true
    emailReceivers: [{
      name: 'procurement-owner'
      emailAddress: empty(monitoringOwnerEmail) ? fail('Provide a secure monitoring owner email or a landing-zone action group ID') : monitoringOwnerEmail
      useCommonAlertSchema: true
    }]
  }
}
var actionGroupId = empty(monitoringActionGroupId) ? interimGroup!.id : monitoringActionGroupId
var insightsIds = [for (location, i) in locations: resourceId('Microsoft.Insights/components', 'ai-${names.regions[i].monitoringPrefix}${empty(names.regions[i].monitoringSuffix) ? '' : '-${names.regions[i].monitoringSuffix}'}')]
// Built from names, not module outputs: ARM rejects a reference to workspaces[1] in a single-region deployment even behind a false condition.
var workspaceIds = [for (location, i) in locations: resourceId('Microsoft.OperationalInsights/workspaces', names.regions[i].workspace)]

module monitoring '../../modules/monitoring.bicep' = [for (location, i) in locations: {
  name: 'monitoring-${location}'
  params: {
    location: location
    environmentName: environmentName
    namePrefix: names.regions[i].monitoringPrefix
    nameSuffix: names.regions[i].monitoringSuffix
    workspaceId: workspaces[i].outputs.resourceId
    otherWorkspaceIds: concat(take(workspaceIds, i), skip(workspaceIds, i + 1))
    allWorkspaceIds: workspaceIds
    allLocations: locations
    allInsightsIds: insightsIds
    publisherPrincipalIds: [runtimePrincipalId, journeyPrincipalId]
    alwaysOnRegions: minReplicas > 0 ? [location] : []
    actionGroupId: actionGroupId
    primary: i == 0
    tags: tags
  }
  dependsOn: [workspaces]
}]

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
    serverNameOverrides: names.sqlServers
    failoverGroupNameOverride: names.sqlFailoverGroup
    privateEndpointSubnetIds: [for (location, i) in locations: networks[i].outputs.subnetResourceIds[1]]
    virtualNetworkIds: [for (location, i) in locations: networks[i].outputs.resourceId]
    administratorPrincipalId: deploymentPrincipalId
    tags: tags
  }
}

// Both regions must reach either private SQL endpoint after a manual failover.
resource regionalVnets 'Microsoft.Network/virtualNetworks@2024-05-01' existing = [for (location, i) in locations: {
  name: names.regions[i].network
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
      resourceNames: names.regions[i]
      vaultName: names.regions[i].vault
      containerAppsSubnetId: networks[i].outputs.subnetResourceIds[0]
      privateEndpointSubnetId: networks[i].outputs.subnetResourceIds[1]
      vaultDnsZoneId: vaultDns.outputs.resourceId
      workspaceId: workspaces[i].outputs.resourceId
      applicationInsightsConnectionString: monitoring[i].outputs.connectionString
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
    resourceNames: names.storageJobs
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
    deploymentIdentityId: deploymentIdentityId
    deploymentClientId: deploymentClientId
    tags: tags
  }
}

// Primary region only: the cost is per resource group, not per region.
module costAlertRules '../../modules/cost-alerts.bicep' = if (costAlerts.enabled) {
  name: 'cost-alerts'
  params: {
    location: locations[0]
    environmentName: environmentName
    environmentResourceId: regions[0].outputs.environmentId
    imageReference: imageReference
    registryLoginServer: registryLoginServer
    agentVersion: agentVersion
    costIdentityId: costAlerts.identityId
    costPrincipalId: costAlerts.principalId
    costClientId: costAlerts.clientId
    applicationInsightsId: monitoring[0].outputs.resourceId
    applicationInsightsConnectionString: monitoring[0].outputs.connectionString
    workspaceId: workspaces[0].outputs.resourceId
    actionGroupId: actionGroupId
    jobName: names.costJob
    namePrefix: names.regions[0].monitoringPrefix
    currency: costAlerts.currency
    dailyThreshold: costAlerts.dailyThreshold
    anomalyPercent: costAlerts.anomalyPercent
    anomalyFloor: costAlerts.anomalyFloor
    tags: tags
  }
}

output appNames string[] = [for (location, i) in locations: regions[i].outputs.appName]
output journeyJobNames string[] = [for (location, i) in locations: regions[i].outputs.journeyJobName]
output campaignJobNames string[] = [for (location, i) in locations: regions[i].outputs.campaignJobName]
output storageJobNames string[] = storageJobs.outputs.names
output sqlServer string = datastore.outputs.server
output monitoringDrillJobName string = regions[0].outputs.monitoringDrillJobName
output monitoringDrillJobNames string[] = [for (location, i) in locations: regions[i].outputs.monitoringDrillJobName]
output healthProbeJobNames string[] = [for (location, i) in locations: regions[i].outputs.healthProbeJobName]
output applicationInsightsResourceId string = monitoring[0].outputs.resourceId
output applicationInsightsResourceIds string[] = [for (location, i) in locations: monitoring[i].outputs.resourceId]
output monitoringWorkspaceResourceIds string[] = [for (location, i) in locations: workspaces[i].outputs.resourceId]
output monitoringAlertResourceIdsByRegion array = [for (location, i) in locations: monitoring[i].outputs.alertResourceIds]
output monitoringActionGroupResourceId string = actionGroupId
output costAlertResourceIds string[] = costAlerts.enabled ? costAlertRules!.outputs.alertResourceIds : []
output costJobName string = costAlerts.enabled ? costAlertRules!.outputs.jobName : ''
output monitoringWorkbookResourceId string = monitoring[0].outputs.workbookResourceId
output monitoringWorkbookResourceIds string[] = [for (location, i) in locations: monitoring[i].outputs.workbookResourceId]
