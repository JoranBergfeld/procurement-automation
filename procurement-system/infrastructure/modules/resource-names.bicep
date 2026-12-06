@export()
func environmentAbbreviation(environmentName string) string => {
  test: 'tst'
  qualification: 'qual'
  'prod-sim': 'psim'
}[environmentName]

@export()
func freshResourceName(type string, environmentName string, role string, suffix string) string =>
  '${type}-procurement-${environmentAbbreviation(environmentName)}${empty(role) ? '' : '-${role}'}-${suffix}'

@export()
func environmentResourceNames(environmentName string, locations string[], suffix string, adoption object) object => {
  identities: {
    runtime: empty(adoption) ? freshResourceName('id', environmentName, 'runtime', suffix) : 'id-procurement-${environmentAbbreviation(environmentName)}-runtime'
    migration: empty(adoption) ? freshResourceName('id', environmentName, 'migration', suffix) : 'id-procurement-${environmentAbbreviation(environmentName)}-migration'
    bootstrap: empty(adoption) ? freshResourceName('id', environmentName, 'bootstrap', suffix) : 'id-procurement-${environmentAbbreviation(environmentName)}-bootstrap'
    retention: empty(adoption) ? freshResourceName('id', environmentName, 'retention', suffix) : 'id-procurement-${environmentAbbreviation(environmentName)}-retention'
    journey: empty(adoption) ? freshResourceName('id', environmentName, 'journey', suffix) : 'id-procurement-${environmentAbbreviation(environmentName)}-journey'
    cost: empty(adoption) ? freshResourceName('id', environmentName, 'cost', suffix) : 'id-procurement-${environmentAbbreviation(environmentName)}-cost'
  }
  regions: map(range(0, length(locations)), i => {
    network: empty(adoption) ? freshResourceName('vnet', environmentName, locations[i], suffix) : 'vnet-procurement-${environmentAbbreviation(environmentName)}-${locations[i]}'
    workspace: empty(adoption) ? freshResourceName('log', environmentName, i == 0 ? 'pri' : 'sby', suffix) : 'log-procurement-${environmentAbbreviation(environmentName)}-${adoption.suffix}${i == 0 ? '' : '-sby'}'
    monitoringPrefix: empty(adoption) ? 'procurement-${environmentAbbreviation(environmentName)}-${i == 0 ? 'pri' : 'sby'}' : 'procurement-${environmentAbbreviation(environmentName)}-${adoption.suffix}${i == 0 ? '' : '-sby'}'
    monitoringSuffix: empty(adoption) ? suffix : ''
    vault: empty(adoption) ? 'kvproc${environmentAbbreviation(environmentName)}${i == 0 ? 'pri' : 'sby'}${suffix}' : 'kvproc${environmentAbbreviation(environmentName)}${i == 0 ? 'pri' : 'sby'}${adoption.suffix}'
    vaultPrivateEndpoint: empty(adoption) ? 'pe-kvproc${environmentAbbreviation(environmentName)}${i == 0 ? 'pri' : 'sby'}${suffix}' : 'pep-kvproc${environmentAbbreviation(environmentName)}${i == 0 ? 'pri' : 'sby'}${adoption.suffix}-vault-0'
    containerEnvironment: empty(adoption) ? freshResourceName('cae', environmentName, i == 0 ? 'pri' : 'sby', suffix) : 'cae-procurement-${environmentAbbreviation(environmentName)}-${i == 0 ? 'pri' : 'sby'}'
    app: empty(adoption) ? freshResourceName('ca', environmentName, i == 0 ? 'pri' : 'sby', suffix) : 'ca-procurement-${environmentAbbreviation(environmentName)}-${i == 0 ? 'pri' : 'sby'}'
    journeyJob: empty(adoption) ? freshResourceName('job-j', environmentName, i == 0 ? 'pri' : 'sby', suffix) : 'job-procurement-${environmentAbbreviation(environmentName)}-${i == 0 ? 'pri' : 'sby'}-journey'
    campaignJob: empty(adoption) ? freshResourceName('job-c', environmentName, i == 0 ? 'pri' : 'sby', suffix) : 'job-procurement-${environmentAbbreviation(environmentName)}-${i == 0 ? 'pri' : 'sby'}-tenders'
    monitoringJob: empty(adoption) ? freshResourceName('job-m', environmentName, i == 0 ? 'pri' : 'sby', suffix) : 'job-procurement-${environmentAbbreviation(environmentName)}-${i == 0 ? 'pri' : 'sby'}-monitor'
        healthJob: empty(adoption) ? freshResourceName('job-h', environmentName, i == 0 ? 'pri' : 'sby', suffix) : 'job-procurement-${environmentAbbreviation(environmentName)}-${i == 0 ? 'pri' : 'sby'}-health'
  })
  sqlServers: map(range(0, length(locations)), i =>
    empty(adoption) ? freshResourceName('sql', environmentName, i == 0 ? 'pri' : 'sby', suffix) : 'sql-procurement-${environmentAbbreviation(environmentName)}-${i == 0 ? 'pri' : 'sby'}-${i == 0 ? adoption.suffix : adoption.secondarySqlSuffix}')
  sqlFailoverGroup: empty(adoption) ? freshResourceName('sql', environmentName, 'fog', suffix) : 'sql-procurement-${environmentAbbreviation(environmentName)}-fog'
  storageJobs: {
    bootstrap: empty(adoption) ? freshResourceName('job-b', environmentName, '', suffix) : 'job-procurement-${environmentAbbreviation(environmentName)}-bootstrap'
    migrate: empty(adoption) ? freshResourceName('job-s', environmentName, '', suffix) : 'job-procurement-${environmentAbbreviation(environmentName)}-migrate'
    'probe-rt': empty(adoption) ? freshResourceName('job-pr', environmentName, '', suffix) : 'job-procurement-${environmentAbbreviation(environmentName)}-probe-rt'
    'probe-mig': empty(adoption) ? freshResourceName('job-pm', environmentName, '', suffix) : 'job-procurement-${environmentAbbreviation(environmentName)}-probe-mig'
    retention: empty(adoption) ? freshResourceName('job-r', environmentName, '', suffix) : 'job-procurement-${environmentAbbreviation(environmentName)}-retention'
  }
  actionGroup: empty(adoption) ? freshResourceName('ag', environmentName, 'owner', suffix) : 'ag-procurement-${environmentAbbreviation(environmentName)}-${adoption.suffix}-owner'
  costJob: empty(adoption) ? freshResourceName('job-c', environmentName, '', suffix) : 'job-procurement-${environmentAbbreviation(environmentName)}-cost'
}
