param([switch]$CheckOnly)
$ErrorActionPreference = 'Stop'
$taskLaunch = Get-Content -LiteralPath (Join-Path $PSScriptRoot 'auto-launch.json') -Raw -Encoding UTF8 | ConvertFrom-Json
$taskSyncScript = $taskLaunch.modelSyncPath
if (-not $taskSyncScript -or -not (Test-Path -LiteralPath $taskSyncScript)) { throw 'Model sync script missing; run bridge setup.' }
if ($CheckOnly) { Write-Output 'Daily model sync configuration valid; no scheduled task registered.'; exit 0 }
$taskHash = [System.Security.Cryptography.SHA256]::Create()
$taskRootHash = [BitConverter]::ToString($taskHash.ComputeHash([Text.Encoding]::UTF8.GetBytes($PSScriptRoot.ToLowerInvariant()))).Replace('-','').Substring(0,16)
$taskHash.Dispose()
$taskName = 'CodexBridge-Models-' + $taskRootHash
$taskAction = New-ScheduledTaskAction -Execute 'powershell.exe' -Argument ('-NoProfile -WindowStyle Hidden -ExecutionPolicy Bypass -File "' + (Join-Path $PSScriptRoot 'Run-ModelSync.ps1') + '"')
$taskTrigger = New-ScheduledTaskTrigger -Daily -At '10:00'
$taskPrincipal = New-ScheduledTaskPrincipal -UserId ([Security.Principal.WindowsIdentity]::GetCurrent().Name) -LogonType Interactive -RunLevel Limited
$taskSettings = New-ScheduledTaskSettingsSet -StartWhenAvailable -ExecutionTimeLimit (New-TimeSpan -Minutes 3) -MultipleInstances IgnoreNew -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries
Register-ScheduledTask -TaskName $taskName -Action $taskAction -Trigger $taskTrigger -Principal $taskPrincipal -Settings $taskSettings -Description 'Refresh Codex Bridge account model list; no model inference, no default-model change.' -Force | Out-Null
Get-ScheduledTask -TaskName $taskName | Select-Object TaskName,State
