<#
.SYNOPSIS
    Fails if either SRE Agent identity holds a role outside its read-only procurement scope (issue #133).
.DESCRIPTION
    Lists every Azure role assignment of the agent's system-assigned and user-assigned identities,
    including inherited ones, and fails on any role other than Reader, Monitoring Reader or
    Log Analytics Reader, or on any scope other than the monitored procurement resource groups
    in sre-agent.parameters.json. Read-only; changes nothing.
#>
param(
    [Parameter(Mandatory)] [string] $SubscriptionId,
    [string] $ResourceGroupName = (Get-Content (Join-Path $PSScriptRoot '..\sre-agent.parameters.json') -Raw | ConvertFrom-Json).parameters.resourceGroupName.value,
    [string] $AgentName = (Get-Content (Join-Path $PSScriptRoot '..\sre-agent.parameters.json') -Raw | ConvertFrom-Json).parameters.agentName.value,
    [string] $ParametersFile = (Join-Path $PSScriptRoot '..\sre-agent.parameters.json')
)
$ErrorActionPreference = 'Stop'
$allowedRoles = @('Reader', 'Monitoring Reader', 'Log Analytics Reader')
$allowedGroups = (Get-Content $ParametersFile -Raw | ConvertFrom-Json).parameters.monitoredResourceGroups.value |
    ForEach-Object { "/subscriptions/$SubscriptionId/resourcegroups/$_".ToLowerInvariant() }

$agentId = "/subscriptions/$SubscriptionId/resourceGroups/$ResourceGroupName/providers/Microsoft.App/agents/$AgentName"
$identity = az resource show --ids $agentId --api-version 2025-05-01-preview --query identity -o json | ConvertFrom-Json
if ($LASTEXITCODE -ne 0) { throw "Could not read the agent identity." }
$principals = @($identity.principalId) + @($identity.userAssignedIdentities.PSObject.Properties.Value.principalId) | Where-Object { $_ }
if ($principals.Count -lt 1) { throw "The agent has no managed identity." }

$violations = @()
foreach ($principal in $principals) {
    $assignments = az role assignment list --assignee $principal --all --include-inherited --subscription $SubscriptionId -o json | ConvertFrom-Json
    if ($LASTEXITCODE -ne 0) { throw "Could not list role assignments for $principal." }
    foreach ($a in $assignments) {
        $scope = $a.scope.ToLowerInvariant()
        $line = "$principal $($a.roleDefinitionName) $($a.scope)"
        if ($allowedRoles -notcontains $a.roleDefinitionName -or $allowedGroups -notcontains $scope) {
            $violations += $line
        }
        else {
            Write-Output "ok        $line"
        }
    }
}
if ($violations) {
    $violations | ForEach-Object { Write-Output "VIOLATION $_" }
    throw "$($violations.Count) role assignment(s) exceed the agent's read-only procurement scope."
}
Write-Output "All $($principals.Count) agent identities are limited to read roles on $($allowedGroups.Count) procurement resource groups."
