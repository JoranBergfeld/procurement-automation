targetScope = 'resourceGroup'

param location string
param agentName string
param tags object

resource identity 'Microsoft.ManagedIdentity/userAssignedIdentities@2024-11-30' = {
  name: 'id-${agentName}'
  location: location
  tags: tags
}

output identityId string = identity.id
output principalId string = identity.properties.principalId
