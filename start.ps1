# Local launcher. Uses an installed Node.js runtime; never downloads software.
[CmdletBinding()]
param([switch]$NoBrowser)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
$bridgeRoot = [System.IO.Path]::GetFullPath($PSScriptRoot)
$bridgeData = Join-Path -Path $bridgeRoot -ChildPath 'data'
$bridgeUrl = 'http://127.0.0.1:47831'

function Get-BridgeHealth {
    try {
        return Invoke-RestMethod -Uri "$bridgeUrl/api/health" -Method Get -TimeoutSec 2 -ErrorAction Stop
    } catch {
        return $null
    }
}

function Test-BridgePort {
    $bridgeClient = New-Object System.Net.Sockets.TcpClient
    try {
        $bridgePending = $bridgeClient.BeginConnect('127.0.0.1', 47831, $null, $null)
        if (-not $bridgePending.AsyncWaitHandle.WaitOne(800)) { return $false }
        $bridgeClient.EndConnect($bridgePending)
        return $true
    } catch {
        return $false
    } finally {
        $bridgeClient.Dispose()
    }
}

function Get-BridgeNode {
    $bridgeCandidates = @()
    $bridgeCommand = Get-Command -Name node.exe -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1
    if ($null -ne $bridgeCommand) { $bridgeCandidates += $bridgeCommand.Source }
    if ($env:USERPROFILE) {
        $bridgeCandidates += Join-Path -Path $env:USERPROFILE -ChildPath '.cache\codex-runtimes\codex-primary-runtime\dependencies\node\bin\node.exe'
    }
    foreach ($bridgeCandidate in ($bridgeCandidates | Select-Object -Unique)) {
        if (-not (Test-Path -LiteralPath $bridgeCandidate -PathType Leaf)) { continue }
        try {
            $bridgeVersion = (& $bridgeCandidate --version 2>$null | Select-Object -First 1)
            if ($LASTEXITCODE -eq 0 -and $bridgeVersion -match '^v(\d+)\.' -and [int]$Matches[1] -ge 20) {
                return [System.IO.Path]::GetFullPath($bridgeCandidate)
            }
        } catch { }
    }
    throw 'Node.js 20 or newer was not found. Install Node.js, or start this app from an environment where node.exe is available.'
}

function Open-BridgeBrowser {
    if (-not $NoBrowser) {
        try { Start-Process -FilePath $bridgeUrl | Out-Null }
        catch { Write-Warning "Browser could not be opened. Open $bridgeUrl manually." }
    }
}

try {
    $bridgeHealth = Get-BridgeHealth
    if ($null -ne $bridgeHealth -and $bridgeHealth.app -eq 'product-bridge-local') {
        $bridgeExisting = Invoke-RestMethod -Uri "$bridgeUrl/api/state" -Method Get -TimeoutSec 3
        if ($bridgeExisting.settings.dataPath -and -not [StringComparer]::OrdinalIgnoreCase.Equals([System.IO.Path]::GetFullPath($bridgeExisting.settings.dataPath), [System.IO.Path]::GetFullPath($bridgeData))) {
            throw "Product Bridge is already running from another data folder. Stop that copy first. Current folder: $($bridgeExisting.settings.dataPath)"
        }
        Write-Host "Product Bridge is already running: $bridgeUrl"
        Open-BridgeBrowser
        exit 0
    }
    if (Test-BridgePort) {
        throw 'Port 47831 is occupied by another application. Nothing was stopped. Close that application or contact its owner, then retry.'
    }

    $bridgeNode = Get-BridgeNode
    $bridgeServer = Join-Path -Path $bridgeRoot -ChildPath 'server.mjs'
    if (-not (Test-Path -LiteralPath $bridgeServer -PathType Leaf)) { throw 'server.mjs is missing. Extract the complete software folder and try again.' }
    New-Item -ItemType Directory -Path $bridgeData -Force | Out-Null
    $bridgeStamp = Get-Date -Format 'yyyyMMdd-HHmmss-fff'
    $bridgeOutput = Join-Path -Path $bridgeData -ChildPath "server-$bridgeStamp.log"
    $bridgeErrors = Join-Path -Path $bridgeData -ChildPath "server-$bridgeStamp.error.log"
    $env:PRODUCT_BRIDGE_PORT = '47831'
    $env:PRODUCT_BRIDGE_DATA = $bridgeData
    $bridgeProcess = Start-Process -FilePath $bridgeNode -ArgumentList @(('"' + $bridgeServer + '"')) -WorkingDirectory $bridgeRoot -WindowStyle Hidden -RedirectStandardOutput $bridgeOutput -RedirectStandardError $bridgeErrors -PassThru

    $bridgeReady = $false
    for ($bridgeAttempt = 0; $bridgeAttempt -lt 40; $bridgeAttempt++) {
        $bridgeProcess.Refresh()
        if ($bridgeProcess.HasExited) { break }
        $bridgeHealth = Get-BridgeHealth
        if ($null -ne $bridgeHealth -and $bridgeHealth.app -eq 'product-bridge-local') { $bridgeReady = $true; break }
        Start-Sleep -Milliseconds 250
    }
    if (-not $bridgeReady) {
        Write-Host "Startup logs: $bridgeOutput"
        Write-Host "Error logs:   $bridgeErrors"
        if (Test-Path -LiteralPath $bridgeErrors) { Get-Content -LiteralPath $bridgeErrors -Tail 12 | ForEach-Object { Write-Host $_ } }
        throw 'The local service did not become ready. Review the logs above. No unrelated process was stopped.'
    }
    Write-Host "Product Bridge is ready: $bridgeUrl"
    Write-Host "Data: $bridgeData"
    Write-Host 'Close the browser whenever you like. Double-click stop.cmd to stop the local service.'
    Open-BridgeBrowser
    exit 0
} catch {
    Write-Host ("ERROR: " + $_.Exception.Message) -ForegroundColor Red
    exit 1
}
