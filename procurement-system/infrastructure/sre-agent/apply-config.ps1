<#
.SYNOPSIS
Applies the versioned data-plane configuration of the procurement SRE Agent (issue #133).

.DESCRIPTION
Deploy sre-agent.bicep first. This script then sets the monthly active-flow limit,
tool permissions, the safety prompt, the PreToolUse guard hook, the investigator
subagent and the code repository. It is idempotent. Before uploading the hook it
resolves the App Insights appIds and Log Analytics workspace IDs in the monitored
resource groups and writes them into the hook's query allowlist; rerun it after the
monitoring is redeployed.

-ConnectGitHub prompts for a fine-grained GitHub token limited to
JoranBergfeld/procurement-automation (Issues read/write, Contents read,
Metadata read). The token is sent only to the agent and is never written to disk
or output.

-EnableIncidentResponse connects the environment Application Insights resources
and Log Analytics workspace, makes Azure Monitor the incident platform and adds the
incident filter. The filter accepts only test alerts (titleContainsAny in config.json).
Use it only after the monitoring of issue #131 is deployed. Run
-DisableIncidentResponse to stop alert intake without deleting the agent.

.EXAMPLE
$env:AZURE_CONFIG_DIR = '<config dir>'
./apply-config.ps1 -SubscriptionId <subscription-id>

.EXAMPLE
./apply-config.ps1 -SubscriptionId <id> -ConnectGitHub

.EXAMPLE
./apply-config.ps1 -SubscriptionId <id> -EnableIncidentResponse `
  -ApplicationInsightsResourceIds <tst id> `
  -LogAnalyticsWorkspaceResourceId <tst workspace id>
#>
[CmdletBinding(DefaultParameterSetName = 'Base')]
param(
    [Parameter(Mandatory)] [string] $SubscriptionId,
    [string] $ResourceGroupName = (Get-Content (Join-Path $PSScriptRoot '..\sre-agent.parameters.json') -Raw | ConvertFrom-Json).parameters.resourceGroupName.value,
    [string] $AgentName = (Get-Content (Join-Path $PSScriptRoot '..\sre-agent.parameters.json') -Raw | ConvertFrom-Json).parameters.agentName.value,
    [switch] $ConnectGitHub,
    [Parameter(ParameterSetName = 'Enable', Mandatory)] [switch] $EnableIncidentResponse,
    [Parameter(ParameterSetName = 'Enable', Mandatory)] [string[]] $ApplicationInsightsResourceIds,
    [Parameter(ParameterSetName = 'Enable', Mandatory)] [string] $LogAnalyticsWorkspaceResourceId,
    [Parameter(ParameterSetName = 'Disable', Mandatory)] [switch] $DisableIncidentResponse
)

$ErrorActionPreference = 'Stop'
$configDir = $PSScriptRoot
$config = Get-Content (Join-Path $configDir 'config.json') -Raw | ConvertFrom-Json
$agentId = "/subscriptions/$SubscriptionId/resourceGroups/$ResourceGroupName/providers/Microsoft.App/agents/$AgentName"
$armPreview = '2025-05-01-preview'

function Get-Token([string] $resource) {
    $token = az account get-access-token --resource $resource --subscription $SubscriptionId --query accessToken -o tsv
    if ($LASTEXITCODE -ne 0 -or -not $token) { throw "Could not get a token for $resource. Run az login." }
    return $token
}

$armHeaders = @{ Authorization = "Bearer $(Get-Token 'https://management.azure.com/')" }
$planeHeaders = @{ Authorization = "Bearer $(Get-Token 'https://azuresre.dev')" }

function Invoke-Arm([string] $method, [string] $path, $body, [string] $apiVersion = $armPreview) {
    $uri = "https://management.azure.com$path`?api-version=$apiVersion"
    $json = if ($null -ne $body) { $body | ConvertTo-Json -Depth 20 } else { $null }
    Invoke-RestMethod -Method $method -Uri $uri -Headers $armHeaders -ContentType 'application/json' -Body $json
}

$agent = Invoke-Arm GET $agentId $null
$endpoint = $agent.properties.agentEndpoint.TrimEnd('/')
if (-not $endpoint) { throw "Agent $AgentName has no endpoint yet." }

# ARM rejects child writes while the agent is still applying a previous PATCH.
function Wait-AgentReady {
    for ($i = 0; $i -lt 40; $i++) {
        $state = (Invoke-Arm GET $agentId $null).properties.provisioningState
        if ($state -eq 'Succeeded') { return }
        if ($state -eq 'Failed') { throw "Agent $AgentName provisioning failed." }
        Start-Sleep -Seconds 15
    }
    throw "Agent $AgentName did not reach Succeeded."
}

function Invoke-Plane([string] $method, [string] $path, $body, [hashtable] $extraHeaders = @{}, [int] $retries = 1) {
    $headers = $planeHeaders + $extraHeaders
    $json = if ($null -ne $body) { $body | ConvertTo-Json -Depth 20 } else { $null }
    for ($attempt = 1; ; $attempt++) {
        try {
            return Invoke-RestMethod -Method $method -Uri "$endpoint$path" -Headers $headers -ContentType 'application/json' -Body $json
        } catch {
            if ($attempt -ge $retries) { throw }
            Start-Sleep -Seconds 15
        }
    }
}

function Set-Extended([string] $kind, [string] $name, [string] $type, $properties) {
    $body = @{ name = $name; type = $type; tags = @(); properties = $properties }
    Invoke-Plane PUT "/api/v2/extendedAgent/$kind/$([uri]::EscapeDataString($name))" $body -retries 3 | Out-Null
    Write-Host "Applied $kind/$name"
}

# The guard denies queries by appId or workspace ID unless the ID belongs to a
# monitored group. The IDs change with each deployment, so they are resolved here
# rather than committed; re-run this script after monitoring is redeployed.
$queryIdsLine = 'QUERY_IDS = set()  # apply-config.ps1 replaces this line at upload time.'
function Get-QueryIdsLine {
    $parameters = Get-Content (Join-Path $configDir '..' 'sre-agent.parameters.json') -Raw | ConvertFrom-Json
    $ids = foreach ($group in $parameters.parameters.monitoredResourceGroups.value) {
        $base = "/subscriptions/$SubscriptionId/resourceGroups/$group/providers"
        try {
            (Invoke-Arm GET "$base/Microsoft.Insights/components" $null '2020-02-02').value.properties.AppId
            (Invoke-Arm GET "$base/Microsoft.OperationalInsights/workspaces" $null '2022-10-01').value.properties.customerId
        } catch {
            Write-Host "No query IDs from $group ($($_.Exception.Response.StatusCode))"
        }
    }
    $ids = @($ids | Where-Object { $_ -match '^[0-9a-fA-F-]{36}$' } | ForEach-Object { $_.ToLowerInvariant() } | Sort-Object -Unique)
    Write-Host "Guard query IDs: $($ids.Count) App Insights and Log Analytics IDs in the monitored groups"
    if (-not $ids) { return 'QUERY_IDS = set()' }
    return 'QUERY_IDS = {' + (($ids | ForEach-Object { "`"$_`"" }) -join ', ') + '}'
}

# Active-flow budget. The 2026-07-01 API does not expose this property yet.
Invoke-Arm PATCH $agentId @{ properties = @{ monthlyAgentUnitLimit = [int] $config.monthlyAgentUnitLimit } } | Out-Null
Write-Host "Monthly agent unit limit: $($config.monthlyAgentUnitLimit)"

# Tool permissions.
$etag = '*'
try {
    $existing = Invoke-WebRequest -Method GET -Uri "$endpoint/api/v2/agent/settings/global" -Headers $planeHeaders
    if ($existing.Headers.ETag) { $etag = [string] $existing.Headers.ETag }
} catch { }
$permissions = @{ permissions = @{
    allow = @($config.toolPermissions.allow)
    ask   = @($config.toolPermissions.ask)
    deny  = @($config.toolPermissions.deny)
} }
Invoke-Plane PUT '/api/v2/agent/settings/global' $permissions @{ 'If-Match' = $etag } | Out-Null
Write-Host 'Applied tool permissions'

foreach ($prompt in $config.commonPrompts) {
    Set-Extended 'commonprompts' $prompt.name 'CommonPrompt' $prompt.properties
}

foreach ($hook in $config.hooks) {
    $props = $hook.properties | ConvertTo-Json -Depth 20 | ConvertFrom-Json -AsHashtable
    $props.hook.script = Get-Content (Join-Path $configDir $props.hook.scriptFile) -Raw
    $props.hook.Remove('scriptFile')
    if ($props.hook.script.Contains($queryIdsLine)) {
        $props.hook.script = $props.hook.script.Replace($queryIdsLine, (Get-QueryIdsLine))
    }
    Set-Extended 'hooks' $hook.name 'GlobalHook' $props
}

foreach ($subagent in $config.subagents) {
    $props = $subagent.properties | ConvertTo-Json -Depth 20 | ConvertFrom-Json -AsHashtable
    $props.instructions = Get-Content (Join-Path $configDir $props.instructionsFile) -Raw
    $props.Remove('instructionsFile')
    Set-Extended 'agents' $subagent.name 'ExtendedAgent' $props
}

foreach ($repo in $config.repos) {
    $body = @{ name = $repo.name; type = 'CodeRepo'; properties = $repo.properties }
    Invoke-Plane PUT "/api/v2/repos/$([uri]::EscapeDataString($repo.name))" $body -retries 3 | Out-Null
    Write-Host "Applied repo/$($repo.name)"
}

if ($ConnectGitHub) {
    $secure = Read-Host 'Fine-grained GitHub token for JoranBergfeld/procurement-automation only' -AsSecureString
    $pat = [Net.NetworkCredential]::new('', $secure).Password
    try {
        Invoke-Plane PUT '/api/v2/github/domains/github_com' @{ AuthType = 'Pat'; Pat = $pat } | Out-Null
    } finally {
        $pat = $null
    }
    Write-Host 'Connected GitHub with a repository-scoped token'
}

$filter = $config.incidentResponse.filter
if ($EnableIncidentResponse) {
    $sources = @($ApplicationInsightsResourceIds | ForEach-Object {
        $component = Invoke-Arm GET $_ $null '2020-02-02'
        @{ name = "appi-$($component.name)"; type = 'AppInsights'; id = $_; appId = $component.properties.AppId }
    }) + @{ name = 'law-procurement'; type = 'LogAnalytics'; id = $LogAnalyticsWorkspaceResourceId; appId = $null }
    foreach ($source in $sources) {
        Wait-AgentReady
        $extended = @{ armResourceId = $source.id; resource = @{ name = ($source.id -split '/')[-1] } }
        if ($source.appId) { $extended.appId = $source.appId }
        Invoke-Arm PUT "$agentId/connectors/$($source.name)" @{ properties = @{
            dataConnectorType = $source.type; dataSource = $source.id; extendedProperties = $extended; identity = 'system'
        } } | Out-Null
        Write-Host "Connected $($source.type) $($source.id)"
    }
    Wait-AgentReady
    Invoke-Arm PATCH $agentId @{ properties = @{ incidentManagementConfiguration = @{
        type = 'AzMonitor'; connectionName = $config.incidentResponse.connectionName
    } } } | Out-Null
    Write-Host 'Incident platform: Azure Monitor. Waiting for it to initialise.'
    Wait-AgentReady
    for ($i = 0; $i -lt 30; $i++) {
        $platform = (Invoke-Plane GET '/api/v1/incidentplayground/incidentPlatformType' $null).incidentPlatformType
        if ($platform -eq 'AzMonitor') { break }
        Start-Sleep -Seconds 10
    }
    if ($platform -ne 'AzMonitor') { throw "The agent runtime still reports incident platform '$platform'. Re-run later." }
    # ARM incidentFilters are restricted to internal tenants; the data plane accepts them.
    Set-Extended 'incidentFilters' $filter.name 'IncidentFilter' $filter.properties
}

if ($DisableIncidentResponse) {
    try {
        Invoke-Plane DELETE "/api/v2/extendedAgent/incidentFilters/$([uri]::EscapeDataString($filter.name))" $null | Out-Null
    } catch { Write-Warning "Incident filter not removed: $($_.Exception.Message)" }
    Invoke-Arm PATCH $agentId @{ properties = @{ incidentManagementConfiguration = @{ type = 'None'; connectionName = '' } } } | Out-Null
    Write-Host 'Incident intake disabled. Azure Monitor action groups still notify humans.'
}
