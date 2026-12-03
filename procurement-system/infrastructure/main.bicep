targetScope = 'subscription'

@description('Synthetic environment name; real production is deliberately excluded.')
@allowed([
  'test'
  'qualification'
  'prod-sim'
])
param environmentName string

@description('Synthetic image digest. Supply only an attested digest; tags are forbidden.')
param imageDigest string

@description('Primary synthetic qualification region.')
param primaryLocation string = 'swedencentral'

@description('Warm standby synthetic qualification region.')
param standbyLocation string = 'westeurope'

param applicationName string = 'procurement-${environmentName}'

var locations = {
  primary: 'Sweden Central'
  standby: 'West Europe'
}

resource resourceGroup 'Microsoft.Resources/resourceGroups@2024-11-01' = {
  name: 'rg-${applicationName}-synthetic'
  location: primaryLocation
  tags: {
    syntheticOnly: 'true'
    procurementData: 'none'
    liveXRoad: 'false'
  }
}

resource logAnalytics 'Microsoft.OperationalInsights/workspaces@2023-09-01' = {
  name: 'log-${applicationName}'
  location: primaryLocation
  properties: {
    retentionInDays: 30
  }
  scope: resourceGroup
}

resource runtimeIdentity 'Microsoft.ManagedIdentity/userAssignedIdentities@2023-01-31' = {
  name: 'id-${environmentName}-runtime'
  location: primaryLocation
  scope: resourceGroup
}

resource migrationIdentity 'Microsoft.ManagedIdentity/userAssignedIdentities@2023-01-31' = {
  name: 'id-${environmentName}-migration'
  location: primaryLocation
  scope: resourceGroup
}

resource primaryVault 'Microsoft.KeyVault/vaults@2023-07-01' = {
  name: take('kv-${environmentName}-p-${uniqueString(resourceGroup.id)}', 24)
  location: primaryLocation
  properties: {
    tenantId: subscription().tenantId
    sku: {
      family: 'A'
      name: 'standard'
    }
    enableRbacAuthorization: true
    enablePurgeProtection: true
  }
  scope: resourceGroup
}

resource standbyVault 'Microsoft.KeyVault/vaults@2023-07-01' = {
  name: take('kv-${environmentName}-s-${uniqueString(resourceGroup.id)}', 24)
  location: standbyLocation
  properties: {
    tenantId: subscription().tenantId
    sku: {
      family: 'A'
      name: 'standard'
    }
    enableRbacAuthorization: true
    enablePurgeProtection: true
  }
  scope: resourceGroup
}

resource containerAppEnvironment 'Microsoft.App/managedEnvironments@2024-10-02-preview' = {
  name: 'cae-${applicationName}-primary'
  location: primaryLocation
  properties: {
    appLogsConfiguration: {
      destination: 'log-analytics'
      logAnalyticsConfiguration: {
        customerId: logAnalytics.properties.customerId
        sharedKey: logAnalytics.listKeys().primarySharedKey
      }
    }
  }
  scope: resourceGroup
}

resource containerApp 'Microsoft.App/containerApps@2024-10-02-preview' = {
  name: 'ca-${applicationName}'
  location: primaryLocation
  identity: {
    type: 'UserAssigned'
    userAssignedIdentities: {
      '${runtimeIdentity.id}': {}
    }
  }
  properties: {
    managedEnvironmentId: containerAppEnvironment.id
    configuration: {
      ingress: {
        external: false
        targetPort: 3000
      }
      registries: []
    }
    template: {
      containers: [
        {
          name: 'officer-workspace'
          image: imageDigest
          env: [
            { name: 'PORT', value: '3000' }
            { name: 'SYNTHETIC_ONLY', value: 'true' }
            { name: 'REAL_RIA_CONNECTION', value: 'false' }
          ]
        }
      ]
    }
  }
  scope: resourceGroup
}

output topology object = locations
output runtimeIdentityId string = runtimeIdentity.id
output migrationIdentityId string = migrationIdentity.id
output primaryVaultId string = primaryVault.id
output standbyVaultId string = standbyVault.id
output deployedImageDigest string = imageDigest
