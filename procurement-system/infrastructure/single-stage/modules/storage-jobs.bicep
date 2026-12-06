targetScope = 'resourceGroup'

param location string
param resourceNames object
param environmentResourceId string
param imageReference string
param registryLoginServer string
param primaryServer string
param secondaryServer string
param geoPartners string
param database string
param runtimeIdentityId string
param runtimeClientId string
param migrationIdentityId string
param migrationClientId string
param deploymentIdentityId string
param deploymentClientId string
param tags object

var configurations = [
  { suffix: 'bootstrap', store: 'bootstrap', command: 'bootstrap', identity: deploymentIdentityId, client: deploymentClientId }
  { suffix: 'migrate', store: 'migrate', command: 'migrate', identity: migrationIdentityId, client: migrationClientId }
  // Job names are capped at 32 characters, so the name suffix is short; the store tag keeps the full role.
  { suffix: 'probe-rt', store: 'probe-runtime', command: 'probe', identity: runtimeIdentityId, client: runtimeClientId }
  { suffix: 'probe-mig', store: 'probe-migration', command: 'probe', identity: migrationIdentityId, client: migrationClientId }
]

module jobs 'br/public:avm/res/app/job:0.7.2' = [for configuration in configurations: {
  name: 'sql-${configuration.suffix}'
  params: {
    name: resourceNames[configuration.suffix]
    location: location
    tags: union(tags, { 'procurement-store-job': configuration.store })
    environmentResourceId: environmentResourceId
    workloadProfileName: 'Consumption'
    triggerType: 'Manual'
    manualTriggerConfig: { parallelism: 1, replicaCompletionCount: 1 }
    replicaTimeout: 300
    replicaRetryLimit: 0
    managedIdentities: { userAssignedResourceIds: [configuration.identity] }
    registries: [{ server: registryLoginServer, identity: configuration.identity }]
    containers: [{
      name: 'sql-${configuration.suffix}'
      image: imageReference
      command: ['node', 'src/storage/command.ts', configuration.command]
      resources: { cpu: '0.25', memory: '0.5Gi' }
      env: [
        { name: 'WORKSPACE_PROFILE', value: 'synthetic' }
        { name: 'AZURE_SQL_SERVER', value: primaryServer }
        { name: 'AZURE_SQL_DATABASE', value: database }
        { name: 'AZURE_SQL_SECONDARY_SERVER', value: secondaryServer }
        { name: 'AZURE_SQL_GEO_PARTNERS', value: geoPartners }
        { name: 'AZURE_CLIENT_ID', value: configuration.client }
        { name: 'RUNTIME_CLIENT_ID', value: runtimeClientId }
        { name: 'MIGRATION_CLIENT_ID', value: migrationClientId }
        { name: 'ALLOW_SQL_BOOTSTRAP', value: configuration.command == 'bootstrap' ? 'true' : 'false' }
        { name: 'RELEASE_IMAGE', value: imageReference }
      ]
    }]
  }
}]

output names string[] = [for (configuration, i) in configurations: jobs[i].outputs.name]
