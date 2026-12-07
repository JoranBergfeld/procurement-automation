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
param runtimeIdentityId string
param runtimePrincipalId string
param runtimeClientId string
param sqlServer string
param sqlDatabase string
@description('Both logical SQL servers of the failover group, comma-separated; empty for a single-region environment.')
param sqlGeoPartners string
param journeyIdentityId string
param journeyPrincipalId string
param journeyClientId string
param foundry { endpoint: string, deployment: string, modelName: string, modelVersion: string, campaignDeployment: string, campaignModelName: string, campaignModelVersion: string }
param evidenceRegistryLoginServer string
param imageReference string
param registryLoginServer string
param agentVersion string
param minReplicas int
param frontDoorOriginMode string
param frontDoorId string
@description('False in the datastore phase: the existing revision, journey job and campaign job are left untouched until the release has migrated the schema.')
param deployApplication bool
@secure()
param syntheticAccessKey string
@description('Sign-in mode. In entra mode the public port signs people in and the fixture identities move to an internal harness port.')
param auth { mode: string, clientId: string, publicBaseUrl: string, bootstrapPlatformAdminOid: string, privilegedMfa: string }
param tags object

var regionTags = union(tags, { 'procurement-region-role': role })
var accessKeySecret = 'synthetic-access-key'
var entraSignIn = auth.mode == 'entra'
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
    roleAssignments: [
      { principalId: runtimePrincipalId, principalType: 'ServicePrincipal', roleDefinitionIdOrName: 'Key Vault Secrets User' }
      { principalId: journeyPrincipalId, principalType: 'ServicePrincipal', roleDefinitionIdOrName: 'Key Vault Secrets User' }
    ]
  }
}

module vaultEndpointInterfaceTags '../../modules/network-interface-tags.bicep' = {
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

var runtimeEnv = [
  { name: 'PORT', value: '3000' }
  { name: 'CASE_DB', value: '/tmp/cases.sqlite' }
  { name: 'WORKSPACE_STORAGE', value: 'azure-sql-checkpoint' }
  { name: 'WORKSPACE_PROFILE', value: 'synthetic' }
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
  { name: 'DEPLOYMENT_REGION', value: location }
  { name: 'APPLICATIONINSIGHTS_CONNECTION_STRING', value: applicationInsightsConnectionString }
  // Inference for the government agents, as the runtime managed identity (AZURE_CLIENT_ID above). No keys.
  { name: 'FOUNDRY_OPENAI_ENDPOINT', value: foundry.endpoint }
  { name: 'FOUNDRY_MODEL_DEPLOYMENT', value: foundry.deployment }
  { name: 'FOUNDRY_MODEL_NAME', value: foundry.modelName }
  { name: 'FOUNDRY_MODEL_VERSION', value: foundry.modelVersion }
  { name: 'SYNTHETIC_ACCESS_KEY', secretRef: accessKeySecret }
  // A scale-to-zero app reads its own flows over loopback while awake; the scheduled job reads them elsewhere.
  { name: 'HEALTH_PROBE_SELF_FLOWS', value: minReplicas > 0 ? 'false' : 'true' }
]

// The runtime identity signs the app registration's client assertion (federated credential), so no client secret exists.
var authEnv = entraSignIn
  ? concat([
      { name: 'AUTH_MODE', value: 'entra' }
      { name: 'ENTRA_TENANT_ID', value: tenant().tenantId }
      { name: 'ENTRA_CLIENT_ID', value: auth.clientId }
      { name: 'ENTRA_CLIENT_ASSERTION_MI_CLIENT_ID', value: runtimeClientId }
      { name: 'PUBLIC_BASE_URL', value: auth.publicBaseUrl }
      { name: 'ENTRA_PRIVILEGED_MFA', value: auth.privilegedMfa }
      { name: 'HARNESS_PORT', value: string(harnessPort) }
    ], empty(auth.bootstrapPlatformAdminOid) ? [] : [{ name: 'ENTRA_BOOTSTRAP_PLATFORM_ADMIN_OID', value: auth.bootstrapPlatformAdminOid }])
  : [{ name: 'AUTH_MODE', value: 'mock' }]

// The jobs speak to the fixture identities: the public port in mock mode, the internal harness port in entra mode.
// An external app's own name resolves to the environment's disabled public endpoint, so the jobs use the .internal name.
var internalFqdn = frontDoorOriginMode == 'enabled' ? replace(app!.outputs.fqdn, '${resourceNames.app}.', '${resourceNames.app}.internal.') : app!.outputs.fqdn
var jobTargetUrl = entraSignIn ? 'http://${resourceNames.app}:${harnessPort}' : 'https://${internalFqdn}'

// Added only with the opt-in so a disabled deployment leaves the running revision unchanged.
var frontDoorOriginEnv = frontDoorOriginMode == 'enabled' ? [
  { name: 'FRONT_DOOR_ORIGIN_MODE', value: 'enabled' }
  { name: 'FRONT_DOOR_ID', value: frontDoorId }
] : []

// The opt-in reaches the internal environment boundary; public network access remains disabled.
// The harness port mapping is never external, so a Front Door origin reaches only the sign-in port.
module app 'br/public:avm/res/app/container-app:0.23.1' = if (deployApplication) {
  name: 'ca-${location}'
  params: {
    name: resourceNames.app
    location: location
    tags: regionTags
    environmentResourceId: containerEnvironment.outputs.resourceId
    workloadProfileName: 'Consumption'
    ingressExternal: frontDoorOriginMode == 'enabled'
    ingressTargetPort: 3000
    ingressAllowInsecure: false
    additionalPortMappings: entraSignIn ? [{ external: false, targetPort: harnessPort, exposedPort: harnessPort }] : null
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
        // Sized for the eForms SDK validation worker that runs inside this container (about 345 MB when active).
        resources: { cpu: json('1.0'), memory: '2Gi' }
        env: concat(runtimeEnv, authEnv, frontDoorOriginEnv)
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
module campaign 'br/public:avm/res/app/job:0.7.2' = if (deployApplication) {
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
module monitoringDrill 'br/public:avm/res/app/job:0.7.2' = if (deployApplication && environmentName == 'test') {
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

// Synthetic health probes every five minutes: read-only component checks and, where the app is always on, one
// read per core flow. A scale-to-zero app isn't woken by the schedule; a manual start may set HEALTH_PROBE_FLOWS.
// It runs as the runtime identity (SQL, vault metadata, telemetry) and the journey identity (evidence registry sign-in).
module healthProbe 'br/public:avm/res/app/job:0.7.2' = if (deployApplication) {
  name: 'health-probe-${location}'
  params: {
    name: resourceNames.healthJob
    location: location
    tags: regionTags
    environmentResourceId: containerEnvironment.outputs.resourceId
    workloadProfileName: 'Consumption'
    triggerType: 'Schedule'
    scheduleTriggerConfig: { cronExpression: '*/5 * * * *', parallelism: 1, replicaCompletionCount: 1 }
    replicaTimeout: 240
    replicaRetryLimit: 0
    managedIdentities: { userAssignedResourceIds: [runtimeIdentityId, journeyIdentityId] }
    registries: [{ server: registryLoginServer, identity: runtimeIdentityId }]
    secrets: [{ name: accessKeySecret, keyVaultUrl: '${vault.outputs.uri}secrets/${accessKeySecret}', identity: runtimeIdentityId }]
    containers: [{
      name: 'health-probe'
      image: imageReference
      command: ['node', 'src/monitoring/probe.ts']
      resources: { cpu: '0.25', memory: '0.5Gi' }
      env: [
        { name: 'PROBE_TARGET_URL', value: jobTargetUrl }
        { name: 'SYNTHETIC_ACCESS_KEY', secretRef: accessKeySecret }
        { name: 'HEALTH_PROBE_FLOWS', value: minReplicas > 0 ? 'true' : 'false' }
        { name: 'AZURE_CLIENT_ID', value: runtimeClientId }
        { name: 'AZURE_TENANT_ID', value: tenant().tenantId }
        { name: 'AZURE_SQL_SERVER', value: sqlServer }
        { name: 'AZURE_SQL_DATABASE', value: sqlDatabase }
        { name: 'AZURE_SQL_GEO_PARTNERS', value: sqlGeoPartners }
        { name: 'PROBE_VAULT_URI', value: vault.outputs.uri }
        { name: 'PROBE_VAULT_SECRET', value: accessKeySecret }
        { name: 'PROBE_REGISTRY', value: evidenceRegistryLoginServer }
        { name: 'PROBE_REGISTRY_REPOSITORY', value: 'campaign-evidence/${environmentName}' }
        { name: 'PROBE_REGISTRY_CLIENT_ID', value: journeyClientId }
        { name: 'SYNTHETIC_PRIVATE_DEPLOYMENT', value: 'internal-container-apps' }
        { name: 'DEPLOYMENT_ENVIRONMENT', value: environmentName }
        { name: 'DEPLOYMENT_REGION', value: location }
        { name: 'RELEASE_IMAGE', value: imageReference }
        { name: 'AGENT_VERSION', value: agentVersion }
        { name: 'APPLICATIONINSIGHTS_CONNECTION_STRING', value: applicationInsightsConnectionString }
      ]
    }]
  }
}

output healthProbeJobName string = deployApplication ? healthProbe!.outputs.name : ''
output monitoringDrillJobName string = deployApplication && environmentName == 'test' ? monitoringDrill!.outputs.name : ''
output appName string = deployApplication ? app!.outputs.name : ''
output campaignJobName string = deployApplication ? campaign!.outputs.name : ''
output journeyJobName string = deployApplication ? journey!.outputs.name : ''
output vaultId string = vault.outputs.resourceId
output environmentId string = containerEnvironment.outputs.resourceId
