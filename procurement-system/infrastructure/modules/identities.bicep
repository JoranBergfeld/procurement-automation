targetScope = 'resourceGroup'

// The release scope holds only the journey identity, which has no SQL grant. The SQL-capable identities are created in
// the data resource group by sql-identities.bicep, and the release identity holds no role there.
param location string
param resourceNames object
param tags object

module journeyIdentity 'br/public:avm/res/managed-identity/user-assigned-identity:0.6.0' = {
  name: 'id-journey'
  params: { name: resourceNames.journey, location: location, tags: tags }
}

output journeyIdentityId string = journeyIdentity.outputs.resourceId
output journeyPrincipalId string = journeyIdentity.outputs.principalId
output journeyClientId string = journeyIdentity.outputs.clientId