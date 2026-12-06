targetScope = 'resourceGroup'

// The release scope holds only the journey identity, which has no SQL grant. The SQL-capable identities are created in
// the data resource group by sql-identities.bicep, and the release identity holds no role there.
param location string
param resourceNames object
param costCollection bool = false
param tags object

module journeyIdentity 'br/public:avm/res/managed-identity/user-assigned-identity:0.6.0' = {
  name: 'id-journey'
  params: { name: resourceNames.journey, location: location, tags: tags }
}

// Reads this resource group's cost only; exists only while the gated cost alerts are enabled.
module costIdentity 'br/public:avm/res/managed-identity/user-assigned-identity:0.6.0' = if (costCollection) {
  name: 'id-cost'
  params: { name: resourceNames.cost, location: location, tags: tags }
}

output journeyIdentityId string = journeyIdentity.outputs.resourceId
output journeyPrincipalId string = journeyIdentity.outputs.principalId
output journeyClientId string = journeyIdentity.outputs.clientId
output costIdentityId string = costCollection ? costIdentity!.outputs.resourceId : ''
output costPrincipalId string = costCollection ? costIdentity!.outputs.principalId : ''
output costClientId string = costCollection ? costIdentity!.outputs.clientId : ''
