using 'data.bicep'

// The data custodian's parameters, read from the same variables the release scope uses (main.parameters.json) plus
// the data-only ones. The promotion sets PROCUREMENT_DEPLOYMENT_PHASE and the release identifiers for each phase.
param environmentName = readEnvironmentVariable('AZURE_ENV_NAME')
param releaseResourceGroupName = readEnvironmentVariable('PROCUREMENT_RELEASE_RESOURCE_GROUP')
param costCenter = readEnvironmentVariable('PROCUREMENT_COST_CENTER', 'procurement-synthetic')
param owner = readEnvironmentVariable('PROCUREMENT_RESOURCE_OWNER', 'JoranBergfeld')
param primaryLocation = readEnvironmentVariable('AZURE_LOCATION', 'swedencentral')
param imageReference = readEnvironmentVariable('PROCUREMENT_IMAGE_REFERENCE')
param agentVersion = readEnvironmentVariable('PROCUREMENT_AGENT_VERSION')
param containerRegistryResourceId = readEnvironmentVariable('PROCUREMENT_REGISTRY_RESOURCE_ID')
param sqlAdminGroupId = readEnvironmentVariable('PROCUREMENT_SQL_ADMIN_GROUP_ID')
param sqlAdminGroupName = readEnvironmentVariable('PROCUREMENT_SQL_ADMIN_GROUP_NAME')
param evidenceRegistryLoginServer = readEnvironmentVariable('PROCUREMENT_EVIDENCE_REGISTRY_LOGIN_SERVER', '')
param foundryOpenAiEndpoint = readEnvironmentVariable('PROCUREMENT_FOUNDRY_OPENAI_ENDPOINT', '')
param deploymentPhase = readEnvironmentVariable('PROCUREMENT_DEPLOYMENT_PHASE', 'application')
param frontDoorOriginMode = readEnvironmentVariable('PROCUREMENT_FRONT_DOOR_ORIGIN_MODE', 'disabled')
param frontDoorId = readEnvironmentVariable('PROCUREMENT_FRONT_DOOR_ID', '')
param authMode = readEnvironmentVariable('PROCUREMENT_AUTH_MODE', 'mock')
param entraClientId = readEnvironmentVariable('PROCUREMENT_ENTRA_CLIENT_ID', '')
param publicBaseUrl = readEnvironmentVariable('PROCUREMENT_PUBLIC_BASE_URL', '')
param entraBootstrapPlatformAdminOid = readEnvironmentVariable('PROCUREMENT_ENTRA_BOOTSTRAP_ADMIN_OID', '')
param entraPrivilegedMfa = readEnvironmentVariable('PROCUREMENT_ENTRA_PRIVILEGED_MFA', 'tenant-policy')
