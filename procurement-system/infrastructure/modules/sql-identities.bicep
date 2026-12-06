targetScope = 'resourceGroup'

// The SQL-capable identities. They live only in the data resource group: whoever can attach one to a job or app, or
// start a job that holds one, can obtain its SQL token, so the release identity holds no role in this scope.
param location string
param resourceNames object
param tags object
param deployRetention bool = false

module runtimeIdentity 'br/public:avm/res/managed-identity/user-assigned-identity:0.6.0' = {
  name: 'id-runtime'
  params: { name: resourceNames.runtime, location: location, tags: tags }
}

// SQL bootstrap grants only the procurement schema's DDL and migration ledger access.
module migrationIdentity 'br/public:avm/res/managed-identity/user-assigned-identity:0.6.0' = {
  name: 'id-migration'
  params: { name: resourceNames.migration, location: location, tags: tags }
}

module bootstrapIdentity 'br/public:avm/res/managed-identity/user-assigned-identity:0.6.0' = {
  name: 'id-bootstrap'
  params: { name: resourceNames.bootstrap, location: location, tags: tags }
}

// Opt-in: only the scheduled case-ledger retention job holds it; bootstrap makes it a procurement_retention member.
module retentionIdentity 'br/public:avm/res/managed-identity/user-assigned-identity:0.6.0' = if (deployRetention) {
  name: 'id-retention'
  params: { name: resourceNames.retention, location: location, tags: tags }
}

output runtimeIdentityId string = runtimeIdentity.outputs.resourceId
output runtimePrincipalId string = runtimeIdentity.outputs.principalId
output runtimeClientId string = runtimeIdentity.outputs.clientId
output migrationIdentityId string = migrationIdentity.outputs.resourceId
output migrationPrincipalId string = migrationIdentity.outputs.principalId
output migrationClientId string = migrationIdentity.outputs.clientId
output bootstrapIdentityId string = bootstrapIdentity.outputs.resourceId
output bootstrapPrincipalId string = bootstrapIdentity.outputs.principalId
output bootstrapClientId string = bootstrapIdentity.outputs.clientId
output retentionIdentityId string = deployRetention ? retentionIdentity!.outputs.resourceId : ''
output retentionPrincipalId string = deployRetention ? retentionIdentity!.outputs.principalId : ''
output retentionClientId string = deployRetention ? retentionIdentity!.outputs.clientId : ''
