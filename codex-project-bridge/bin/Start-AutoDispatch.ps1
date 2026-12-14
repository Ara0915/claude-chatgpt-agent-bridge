param([switch]$CheckOnly)
$ErrorActionPreference = 'Stop'
$taskLaunch = Get-Content -LiteralPath (Join-Path $PSScriptRoot 'auto-launch.json') -Raw -Encoding UTF8 | ConvertFrom-Json
if (-not (Test-Path -LiteralPath $taskLaunch.nodeCommand -PathType Leaf)) { throw 'Node runtime not found. Run bridge setup again.' }
if (-not (Test-Path -LiteralPath $taskLaunch.autoServicePath -PathType Leaf)) { throw 'Automatic dispatch service not found. Run bridge setup again.' }
if ($CheckOnly) { Write-Output 'Automatic dispatch launcher configuration is valid; no service or worker started.'; exit 0 }
$taskHash = [System.Security.Cryptography.SHA256]::Create()
$taskRootHash = [BitConverter]::ToString($taskHash.ComputeHash([Text.Encoding]::UTF8.GetBytes($PSScriptRoot.ToLowerInvariant()))).Replace('-','')
$taskHash.Dispose()
$taskServiceMutex = New-Object System.Threading.Mutex($false, ('Local\CodexBridgeAuto-' + $taskRootHash.Substring(0,24)))
$taskOwnsMutex = $false
try {
    try { $taskOwnsMutex = $taskServiceMutex.WaitOne(0) } catch [System.Threading.AbandonedMutexException] { $taskOwnsMutex = $true }
    if (-not $taskOwnsMutex) { exit 0 }
    & $taskLaunch.nodeCommand $taskLaunch.autoServicePath $PSScriptRoot *> (Join-Path $PSScriptRoot 'auto-service.log')
} catch {
    $taskFailure = @{ state = 'failed'; error = $_.Exception.Message; updatedAt = [DateTimeOffset]::UtcNow.ToString('o') }
    [System.IO.File]::WriteAllText((Join-Path $PSScriptRoot 'auto-service-status.json'), ($taskFailure | ConvertTo-Json), (New-Object System.Text.UTF8Encoding($false)))
} finally {
    if ($taskOwnsMutex) { $taskServiceMutex.ReleaseMutex() }
    $taskServiceMutex.Dispose()
}
