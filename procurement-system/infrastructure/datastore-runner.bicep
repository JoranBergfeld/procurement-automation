targetScope = 'resourceGroup'

param location string = 'swedencentral'
@minLength(1)
param costCenter string = 'procurement-synthetic'
@minLength(1)
param owner string = 'JoranBergfeld'
param name string
@allowed(['bootstrap', 'migrate', 'probe', 'verify-cas', 'verify-persistence', 'verify-offer-fence', 'offer-fence-check', 'geo-scenario-check'])
param command string
param image string
param registryServer string
param identityId string
param clientId string
param runtimeClientId string
param migrationClientId string
param subnetId string
param sqlServer string
param secondaryServer string = ''
@description('Both logical SQL servers of the failover group, comma-separated; empty for a single-region datastore.')
param geoPartners string = ''
param persistenceProbeReference string = 'DATASTORE-PROBE-20261204'

resource runner 'Microsoft.ContainerInstance/containerGroups@2023-05-01' = {
  name: name
  location: location
  tags: { 'cost-center': costCenter, owner: owner, 'data-classification': 'synthetic-only', 'not-production': 'true', purpose: 'datastore-validation' }
  identity: { type: 'UserAssigned', userAssignedIdentities: { '${identityId}': {} } }
  properties: {
    osType: 'Linux'
    restartPolicy: 'Never'
    subnetIds: [{ id: subnetId }]
    imageRegistryCredentials: [{ server: registryServer, identity: identityId }]
    containers: [{
      name: 'store-runner'
      properties: {
        image: image
        command: contains(['offer-fence-check', 'geo-scenario-check'], command) ? ['node', 'src/deployment/${command}.ts'] : ['node', 'src/storage/command.ts', command]
        resources: { requests: { cpu: 1, memoryInGB: 1 } }
        environmentVariables: [
          { name: 'AZURE_SQL_SERVER', value: sqlServer }
          { name: 'AZURE_SQL_DATABASE', value: 'procurement' }
          { name: 'AZURE_SQL_SECONDARY_SERVER', value: secondaryServer }
          { name: 'AZURE_SQL_GEO_PARTNERS', value: geoPartners }
          { name: 'WORKSPACE_STORAGE', value: 'azure-sql-checkpoint' }
          { name: 'WORKSPACE_PROFILE', value: 'synthetic' }
          { name: 'OFFER_CONFIRMATION_MODE', value: empty(geoPartners) ? 'single-region-primary-commit' : 'geo-secondary' }
          { name: 'AZURE_CLIENT_ID', value: clientId }
          { name: 'RUNTIME_CLIENT_ID', value: runtimeClientId }
          { name: 'MIGRATION_CLIENT_ID', value: migrationClientId }
          { name: 'ALLOW_SQL_BOOTSTRAP', value: command == 'bootstrap' ? 'true' : 'false' }
          { name: 'RELEASE_IMAGE', value: image }
          { name: 'JOURNEY_IDENTITY', value: 'officer-case-001' }
          { name: 'JOURNEY_RECOVERY_OPERATOR', value: 'recovery-operator-002' }
          { name: 'PERSISTENCE_PROBE_REFERENCE', value: persistenceProbeReference }
        ]
      }
    }]
  }
}

output runnerName string = runner.name
