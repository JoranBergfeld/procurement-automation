targetScope = 'resourceGroup'

// A private endpoint creates its network interface itself and copies none of the endpoint's tags (#156).
// Merge the cost allocation tags onto that interface without redeclaring it.
param networkInterfaceId string
param tags object

resource networkInterface 'Microsoft.Network/networkInterfaces@2024-05-01' existing = {
  name: last(split(networkInterfaceId, '/'))
}

resource networkInterfaceTags 'Microsoft.Resources/tags@2024-03-01' = {
  name: 'default'
  scope: networkInterface
  properties: { tags: union(networkInterface.?tags ?? {}, tags) }
}
