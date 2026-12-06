targetScope = 'resourceGroup'

// Grants the data scope's runtime identity what it needs in the release scope: the synthetic access key from each Key
// Vault and telemetry publishing to each Application Insights component. Deployed by the data custodian, whose
// assignment rights in the release scope are constrained to exactly these two roles (see the README bootstrap section).
param principalId string
param vaultNames string[]
param insightsNames string[]

var secretsUser = subscriptionResourceId('Microsoft.Authorization/roleDefinitions', '4633458b-17de-408a-b874-0445c86b69e6')
var metricsPublisher = subscriptionResourceId('Microsoft.Authorization/roleDefinitions', '3913510d-42f4-4e42-8a64-420c390055eb')

resource vaults 'Microsoft.KeyVault/vaults@2023-07-01' existing = [for name in vaultNames: {
  name: name
}]

resource insights 'Microsoft.Insights/components@2020-02-02' existing = [for name in insightsNames: {
  name: name
}]

// Same names as the Key Vault module's and the monitoring module's own assignments, so an existing grant is updated in place.
resource secretsGrants 'Microsoft.Authorization/roleAssignments@2022-04-01' = [for (name, i) in vaultNames: {
  name: guid(vaults[i].id, principalId, secretsUser)
  scope: vaults[i]
  properties: { principalId: principalId, principalType: 'ServicePrincipal', roleDefinitionId: secretsUser }
}]

resource publisherGrants 'Microsoft.Authorization/roleAssignments@2022-04-01' = [for (name, i) in insightsNames: {
  name: guid(insights[i].id, principalId, metricsPublisher)
  scope: insights[i]
  properties: { principalId: principalId, principalType: 'ServicePrincipal', roleDefinitionId: metricsPublisher }
}]
