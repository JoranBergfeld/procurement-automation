targetScope = 'resourceGroup'

param location string
@allowed(['primary', 'warm-standby'])
param role string
param environmentName string
param namePrefix string
param vaultName string
param containerAppsSubnetId string
param privateEndpointSubnetId string
param vaultDnsZoneId string
param workspaceId string
param runtimeIdentityId string
param runtimePrincipalId string
param runtimeClientId string
param sqlServer string
param sqlDatabase string
@description('Both logical SQL servers of the failover group, comma-separated; empty for a single-region environment.')
param sqlGeoPartners string
param journeyIdentityId string
param journeyPrincipalId string
param imageReference string
param registryLoginServer string
param agentVersion string
param minReplicas int
@description('False in the datastore phase: the existing revision and journey job are left untouched until the release has migrated the schema.')
param deployApplication bool
@secure()
param syntheticAccessKey string
param tags object

var regionTags = union(tags, { 'procurement-region-role': role })
var accessKeySecret = 'synthetic-access-key'

module vault 'br/public:avm/res/key-vault/vault:0.15.0' = {
  name: 'kv-${location}'
  params: {
    name: vaultName
    location: location
    tags: regionTags
    sku: 'standard'
    enableRbacAuthorization: true
    enablePurgeProtection: true
    softDeleteRetentionInDays: 7
    publicNetworkAccess: 'Disabled'
    networkAcls: { bypass: 'AzureServices', defaultAction: 'Deny' }
    privateEndpoints: [
      {
        subnetResourceId: privateEndpointSubnetId
        privateDnsZoneGroup: { privateDnsZoneGroupConfigs: [{ privateDnsZoneResourceId: vaultDnsZoneId }] }
        tags: regionTags
      }
    ]
    secrets: [{ name: accessKeySecret, value: syntheticAccessKey }]
    roleAssignments: [
      { principalId: runtimePrincipalId, principalType: 'ServicePrincipal', roleDefinitionIdOrName: 'Key Vault Secrets User' }
      { principalId: journeyPrincipalId, principalType: 'ServicePrincipal', roleDefinitionIdOrName: 'Key Vault Secrets User' }
    ]
  }
}

module containerEnvironment 'br/public:avm/res/app/managed-environment:0.17.1' = {
  name: 'cae-${location}'
  params: {
    name: 'cae-${namePrefix}'
    location: location
    tags: regionTags
    internal: true
    publicNetworkAccess: 'Disabled'
    infrastructureSubnetResourceId: containerAppsSubnetId
    zoneRedundant: false
    workloadProfiles: [{ name: 'Consumption', workloadProfileType: 'Consumption' }]
    // The workspace disables shared-key ingestion, so logs flow through an Entra-authenticated diagnostic setting.
    appLogsConfiguration: { destination: 'azure-monitor' }
    diagnosticSettings: [{
      name: 'console-logs'
      workspaceResourceId: workspaceId
      logAnalyticsDestinationType: 'Dedicated'
      logCategoriesAndGroups: [{ categoryGroup: 'allLogs' }]
    }]
  }
}

var runtimeEnv = [
  { name: 'PORT', value: '3000' }
  { name: 'CASE_DB', value: '/tmp/cases.sqlite' }
  { name: 'WORKSPACE_STORAGE', value: 'azure-sql-checkpoint' }
  { name: 'AZURE_SQL_SERVER', value: sqlServer }
  { name: 'AZURE_SQL_DATABASE', value: sqlDatabase }
  // Supplier offer actions are acknowledged only after the geo-secondary confirms them. A single-region environment
  // has no secondary, so it declares that it acknowledges on the primary commit and labels every outcome accordingly.
  { name: 'OFFER_CONFIRMATION_MODE', value: empty(sqlGeoPartners) ? 'single-region-primary-commit' : 'geo-secondary' }
  { name: 'AZURE_SQL_GEO_PARTNERS', value: sqlGeoPartners }
  { name: 'AZURE_CLIENT_ID', value: runtimeClientId }
  { name: 'SYNTHETIC_PRIVATE_DEPLOYMENT', value: 'internal-container-apps' }
  { name: 'SYNTHETIC_ONLY', value: 'true' }
  { name: 'REAL_RIA_CONNECTION', value: 'false' }
  { name: 'DEPLOYMENT_ENVIRONMENT', value: environmentName }
  { name: 'RELEASE_IMAGE', value: imageReference }
  { name: 'AGENT_VERSION', value: agentVersion }
  { name: 'SYNTHETIC_ACCESS_KEY', secretRef: accessKeySecret }
]

// Ingress is not exposed outside the internal environment; only the journey job in the same environment can reach it.
module app 'br/public:avm/res/app/container-app:0.23.1' = if (deployApplication) {
  name: 'ca-${location}'
  params: {
    name: 'ca-${namePrefix}'
    location: location
    tags: regionTags
    environmentResourceId: containerEnvironment.outputs.resourceId
    workloadProfileName: 'Consumption'
    ingressExternal: false
    ingressTargetPort: 3000
    ingressAllowInsecure: false
    activeRevisionsMode: 'Single'
    managedIdentities: { userAssignedResourceIds: [runtimeIdentityId] }
    registries: [{ server: registryLoginServer, identity: runtimeIdentityId }]
    secrets: [{ name: accessKeySecret, keyVaultUrl: '${vault.outputs.uri}secrets/${accessKeySecret}', identity: runtimeIdentityId }]
    // The whole-checkpoint adapter serializes work; CAS rejects stale writers across regions.
    scaleSettings: { minReplicas: minReplicas, maxReplicas: 1 }
    containers: [
      {
        name: 'officer-workspace'
        image: imageReference
        resources: { cpu: json('0.5'), memory: '1Gi' }
        env: runtimeEnv
        probes: [
          { type: 'Liveness', httpGet: { path: '/healthz', port: 3000 }, periodSeconds: 30 }
          { type: 'Readiness', httpGet: { path: '/healthz', port: 3000 }, periodSeconds: 10 }
        ]
      }
    ]
  }
}

module journey 'br/public:avm/res/app/job:0.7.2' = if (deployApplication) {
  name: 'job-${location}'
  params: {
    name: 'job-${namePrefix}-journey'
    location: location
    tags: regionTags
    environmentResourceId: containerEnvironment.outputs.resourceId
    workloadProfileName: 'Consumption'
    triggerType: 'Manual'
    manualTriggerConfig: { parallelism: 1, replicaCompletionCount: 1 }
    replicaTimeout: 300
    replicaRetryLimit: 0
    managedIdentities: { userAssignedResourceIds: [journeyIdentityId] }
    registries: [{ server: registryLoginServer, identity: journeyIdentityId }]
    secrets: [{ name: accessKeySecret, keyVaultUrl: '${vault.outputs.uri}secrets/${accessKeySecret}', identity: journeyIdentityId }]
    containers: [
      {
        name: 'private-journey'
        image: imageReference
        command: ['node', 'src/deployment/journey.ts']
        resources: { cpu: '0.25', memory: '0.5Gi' }
        env: [
          { name: 'JOURNEY_TARGET_URL', value: 'https://${app!.outputs.fqdn}' }
          { name: 'EXPECTED_RELEASE_IMAGE', value: imageReference }
          { name: 'SYNTHETIC_ACCESS_KEY', secretRef: accessKeySecret }
        ]
      }
    ]
  }
}

output appName string = deployApplication ? app!.outputs.name : ''
output journeyJobName string = deployApplication ? journey!.outputs.name : ''
output vaultId string = vault.outputs.resourceId
output environmentId string = containerEnvironment.outputs.resourceId
