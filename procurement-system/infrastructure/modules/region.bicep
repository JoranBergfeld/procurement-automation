targetScope = 'resourceGroup'

param location string
@allowed(['primary', 'warm-standby'])
param role string
param environmentName string
param resourceNames object
param vaultName string
param containerAppsSubnetId string
param privateEndpointSubnetId string
param vaultDnsZoneId string
param workspaceId string
param applicationInsightsConnectionString string
param journeyIdentityId string
param journeyPrincipalId string
param journeyClientId string
param foundry { endpoint: string, deployment: string, modelName: string, modelVersion: string, campaignDeployment: string, campaignModelName: string, campaignModelVersion: string }
param evidenceRegistryLoginServer string
param imageReference string
param registryLoginServer string
param agentVersion string
@description('The officer workspace\'s ingress mode. Enabled exposes it at the environment boundary; disabled keeps it environment-internal.')
param frontDoorOriginMode string
@secure()
param syntheticAccessKey string
@description('mock or entra. In entra mode the jobs use the workspace\'s internal fixture-identity harness port.')
param authMode string
param tags object

var regionTags = union(tags, { 'procurement-region-role': role })
var accessKeySecret = 'synthetic-access-key'
var entraSignIn = authMode == 'entra'
// The fixture-identity harness the journey and campaign jobs use when people sign in with Entra. It is never
// external and still requires the synthetic access key on every request.
var harnessPort = 3100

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
        name: resourceNames.vaultPrivateEndpoint
        subnetResourceId: privateEndpointSubnetId
        privateDnsZoneGroup: { privateDnsZoneGroupConfigs: [{ privateDnsZoneResourceId: vaultDnsZoneId }] }
        tags: regionTags
      }
    ]
    secrets: [{ name: accessKeySecret, value: syntheticAccessKey }]
    // The runtime identity's grant is made from the data scope (runtime-grants.bicep).
    roleAssignments: [
      { principalId: journeyPrincipalId, principalType: 'ServicePrincipal', roleDefinitionIdOrName: 'Key Vault Secrets User' }
    ]
  }
}

module vaultEndpointInterfaceTags 'network-interface-tags.bicep' = {
  name: 'nic-tags-kv-${location}'
  params: { networkInterfaceId: vault.outputs.privateEndpoints[0].networkInterfaceResourceIds[0], tags: regionTags }
}

module containerEnvironment 'br/public:avm/res/app/managed-environment:0.17.1' = {
  name: 'cae-${location}'
  params: {
    name: resourceNames.containerEnvironment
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

// The jobs speak to the fixture identities: the public port in mock mode, the internal harness port in entra mode.
// The workspace is deployed from the data scope, so its address is derived from its name and this environment's domain:
// the jobs always use the .internal subdomain. With the Front Door opt-in the app's external name resolves, inside the
// VNet, to the environment's public endpoint, which refuses connections because public network access is disabled.
var appFqdn = '${resourceNames.app}.internal.${containerEnvironment.outputs.defaultDomain}'
var jobTargetUrl = entraSignIn ? 'http://${resourceNames.app}:${harnessPort}' : 'https://${appFqdn}'

module journey 'br/public:avm/res/app/job:0.7.2' = {
  name: 'job-${location}'
  params: {
    name: resourceNames.journeyJob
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
          { name: 'JOURNEY_TARGET_URL', value: jobTargetUrl }
          { name: 'EXPECTED_RELEASE_IMAGE', value: imageReference }
          { name: 'JOURNEY_IDENTITY', value: 'officer-case-001' }
          { name: 'JOURNEY_RECOVERY_OPERATOR', value: 'recovery-operator-002' }
          { name: 'SYNTHETIC_ACCESS_KEY', secretRef: accessKeySecret }
        ]
      }
    ]
  }
}

// The synthetic tender campaign: scripted and model-driven actors against the internal app, as the journey identity.
// It preserves its evidence in the protected evidence registry and prints only a content-free summary.
module campaign 'br/public:avm/res/app/job:0.7.2' = {
  name: 'campaign-${location}'
  params: {
    // Job names are capped at 32 characters.
    name: resourceNames.campaignJob
    location: location
    tags: regionTags
    environmentResourceId: containerEnvironment.outputs.resourceId
    workloadProfileName: 'Consumption'
    triggerType: 'Manual'
    manualTriggerConfig: { parallelism: 1, replicaCompletionCount: 1 }
    replicaTimeout: 10800
    replicaRetryLimit: 0
    managedIdentities: { userAssignedResourceIds: [journeyIdentityId] }
    registries: [{ server: registryLoginServer, identity: journeyIdentityId }]
    secrets: [{ name: accessKeySecret, keyVaultUrl: '${vault.outputs.uri}secrets/${accessKeySecret}', identity: journeyIdentityId }]
    containers: [
      {
        name: 'private-campaign'
        image: imageReference
        command: ['node', 'src/campaign/job.ts']
        resources: { cpu: '0.5', memory: '1Gi' }
        env: [
          { name: 'CAMPAIGN_TARGET_URL', value: jobTargetUrl }
          { name: 'CAMPAIGN_ENVIRONMENT', value: environmentName }
          { name: 'CAMPAIGN_PROFILE', value: 'deployed' }
          { name: 'EXPECTED_RELEASE_IMAGE', value: imageReference }
          { name: 'SYNTHETIC_ACCESS_KEY', secretRef: accessKeySecret }
          { name: 'AZURE_CLIENT_ID', value: journeyClientId }
          { name: 'AZURE_TENANT_ID', value: tenant().tenantId }
          { name: 'CAMPAIGN_EVIDENCE_REGISTRY', value: evidenceRegistryLoginServer }
          { name: 'CAMPAIGN_EVIDENCE_REPOSITORY', value: 'campaign-evidence/${environmentName}' }
          { name: 'CAMPAIGN_MODEL_ENDPOINT', value: foundry.endpoint }
          { name: 'CAMPAIGN_MODEL_DEPLOYMENT', value: foundry.campaignDeployment }
          { name: 'CAMPAIGN_MODEL_NAME', value: foundry.campaignModelName }
          { name: 'CAMPAIGN_MODEL_VERSION', value: foundry.campaignModelVersion }
        ]
      }
    ]
  }
}

// A test-only, private manual job. It calls a loopback fault stub, not a business endpoint or the real model.
module monitoringDrill 'br/public:avm/res/app/job:0.7.2' = if (environmentName == 'test') {
  name: 'monitoring-drill-${location}'
  params: {
    name: resourceNames.monitoringJob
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
    containers: [{
      name: 'monitoring-drill'
      image: imageReference
      command: ['node', 'src/monitoring/drill.ts']
      resources: { cpu: '0.25', memory: '0.5Gi' }
      env: [
        { name: 'DEPLOYMENT_ENVIRONMENT', value: environmentName }
        { name: 'DEPLOYMENT_REGION', value: location }
        { name: 'RELEASE_IMAGE', value: imageReference }
        { name: 'AGENT_VERSION', value: agentVersion }
        { name: 'AZURE_CLIENT_ID', value: journeyClientId }
        { name: 'APPLICATIONINSIGHTS_CONNECTION_STRING', value: applicationInsightsConnectionString }
        { name: 'MONITORING_DRILL', value: 'true' }
      ]
    }]
  }
}

output monitoringDrillJobName string = environmentName == 'test' ? monitoringDrill!.outputs.name : ''
output campaignJobName string = campaign.outputs.name
output journeyJobName string = journey.outputs.name
output vaultId string = vault.outputs.resourceId
output environmentId string = containerEnvironment.outputs.resourceId