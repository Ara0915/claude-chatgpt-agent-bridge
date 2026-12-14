$ErrorActionPreference = 'Stop'
$taskLaunch = Get-Content -LiteralPath (Join-Path $PSScriptRoot 'auto-launch.json') -Raw -Encoding UTF8 | ConvertFrom-Json
& $taskLaunch.nodeCommand $taskLaunch.modelSyncPath $PSScriptRoot *> (Join-Path $PSScriptRoot 'model-sync.log')
exit $LASTEXITCODE
