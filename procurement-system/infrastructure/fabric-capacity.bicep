// Synthetic-only Fabric capacity for KPI analytics. Fabric is rebuildable analytics,
// never the authoritative workflow or evidence store. ARM creates the capacity in the
// Active state; scripts/fabric-kpis.mjs suspends it after every publish so it is billed
// only while a run is in progress.
@description('Capacity name: lowercase letters and digits only.')
@minLength(3)
@maxLength(63)
param capacityName string = 'procurementkpisynthetic'

@description('Only the qualified primary region is permitted.')
@allowed([
  'swedencentral'
])
param location string = 'swedencentral'

@minLength(1)
param costCenter string = 'procurement-synthetic'
@minLength(1)
param owner string = 'JoranBergfeld'

@description('The smallest Fabric SKU; larger SKUs need a new cost approval.')
@allowed([
  'F2'
])
param skuName string = 'F2'

@description('Entra user principal names or object IDs of the capacity administrators.')
@minLength(1)
param administrators array

resource capacity 'Microsoft.Fabric/capacities@2023-11-01' = {
  name: capacityName
  location: location
  sku: {
    name: skuName
    tier: 'Fabric'
  }
  properties: {
    administration: {
      members: administrators
    }
  }
  tags: {
    'cost-center': costCenter
    owner: owner
    data: 'synthetic-only'
    purpose: 'procurement-kpi-reporting'
    authoritative: 'false'
  }
}

output capacityId string = capacity.id
output capacityName string = capacity.name
