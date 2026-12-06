// Inference access for the promoted environments on the existing Foundry account (decision: foundry-agent-runtime).
// The runtime identity calls inference for the government agents; the journey identity calls it for the
// model-driven synthetic actors of the campaign; the release (CI) identity calls it for the campaign's ci-local
// profile, where the product and the actors run on the runner. Entra only: there are no keys to distribute.
//   az deployment group create --subscription <id> --resource-group rg-procurement-foundry-synthetic \
//     --template-file infrastructure/foundry-access.bicep
targetScope = 'resourceGroup'

@description('The Foundry account deployed by foundry.bicep in this resource group.')
param accountName string = loadJsonContent('shared-resources.json').foundry.accountName

param environments string[] = ['test', 'qualification', 'prod-sim']

var abbreviation = { test: 'tst', qualification: 'qual', 'prod-sim': 'psim' }
var cognitiveServicesOpenAiUser = '5e0bd9bd-7b93-4f28-af87-19fc36ad61bd'
var roles = ['runtime', 'journey', 'release']
var grants = [for index in range(0, length(environments) * length(roles)): {
  environment: environments[index / length(roles)]
  role: roles[index % length(roles)]
}]

resource account 'Microsoft.CognitiveServices/accounts@2025-06-01' existing = {
  name: accountName
}

resource identities 'Microsoft.ManagedIdentity/userAssignedIdentities@2023-01-31' existing = [for grant in grants: {
  // The runtime identity lives in the environment's owner-gated data scope (data.bicep), the others in the release scope.
  scope: resourceGroup(grant.role == 'runtime' ? 'rg-procurement-${grant.environment}-synthetic-data' : 'rg-procurement-${grant.environment}-synthetic')
  // Release identities are named by the full environment name; the template's own identities by its abbreviation.
  name: grant.role == 'release' ? 'id-procurement-${grant.environment}-release' : 'id-procurement-${abbreviation[grant.environment]}-${grant.role}'
}]

resource inferenceAccess 'Microsoft.Authorization/roleAssignments@2022-04-01' = [for (grant, i) in grants: {
  scope: account
  name: guid(account.id, grant.environment, grant.role, cognitiveServicesOpenAiUser)
  properties: {
    principalId: identities[i].properties.principalId
    principalType: 'ServicePrincipal'
    roleDefinitionId: subscriptionResourceId('Microsoft.Authorization/roleDefinitions', cognitiveServicesOpenAiUser)
  }
}]

output openAiEndpoint string = 'https://${accountName}.openai.azure.com/'
output grantedIdentities string[] = [for (grant, i) in grants: identities[i].name]
