targetScope = 'resourceGroup'

param location string = 'swedencentral'
param name string
@allowed(['bootstrap', 'migrate', 'probe', 'verify-cas', 'verify-persistence'])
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
param persistenceProbeReference string = 'DATASTORE-PROBE-20261204'

resource runner 'Microsoft.ContainerInstance/containerGroups@2023-05-01' = {
  name: name
  location: location
  tags: { 'data-classification': 'synthetic-only', 'not-production': 'true', purpose: 'datastore-validation' }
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
        command: ['node', 'src/storage/command.ts', command]
        resources: { requests: { cpu: 1, memoryInGB: 1 } }
        environmentVariables: [
          { name: 'AZURE_SQL_SERVER', value: sqlServer }
          { name: 'AZURE_SQL_DATABASE', value: 'procurement' }
          { name: 'AZURE_SQL_SECONDARY_SERVER', value: secondaryServer }
          { name: 'AZURE_CLIENT_ID', value: clientId }
          { name: 'RUNTIME_CLIENT_ID', value: runtimeClientId }
          { name: 'MIGRATION_CLIENT_ID', value: migrationClientId }
          { name: 'ALLOW_SQL_BOOTSTRAP', value: command == 'bootstrap' ? 'true' : 'false' }
          { name: 'RELEASE_IMAGE', value: image }
          { name: 'PERSISTENCE_PROBE_REFERENCE', value: persistenceProbeReference }
        ]
      }
    }]
  }
}

output runnerName string = runner.name
