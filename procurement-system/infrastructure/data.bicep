targetScope = 'resourceGroup'

import { environmentResourceNames } from 'modules/resource-names.bicep'

// The data scope: SQL, the SQL-capable identities, the storage jobs and the officer workspace that runs as the SQL
// runtime identity. It is deployed only by the owner-gated data custodian into <release resource group>-data. The
// release identity holds no role here, so it can neither start these jobs nor attach these identities to a workload.
// See docs/decisions/ci-sql-identity-separation.md.

@allowed(['test', 'qualification', 'prod-sim'])
param environmentName string

@description('The release scope (main.bicep) this data scope belongs to. Its networks, Container Apps environments, Key Vaults and Application Insights components are referenced, not changed.')
param releaseResourceGroupName string

@minLength(1)
param costCenter string = 'procurement-synthetic'

@minLength(1)
param owner string = 'JoranBergfeld'

param primaryLocation string = 'swedencentral'
param standbyLocation string = 'francecentral'
param deployStandby bool = environmentName != 'test'

@description('Release image referenced by digest only: <registry>/<repository>@sha256:<64 hex>. Tags are rejected.')
param imageReference string

param agentVersion string

@description('Resource ID of the shared Premium container registry holding attested images.')
param containerRegistryResourceId string

@description('Object ID of the externally managed Entra SQL administrator group, with PIM-controlled break-glass membership.')
@minLength(36)
@maxLength(36)
param sqlAdminGroupId string

@minLength(1)
param sqlAdminGroupName string

@minValue(0)
param minReplicas int = environmentName == 'test' ? 0 : 1

@allowed(['disabled', 'enabled'])
param frontDoorOriginMode string = 'disabled'

@description('The Front Door profile ID (properties.frontDoorId) the origin accepts in X-Azure-FDID. Required when frontDoorOriginMode is enabled.')
param frontDoorId string = ''

@description('Evidence registry login server; empty uses the shared campaign evidence registry, as in the release scope.')
param evidenceRegistryLoginServer string = ''

param foundryOpenAiEndpoint string = ''
param foundryModelDeployment string = 'gpt-5.4-mini'
param foundryModelName string = 'gpt-5.4-mini'
param foundryModelVersion string = '2026-03-17'

@description('datastore provisions SQL, the identities and the storage jobs so the release can migrate the schema before any revision of it exists; application then deploys the officer workspace.')
@allowed(['datastore', 'application'])
param deploymentPhase string = 'application'

@allowed(['mock', 'entra'])
param authMode string = 'mock'
param entraClientId string = ''
param publicBaseUrl string = ''
param entraBootstrapPlatformAdminOid string = ''
@allowed(['require-amr', 'tenant-policy'])
param entraPrivilegedMfa string = 'require-amr'

@description('Five-field cron for the synthetic-only case-ledger retention job (for example 17 3 * * *). Empty deploys no retention identity or job.')
param caseRetentionSchedule string = ''
var deployRetention = !empty(caseRetentionSchedule)
var dataResourceGroupName = '${releaseResourceGroupName}-data'
var scopeGuard = toLower(resourceGroup().name) == toLower(dataResourceGroupName) ? true : fail('The data scope must be deployed into <releaseResourceGroupName>-data')

var imageParts = split(imageReference, '@')
var imageName = imageParts[0]
var imageDigest = length(imageParts) == 2 ? imageParts[1] : ''
var imageIsDigestOnly = length(imageParts) == 2 && startsWith(imageDigest, 'sha256:') && length(imageDigest) == 71 && !contains(last(split(imageName, '/')), ':')
var imageRegistry = first(split(imageName, '/'))
var registrySubscription = split(containerRegistryResourceId, '/')[2]
var registryResourceGroup = split(containerRegistryResourceId, '/')[4]
var registryName = last(split(containerRegistryResourceId, '/'))

var sharedResources = loadJsonContent('shared-resources.json')
var adoptionInventory = loadJsonContent('resource-adoptions.json')
// Names derive from the release scope so both templates agree on every name.
var adoptionKey = '${toLower(subscription().subscriptionId)}/${toLower(releaseResourceGroupName)}'
var scopeAdoption = adoptionInventory.environments[?adoptionKey] ?? {}
var namingAdoption = (scopeAdoption[?'environmentName'] ?? environmentName) != environmentName ? fail('The resource group is adopted for a different environment') : scopeAdoption
var releaseResourceGroupId = '${subscription().id}/resourceGroups/${releaseResourceGroupName}'
var resourceSuffix = take(uniqueString(subscription().id, releaseResourceGroupId), 4)
var locations = deployStandby ? [primaryLocation, standbyLocation] : [primaryLocation]
var names = environmentResourceNames(environmentName, locations, resourceSuffix, namingAdoption)
var abbreviation = { test: 'tst', qualification: 'qual', 'prod-sim': 'psim' }[environmentName]
var resolvedFoundryEndpoint = empty(foundryOpenAiEndpoint) ? 'https://${sharedResources.foundry.accountName}.openai.azure.com/' : foundryOpenAiEndpoint
var resolvedEvidenceRegistry = empty(evidenceRegistryLoginServer) ? '${sharedResources.targets[1].expected[0].name}.azurecr.io' : evidenceRegistryLoginServer
var insightsNames = [for (location, i) in locations: 'ai-${names.regions[i].monitoringPrefix}${empty(names.regions[i].monitoringSuffix) ? '' : '-${names.regions[i].monitoringSuffix}'}']
var vaultNames = [for (location, i) in locations: names.regions[i].vault]

resource registry 'Microsoft.ContainerRegistry/registries@2023-07-01' existing = {
  scope: resourceGroup(registrySubscription, registryResourceGroup)
  name: registryName
}

// The release scope's journey identity. Only its use by the health probe is needed here; it holds no SQL grant.
resource journeyIdentity 'Microsoft.ManagedIdentity/userAssignedIdentities@2023-01-31' existing = {
  scope: resourceGroup(releaseResourceGroupName)
  name: names.identities.journey
}

resource releaseInsights 'Microsoft.Insights/components@2020-02-02' existing = [for (location, i) in locations: {
  scope: resourceGroup(releaseResourceGroupName)
  name: insightsNames[i]
}]

var validatedImage = scopeGuard && imageIsDigestOnly ? imageReference : fail('imageReference must be <registry>/<repository>@sha256:<64 hex> without a tag')
var validatedRegistry = imageRegistry == registry.properties.loginServer ? registry.properties.loginServer : fail('imageReference must come from the configured container registry')

var tags = {
  'cost-center': costCenter
  owner: owner
  'azd-env-name': environmentName
  'procurement-environment': environmentName
  'data-classification': 'synthetic-only'
  'real-ria-connection': 'false'
  'not-production': 'true'
  'procurement-scope': 'data'
}

module identities 'modules/sql-identities.bicep' = {
  name: 'procurement-${environmentName}-sql-identities'
  params: { location: primaryLocation, resourceNames: names.identities, tags: tags, deployRetention: deployRetention }
}

module registryAccess 'modules/registry-access.bicep' = {
  name: 'procurement-${environmentName}-data-registry-access'
  scope: resourceGroup(registrySubscription, registryResourceGroup)
  params: {
    registryName: registryName
    pullPrincipalIds: concat([identities.outputs.runtimePrincipalId, identities.outputs.bootstrapPrincipalId, identities.outputs.migrationPrincipalId],
      deployRetention ? [identities.outputs.retentionPrincipalId] : [])
  }
}

module datastore 'modules/datastore.bicep' = {
  name: 'sql-datastore'
  params: {
    locations: locations
    namePrefix: 'sql-procurement-${abbreviation}'
    serverNameOverrides: names.sqlServers
    failoverGroupNameOverride: names.sqlFailoverGroup
    privateEndpointSubnetIds: [for (location, i) in locations: resourceId(subscription().subscriptionId, releaseResourceGroupName, 'Microsoft.Network/virtualNetworks/subnets', names.regions[i].network, 'private-endpoints')]
    virtualNetworkIds: [for (location, i) in locations: resourceId(subscription().subscriptionId, releaseResourceGroupName, 'Microsoft.Network/virtualNetworks', names.regions[i].network)]
    administratorPrincipalId: sqlAdminGroupId
    administratorLogin: sqlAdminGroupName
    tags: tags
  }
}

module runtimeGrants 'modules/runtime-grants.bicep' = {
  name: 'procurement-${environmentName}-runtime-grants'
  scope: resourceGroup(releaseResourceGroupName)
  params: {
    principalId: identities.outputs.runtimePrincipalId
    vaultNames: vaultNames
    insightsNames: insightsNames
  }
}

module storageJobs 'modules/storage-jobs.bicep' = {
  name: 'sql-jobs'
  dependsOn: [registryAccess]
  params: {
    location: primaryLocation
    resourceNames: names.storageJobs
    environmentResourceId: resourceId(subscription().subscriptionId, releaseResourceGroupName, 'Microsoft.App/managedEnvironments', names.regions[0].containerEnvironment)
    imageReference: validatedImage
    registryLoginServer: validatedRegistry
    primaryServer: datastore.outputs.primaryServer
    secondaryServer: datastore.outputs.secondaryServer
    geoPartners: datastore.outputs.geoPartners
    database: datastore.outputs.database
    runtimeIdentityId: identities.outputs.runtimeIdentityId
    runtimeClientId: identities.outputs.runtimeClientId
    migrationIdentityId: identities.outputs.migrationIdentityId
    migrationClientId: identities.outputs.migrationClientId
    bootstrapIdentityId: identities.outputs.bootstrapIdentityId
    bootstrapClientId: identities.outputs.bootstrapClientId
    retentionSchedule: caseRetentionSchedule
    retentionIdentityId: identities.outputs.retentionIdentityId
    retentionClientId: identities.outputs.retentionClientId
    tags: tags
  }
}

module apps 'modules/runtime-app.bicep' = [for (location, i) in locations: if (deploymentPhase == 'application') {
  name: 'app-${location}'
  dependsOn: [registryAccess, runtimeGrants]
  params: {
    location: location
    role: i == 0 ? 'primary' : 'warm-standby'
    environmentName: environmentName
    appName: names.regions[i].app
    healthJobName: names.regions[i].healthJob
    environmentResourceId: resourceId(subscription().subscriptionId, releaseResourceGroupName, 'Microsoft.App/managedEnvironments', names.regions[i].containerEnvironment)
    vaultUri: 'https://${vaultNames[i]}${environment().suffixes.keyvaultDns}/'
    applicationInsightsConnectionString: releaseInsights[i].properties.ConnectionString
    runtimeIdentityId: identities.outputs.runtimeIdentityId
    runtimeClientId: identities.outputs.runtimeClientId
    journeyIdentityId: journeyIdentity.id
    journeyClientId: journeyIdentity.properties.clientId
    evidenceRegistryLoginServer: resolvedEvidenceRegistry
    sqlServer: datastore.outputs.server
    sqlDatabase: datastore.outputs.database
    sqlGeoPartners: datastore.outputs.geoPartners
    foundry: {
      endpoint: resolvedFoundryEndpoint
      deployment: foundryModelDeployment
      modelName: foundryModelName
      modelVersion: foundryModelVersion
    }
    imageReference: validatedImage
    registryLoginServer: validatedRegistry
    agentVersion: agentVersion
    minReplicas: minReplicas
    frontDoorOriginMode: frontDoorOriginMode
    frontDoorId: frontDoorOriginMode == 'enabled' && empty(frontDoorId) ? fail('frontDoorId is required when frontDoorOriginMode is enabled') : frontDoorId
    auth: authMode == 'entra'
      ? {
          mode: 'entra'
          clientId: entraClientId != '' ? entraClientId : fail('entraClientId is required when authMode is entra')
          publicBaseUrl: startsWith(publicBaseUrl, 'https://') ? publicBaseUrl : fail('publicBaseUrl must be an https origin when authMode is entra')
          bootstrapPlatformAdminOid: entraBootstrapPlatformAdminOid
          privilegedMfa: entraPrivilegedMfa
        }
      : { mode: 'mock', clientId: '', publicBaseUrl: '', bootstrapPlatformAdminOid: '', privilegedMfa: entraPrivilegedMfa }
    tags: tags
  }
}]

output PROCUREMENT_ENVIRONMENT string = environmentName
output RELEASE_RESOURCE_GROUP string = releaseResourceGroupName
output DATA_RESOURCE_GROUP string = resourceGroup().name
output RELEASE_IMAGE string = validatedImage
output SQL_SERVER string = datastore.outputs.server
output STORAGE_JOB_NAMES array = storageJobs.outputs.names
output SQL_BOOTSTRAP_JOB_NAME string = storageJobs.outputs.names[0]
output SQL_MIGRATION_JOB_NAME string = storageJobs.outputs.names[1]
output SQL_RUNTIME_PROBE_JOB_NAME string = storageJobs.outputs.names[2]
output SQL_MIGRATION_PROBE_JOB_NAME string = storageJobs.outputs.names[3]
output CASE_RETENTION_JOB_NAME string = storageJobs.outputs.retentionJobName
output PRIMARY_APP_NAME string = names.regions[0].app
output STANDBY_APP_NAME string = deployStandby ? names.regions[1].app : ''
output HEALTH_PROBE_JOB_NAMES string[] = [for (location, i) in locations: names.regions[i].healthJob]
output JOURNEY_JOB_NAME string = names.regions[0].journeyJob
output RUNTIME_IDENTITY_PRINCIPAL_ID string = identities.outputs.runtimePrincipalId
