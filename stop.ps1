# Stops the verified local service through its own API. Never kills a PID.
[CmdletBinding()]
param()

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
$bridgeUrl = 'http://127.0.0.1:47831'

try {
    $bridgeHealth = $null
    try { $bridgeHealth = Invoke-RestMethod -Uri "$bridgeUrl/api/health" -Method Get -TimeoutSec 2 -ErrorAction Stop }
    catch {
        Write-Host 'Product Bridge is not responding on port 47831. No process was stopped.'
        exit 0
    }
    if ($bridgeHealth.app -ne 'product-bridge-local') {
        throw 'Port 47831 is not Product Bridge. Refusing to stop another application.'
    }
    $bridgeState = Invoke-RestMethod -Uri "$bridgeUrl/api/state" -Method Get -TimeoutSec 3
    $bridgeExpectedData = [System.IO.Path]::GetFullPath((Join-Path -Path $PSScriptRoot -ChildPath 'data'))
    if (-not [StringComparer]::OrdinalIgnoreCase.Equals([System.IO.Path]::GetFullPath($bridgeState.settings.dataPath), $bridgeExpectedData)) {
        throw 'Another copy of Product Bridge is running from a different data folder. Stop it using that copy of stop.cmd.'
    }
    if (-not $bridgeState.csrfToken -or $bridgeState.csrfToken -isnot [string]) {
        throw 'The local service did not provide a valid session token. Refresh the app and retry.'
    }
    $bridgeStopped = Invoke-RestMethod -Uri "$bridgeUrl/api/shutdown" -Method Post -TimeoutSec 5 -ContentType 'application/json' -Headers @{ 'X-App-Token' = $bridgeState.csrfToken } -Body '{}'
    if ($bridgeStopped.stopped -ne $true) { throw 'The service did not confirm shutdown. No PID was killed.' }
    Write-Host 'Product Bridge accepted the shutdown request. Your saved product data remains in the data folder.'
    Write-Host 'The Ozon API key in the service process is cleared when the process exits.'
    exit 0
} catch {
    Write-Host ("ERROR: " + $_.Exception.Message) -ForegroundColor Red
    exit 1
}
