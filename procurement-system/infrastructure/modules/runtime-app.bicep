targetScope = 'resourceGroup'

// The officer workspace, deployed into the data resource group because it runs as the SQL runtime identity. It joins
// the release scope's Container Apps environment and reads the release scope's Key Vault secret.
param location string
@allowed(['primary', 'warm-standby'])
param role string
param environmentName string
param appName string
@description('The synthetic health probe job. It runs as the runtime identity, so it lives in the data scope.')
param healthJobName string
param environmentResourceId string
param vaultUri string
param applicationInsightsConnectionString string
param runtimeIdentityId string
param runtimeClientId string
@description('The release scope\'s journey identity; the health probe uses it only to sign in to the evidence registry.')
param journeyIdentityId string
param journeyClientId string
param evidenceRegistryLoginServer string
param sqlServer string
param sqlDatabase string
@description('Both logical SQL servers of the failover group, comma-separated; empty for a single-region environment.')
param sqlGeoPartners string
param foundry { endpoint: string, deployment: string, modelName: string, modelVersion: string }
param imageReference string
param registryLoginServer string
param agentVersion string
param minReplicas int
param frontDoorOriginMode string
param frontDoorId string
@description('Sign-in mode. In entra mode the public port signs people in and the fixture identities move to an internal harness port.')
param auth { mode: string, clientId: string, publicBaseUrl: string, bootstrapPlatformAdminOid: string, privilegedMfa: string }
param tags object

var regionTags = union(tags, { 'procurement-region-role': role })
var accessKeySecret = 'synthetic-access-key'
var entraSignIn = auth.mode == 'entra'
// The fixture-identity harness the journey and campaign jobs use when people sign in with Entra. It is never
// external and still requires the synthetic access key on every request.
var harnessPort = 3100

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

// Added only with the opt-in so a disabled deployment leaves the running revision unchanged.
var frontDoorOriginEnv = frontDoorOriginMode == 'enabled' ? [
  { name: 'FRONT_DOOR_ORIGIN_MODE', value: 'enabled' }
  { name: 'FRONT_DOOR_ID', value: frontDoorId }
] : []

// The opt-in reaches the internal environment boundary; public network access remains disabled.
// The harness port mapping is never external, so a Front Door origin reaches only the sign-in port.
module app 'br/public:avm/res/app/container-app:0.23.1' = {
  name: 'ca-${location}'
  params: {
    name: appName
    location: location
    tags: regionTags
    environmentResourceId: environmentResourceId
    workloadProfileName: 'Consumption'
    ingressExternal: frontDoorOriginMode == 'enabled'
    ingressTargetPort: 3000
    ingressAllowInsecure: false
    additionalPortMappings: entraSignIn ? [{ external: false, targetPort: harnessPort, exposedPort: harnessPort }] : null
    activeRevisionsMode: 'Single'
    managedIdentities: { userAssignedResourceIds: [runtimeIdentityId] }
    registries: [{ server: registryLoginServer, identity: runtimeIdentityId }]
    secrets: [{ name: accessKeySecret, keyVaultUrl: '${vaultUri}secrets/${accessKeySecret}', identity: runtimeIdentityId }]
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

// The probes speak to the fixture identities: the public port in mock mode, the internal harness port in entra mode.
// An external app's own name resolves to the environment's disabled public endpoint, so the job uses the .internal name.
var internalFqdn = frontDoorOriginMode == 'enabled' ? replace(app.outputs.fqdn, '${appName}.', '${appName}.internal.') : app.outputs.fqdn
var jobTargetUrl = entraSignIn ? 'http://${appName}:${harnessPort}' : 'https://${internalFqdn}'

// Synthetic health probes every five minutes: read-only component checks and, where the app is always on, one
// read per core flow. A scale-to-zero app isn't woken by the schedule; a manual start may set HEALTH_PROBE_FLOWS.
// It runs as the runtime identity (SQL, vault metadata, telemetry) and the journey identity (evidence registry sign-in).
module healthProbe 'br/public:avm/res/app/job:0.7.2' = {
  name: 'health-probe-${location}'
  params: {
    name: healthJobName
    location: location
    tags: regionTags
    environmentResourceId: environmentResourceId
    workloadProfileName: 'Consumption'
    triggerType: 'Schedule'
    scheduleTriggerConfig: { cronExpression: '*/5 * * * *', parallelism: 1, replicaCompletionCount: 1 }
    replicaTimeout: 240
    replicaRetryLimit: 0
    managedIdentities: { userAssignedResourceIds: [runtimeIdentityId, journeyIdentityId] }
    registries: [{ server: registryLoginServer, identity: runtimeIdentityId }]
    secrets: [{ name: accessKeySecret, keyVaultUrl: '${vaultUri}secrets/${accessKeySecret}', identity: runtimeIdentityId }]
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
        { name: 'PROBE_VAULT_URI', value: vaultUri }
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

output appName string = app.outputs.name
output healthProbeJobName string = healthProbe.outputs.name
output fqdn string = app.outputs.fqdn
