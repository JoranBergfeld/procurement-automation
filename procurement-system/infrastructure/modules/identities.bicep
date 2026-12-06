targetScope = 'resourceGroup'

// Identities are created before the registry grants and the apps/jobs, so AcrPull exists before the first image pull.
param environmentName string
param location string
param githubRepository string
param resourceNames object
param tags object

var oidcSubject = 'repo:${githubRepository}:environment:${environmentName}'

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

module journeyIdentity 'br/public:avm/res/managed-identity/user-assigned-identity:0.6.0' = {
  name: 'id-journey'
  params: { name: resourceNames.journey, location: location, tags: tags }
}

module deploymentIdentity 'br/public:avm/res/managed-identity/user-assigned-identity:0.6.0' = {
  name: 'id-deployment'
  params: {
    name: resourceNames.deployment
    location: location
    tags: tags
    federatedIdentityCredentials: [
      {
        name: 'github-environment-${environmentName}'
        issuer: 'https://token.actions.githubusercontent.com'
        subject: oidcSubject
        audiences: ['api://AzureADTokenExchange']
      }
    ]
  }
}

output runtimeIdentityId string = runtimeIdentity.outputs.resourceId
output runtimePrincipalId string = runtimeIdentity.outputs.principalId
output journeyIdentityId string = journeyIdentity.outputs.resourceId
output journeyPrincipalId string = journeyIdentity.outputs.principalId
output journeyClientId string = journeyIdentity.outputs.clientId
output deploymentPrincipalId string = deploymentIdentity.outputs.principalId
output deploymentClientId string = deploymentIdentity.outputs.clientId
output oidcSubject string = oidcSubject
output runtimeClientId string = runtimeIdentity.outputs.clientId
output migrationIdentityId string = migrationIdentity.outputs.resourceId
output migrationPrincipalId string = migrationIdentity.outputs.principalId
output migrationClientId string = migrationIdentity.outputs.clientId
output deploymentIdentityId string = deploymentIdentity.outputs.resourceId
output bootstrapIdentityId string = bootstrapIdentity.outputs.resourceId
output bootstrapPrincipalId string = bootstrapIdentity.outputs.principalId
output bootstrapClientId string = bootstrapIdentity.outputs.clientId
