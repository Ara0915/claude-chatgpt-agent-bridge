param([switch]$CheckOnly, [switch]$CheckUi)
$ErrorActionPreference = 'Stop'
$taskRoot = $PSScriptRoot
$taskSettingsFile = Join-Path $taskRoot 'settings.json'
$taskApprovalRoot = Join-Path $taskRoot 'approvals'

function Read-BridgeSettings {
    return (Get-Content -LiteralPath $taskSettingsFile -Raw -Encoding UTF8 | ConvertFrom-Json)
}
function Write-BridgeSettings($Value) {
    $taskTemp = $taskSettingsFile + '.' + [guid]::NewGuid().ToString() + '.tmp'
    [System.IO.File]::WriteAllText($taskTemp, ($Value | ConvertTo-Json -Depth 20), (New-Object System.Text.UTF8Encoding($false)))
    Move-Item -LiteralPath $taskTemp -Destination $taskSettingsFile -Force
}
function Start-BridgeAutoService {
    $taskAutoStarter = Join-Path $taskRoot 'Start-AutoDispatch.ps1'
    $taskAutoLaunch = Get-Content -LiteralPath (Join-Path $taskRoot 'auto-launch.json') -Raw -Encoding UTF8 | ConvertFrom-Json
    if (-not (Test-Path -LiteralPath $taskAutoStarter -PathType Leaf) -or -not (Test-Path -LiteralPath $taskAutoLaunch.nodeCommand -PathType Leaf) -or -not (Test-Path -LiteralPath $taskAutoLaunch.autoServicePath -PathType Leaf)) { throw '自動派送程式不完整，請重新執行橋接器設定。' }
    Start-Process -FilePath 'powershell.exe' -ArgumentList @('-NoProfile','-ExecutionPolicy','Bypass','-File', ('"' + $taskAutoStarter + '"')) -WindowStyle Hidden | Out-Null
}
function Workspace-Map($Value) {
    $taskMap = [ordered]@{}
    foreach ($taskProperty in $Value.workspaces.PSObject.Properties) { $taskMap[$taskProperty.Name] = [string]$taskProperty.Value }
    return $taskMap
}
if ($CheckOnly) {
    $taskSettings = Read-BridgeSettings
    if (-not $taskSettings.workspaces.PSObject.Properties[$taskSettings.defaultWorkspace]) { throw 'Invalid default workspace' }
    Write-Output 'Settings parsed; write access requires an individual human approval.'
    exit 0
}

Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing
[System.Windows.Forms.Application]::EnableVisualStyles()
$taskMutexName = if ($CheckUi) { 'Local\CodexProjectBridgeUiCheck-' + [guid]::NewGuid().ToString() } else { 'Local\CodexProjectBridgeManager' }
$taskMutex = New-Object System.Threading.Mutex($false, $taskMutexName)
if (-not $taskMutex.WaitOne(0)) {
    [System.Windows.Forms.MessageBox]::Show('管理視窗已經開啟，請使用原本的視窗。', 'Codex 專案橋接器') | Out-Null
    exit 0
}

function Show-BridgeError($Message) {
    [System.Windows.Forms.MessageBox]::Show([string]$Message, 'Codex 專案橋接器', 'OK', 'Error') | Out-Null
}
function Button-At($Text, $Left, $Top, $Width) {
    $taskButton = New-Object System.Windows.Forms.Button
    $taskButton.Text = $Text; $taskButton.SetBounds($Left, $Top, $Width, 32)
    return $taskButton
}
$taskForm = New-Object System.Windows.Forms.Form
$taskForm.Text = 'Codex 專案橋接器 — 任務進度與修改授權'
$taskWorkArea = [System.Windows.Forms.Screen]::PrimaryScreen.WorkingArea
$taskForm.ClientSize = [System.Drawing.Size]::new([Math]::Min(1050, $taskWorkArea.Width - 32), [Math]::Min(850, $taskWorkArea.Height - 80))
$taskForm.MinimumSize = New-Object System.Drawing.Size(500, 320)
$taskForm.StartPosition = 'CenterScreen'
$taskForm.Font = New-Object System.Drawing.Font('Microsoft JhengHei UI', 10)
$taskForm.FormBorderStyle = 'Sizable'; $taskForm.MaximizeBox = $true
$taskIntro = New-Object System.Windows.Forms.Label
$taskIntro.Text = '預設唯讀。新增資料夾不用重裝插件；每個修改任務需在此視窗單獨允許。'
$taskIntro.SetBounds(18, 15, 990, 30); $taskForm.Controls.Add($taskIntro)

$taskFolders = New-Object System.Windows.Forms.ListBox
$taskFolders.SetBounds(18, 60, 660, 142); $taskForm.Controls.Add($taskFolders)
$taskAdd = Button-At '新增資料夾…' 702 60 300
$taskDefault = Button-At '設為預設工作區' 702 104 300
$taskRemove = Button-At '移除選取的工作區' 702 148 300
$taskForm.Controls.AddRange(@($taskAdd, $taskDefault, $taskRemove))
$taskFolderRows = New-Object System.Collections.ArrayList

function Refresh-Folders {
    $taskSettings = Read-BridgeSettings
    $taskFolders.Items.Clear(); $taskFolderRows.Clear()
    foreach ($taskProperty in $taskSettings.workspaces.PSObject.Properties) {
        $taskName = $taskProperty.Name
        $taskPrefix = if ($taskName -eq $taskSettings.defaultWorkspace) { '[預設] ' } else { '' }
        [void]$taskFolderRows.Add($taskName)
        [void]$taskFolders.Items.Add($taskPrefix + $taskName + '  →  ' + $taskProperty.Value)
    }
}
$taskAdd.Add_Click({
    try {
        $taskPicker = New-Object System.Windows.Forms.FolderBrowserDialog
        $taskPicker.Description = '選擇要讓 Codex 使用的程式碼資料夾（預設唯讀）'
        if ($taskPicker.ShowDialog($taskForm) -ne 'OK') { return }
        $taskSelected = [System.IO.Path]::GetFullPath($taskPicker.SelectedPath)
        $taskSettings = Read-BridgeSettings
        $taskMap = Workspace-Map $taskSettings
        foreach ($taskExisting in $taskMap.Values) {
            if ([System.String]::Equals($taskExisting.TrimEnd('\'), $taskSelected.TrimEnd('\'), [System.StringComparison]::OrdinalIgnoreCase)) { return }
        }
        $taskNameBase = ([System.IO.Path]::GetFileName($taskSelected.TrimEnd('\')) -replace '[^a-zA-Z0-9_-]', '-').Trim('-')
        if (-not $taskNameBase) { $taskNameBase = 'project' }
        $taskName = $taskNameBase; $taskNumber = 2
        while ($taskMap.Contains($taskName)) { $taskName = $taskNameBase + $taskNumber; $taskNumber++ }
        $taskMap[$taskName] = $taskSelected
        $taskSettings.workspaces = [pscustomobject]$taskMap
        Write-BridgeSettings $taskSettings; Refresh-Folders
    } catch { Show-BridgeError $_.Exception.Message }
})
$taskDefault.Add_Click({
    try {
        if ($taskFolders.SelectedIndex -lt 0) { return }
        $taskSettings = Read-BridgeSettings
        $taskSettings.defaultWorkspace = $taskFolderRows[$taskFolders.SelectedIndex]
        Write-BridgeSettings $taskSettings; Refresh-Folders
    } catch { Show-BridgeError $_.Exception.Message }
})
$taskRemove.Add_Click({
    try {
        if ($taskFolders.SelectedIndex -lt 0) { return }
        $taskSettings = Read-BridgeSettings
        $taskMap = Workspace-Map $taskSettings
        if ($taskMap.Count -le 1) { throw '請至少保留一個工作區。' }
        $taskName = $taskFolderRows[$taskFolders.SelectedIndex]
        $taskMap.Remove($taskName)
        if ($taskName -eq $taskSettings.defaultWorkspace) { $taskSettings.defaultWorkspace = @($taskMap.Keys)[0] }
        $taskSettings.workspaces = [pscustomobject]$taskMap
        Write-BridgeSettings $taskSettings; Refresh-Folders
    } catch { Show-BridgeError $_.Exception.Message }
})

$taskCaption = New-Object System.Windows.Forms.Label
$taskCaption.Text = '修改授權申請（Claude 提出後會出現在這裡；先查看右側完整內容）'
$taskCaption.SetBounds(18, 220, 990, 30); $taskForm.Controls.Add($taskCaption)
$taskRequests = New-Object System.Windows.Forms.ListBox
$taskRequests.SetBounds(18, 255, 410, 345); $taskForm.Controls.Add($taskRequests)
$taskDetails = New-Object System.Windows.Forms.TextBox
$taskDetails.Multiline = $true; $taskDetails.ReadOnly = $true; $taskDetails.ScrollBars = 'Both'; $taskDetails.WordWrap = $false
$taskDetails.SetBounds(445, 255, 557, 345); $taskForm.Controls.Add($taskDetails)
$taskAllow = Button-At '允許並開始執行（一次）' 18 615 310
$taskRevoke = Button-At '拒絕／撤回選取任務' 343 615 300
$taskRevokeAll = Button-At '全部撤回寫入授權' 658 615 344
$taskForm.Controls.AddRange(@($taskAllow, $taskRevoke, $taskRevokeAll))
$taskFoot = New-Object System.Windows.Forms.Label
$taskFoot.Text = '新授權從同意起 8 小時後失效，只派送一次；按允許即自動排隊。關閉管理視窗不影響執行。撤回會要求停止執行；已修改內容不會自動復原。'
$taskFoot.SetBounds(18, 666, 990, 38); $taskForm.Controls.Add($taskFoot)
$script:taskApprovalRows = @()

function Read-ApprovalRows {
    $taskRows = @()
    if (-not (Test-Path -LiteralPath $taskApprovalRoot)) { return $taskRows }
    foreach ($taskDirectory in Get-ChildItem -LiteralPath $taskApprovalRoot -Directory) {
        if ($taskDirectory.Name -notmatch '^[0-9a-f-]{36}$') { continue }
        try {
            $taskRequestPath = Join-Path $taskDirectory.FullName 'request.json'
            $taskRequest = Get-Content -LiteralPath $taskRequestPath -Raw -Encoding UTF8 | ConvertFrom-Json
            $taskDispatch = $null
            $taskGrant = $null
            if (Test-Path -LiteralPath (Join-Path $taskDirectory.FullName 'dispatch.json')) { $taskDispatch = Get-Content -LiteralPath (Join-Path $taskDirectory.FullName 'dispatch.json') -Raw -Encoding UTF8 | ConvertFrom-Json }
            $taskState = '待允許'
            if (Test-Path -LiteralPath (Join-Path $taskDirectory.FullName 'revoked')) { $taskState = '已撤回' }
            elseif (Test-Path -LiteralPath (Join-Path $taskDirectory.FullName 'consumed.json')) { $taskState = '已使用'; $taskGrant = Get-Content -LiteralPath (Join-Path $taskDirectory.FullName 'consumed.json') -Raw -Encoding UTF8 | ConvertFrom-Json }
            elseif (Test-Path -LiteralPath (Join-Path $taskDirectory.FullName 'grant.json')) {
                $taskGrant = Get-Content -LiteralPath (Join-Path $taskDirectory.FullName 'grant.json') -Raw -Encoding UTF8 | ConvertFrom-Json
                $taskState = if ([DateTimeOffset]::Parse($taskGrant.expiresAt) -gt [DateTimeOffset]::UtcNow) { '已允許' } else { '已過期' }
            } elseif ([DateTimeOffset]::Parse($taskRequest.requestExpiresAt) -le [DateTimeOffset]::UtcNow) { $taskState = '已過期' }
            if ($taskGrant.autoSubmit -and -not $taskDispatch -and (Test-Path -LiteralPath (Join-Path $taskRoot 'auto-service-status.json'))) {
                $taskServiceStatus = Get-Content -LiteralPath (Join-Path $taskRoot 'auto-service-status.json') -Raw -Encoding UTF8 | ConvertFrom-Json
                if ($taskServiceStatus.state -eq 'failed') { $taskDispatch = [pscustomobject]@{ state = 'failed'; error = $taskServiceStatus.error } }
            }
            $taskRows += [pscustomobject]@{ Request = $taskRequest; Directory = $taskDirectory.FullName; State = $taskState; Grant = $taskGrant; Dispatch = $taskDispatch }
        } catch { continue }
    }
    return @($taskRows | Sort-Object { $_.Request.createdAt } -Descending)
}
function Show-SelectedApproval {
    if ($taskRequests.SelectedIndex -lt 0) { $taskAllow.Enabled = $false; $taskDetails.Clear(); return }
    $taskRow = $script:taskApprovalRows[$taskRequests.SelectedIndex]
    $taskRequest = $taskRow.Request
    $taskDetails.Text = "ID: $($taskRequest.id)`r`n狀態: $($taskRow.State)`r`n資料夾: $($taskRequest.workspacePath)`r`n工作區: $($taskRequest.workspace)`r`n模型: $($taskRequest.model)`r`n推理強度: $($taskRequest.reasoningEffort)`r`n`r`n任務:`r`n$($taskRequest.task)`r`n`r`n背景:`r`n$($taskRequest.context)`r`n`r`n完成條件:`r`n$($taskRequest.successCriteria -join "`r`n")"
    $taskRecipient = if ($taskRequest.targetAgent -eq 'claude') { 'Claude Code' } else { 'Codex' }
    $taskDetails.Text = "執行端: $taskRecipient`r`n" + $taskDetails.Text
    $taskAllow.Enabled = ($taskRow.State -eq '待允許')
    $taskDetails.AppendText("`r`n`r`n允許時間: $($taskRow.Grant.approvedAt)`r`n到期時間: $($taskRow.Grant.expiresAt)`r`n自動派送錯誤: $($taskRow.Dispatch.error)")
}
function Refresh-Approvals {
    $taskSelectedId = $null
    if ($taskRequests.SelectedIndex -ge 0) { $taskSelectedId = $script:taskApprovalRows[$taskRequests.SelectedIndex].Request.id }
    $taskRequests.BeginUpdate()
    try {
        $script:taskApprovalRows = @(Read-ApprovalRows)
        $taskRequests.Items.Clear()
        foreach ($taskRow in $script:taskApprovalRows) {
            $taskSummary = ($taskRow.Request.task -replace '[\r\n]+', ' ')
            if ($taskSummary.Length -gt 36) { $taskSummary = $taskSummary.Substring(0,36) + '…' }
            $taskIndex = $taskRequests.Items.Add('[' + $taskRow.State + '] ' + $taskRow.Request.workspace + ': ' + $taskSummary)
            if ($taskRow.Request.id -eq $taskSelectedId) { $taskRequests.SelectedIndex = $taskIndex }
        }
    } finally { $taskRequests.EndUpdate() }
    Show-SelectedApproval
}
$taskRequests.Add_SelectedIndexChanged({ Show-SelectedApproval })
$taskAllow.Add_Click({
    try {
        if ($taskRequests.SelectedIndex -lt 0) { return }
        $taskRow = $script:taskApprovalRows[$taskRequests.SelectedIndex]
        $taskRequest = $taskRow.Request
        if ($taskRow.State -ne '待允許' -or [DateTimeOffset]::Parse($taskRequest.requestExpiresAt) -le [DateTimeOffset]::UtcNow) { throw '此申請已使用、過期或撤回。' }
        $taskGrantPath = Join-Path $taskRow.Directory 'grant.json'
        if ((Test-Path -LiteralPath $taskGrantPath) -or (Test-Path -LiteralPath (Join-Path $taskRow.Directory 'consumed.json')) -or (Test-Path -LiteralPath (Join-Path $taskRow.Directory 'revoked'))) { throw '此申請狀態已改變，請重新整理。' }
        Start-BridgeAutoService
        $taskNow = [DateTimeOffset]::UtcNow
        $taskGrant = @{ requestId = $taskRequest.id; fingerprint = $taskRequest.fingerprint; approvedAt = $taskNow.ToString('o'); expiresAt = $taskNow.AddHours(8).ToString('o'); autoSubmit = $true }
        $taskTempPath = Join-Path $taskRow.Directory ([guid]::NewGuid().ToString() + '.tmp')
        [System.IO.File]::WriteAllText($taskTempPath, ($taskGrant | ConvertTo-Json), (New-Object System.Text.UTF8Encoding($false)))
        Move-Item -LiteralPath $taskTempPath -Destination $taskGrantPath
        Refresh-Approvals
    } catch { Show-BridgeError $_.Exception.Message }
})
$taskRevoke.Add_Click({
    try {
        if ($taskRequests.SelectedIndex -lt 0) { return }
        $taskRow = $script:taskApprovalRows[$taskRequests.SelectedIndex]
        [System.IO.File]::WriteAllText((Join-Path $taskRow.Directory 'revoked'), [DateTimeOffset]::UtcNow.ToString('o'))
        Refresh-Approvals
    } catch { Show-BridgeError $_.Exception.Message }
})
$taskRevokeAll.Add_Click({
    try {
        foreach ($taskRow in @(Read-ApprovalRows)) {
            [System.IO.File]::WriteAllText((Join-Path $taskRow.Directory 'revoked'), [DateTimeOffset]::UtcNow.ToString('o'))
        }
        Refresh-Approvals
    } catch { Show-BridgeError $_.Exception.Message }
})

$taskModelLabel = New-Object System.Windows.Forms.Label
$taskModelLabel.Text = 'Codex 模型'; $taskModelLabel.SetBounds(18, 710, 85, 28)
$taskModel = New-Object System.Windows.Forms.ComboBox
$taskModel.SetBounds(105, 707, 320, 30)
$taskModel.DropDownStyle = 'DropDownList'
$taskModelCatalog = (Get-Content -LiteralPath (Join-Path $taskRoot 'models.json') -Raw -Encoding UTF8 | ConvertFrom-Json).models
$taskModel.Items.AddRange([object[]]@($taskModelCatalog | ForEach-Object { $_.id }))
$taskEffort = New-Object System.Windows.Forms.ComboBox
$taskEffort.SetBounds(445, 707, 160, 30); $taskEffort.DropDownStyle = 'DropDownList'
function Refresh-ReasoningOptions {
    $taskPreviousEffort = [string]$taskEffort.SelectedItem
    $taskEffort.Items.Clear()
    $taskSelectedDefinition = @($taskModelCatalog | Where-Object { $_.id -eq [string]$taskModel.SelectedItem })
    if ($taskSelectedDefinition.Count -ne 1) { return }
    $taskEffort.Items.AddRange([object[]]$taskSelectedDefinition[0].reasoningEfforts)
    if ($taskEffort.Items.Contains($taskPreviousEffort)) { $taskEffort.SelectedItem = $taskPreviousEffort }
    elseif ($taskEffort.Items.Contains('medium')) { $taskEffort.SelectedItem = 'medium' }
    else { $taskEffort.SelectedIndex = 0 }
}
$taskModel.Add_SelectedIndexChanged({ Refresh-ReasoningOptions })
$script:taskCatalogStamp = (Get-Item -LiteralPath (Join-Path $taskRoot 'models.json')).LastWriteTimeUtc.Ticks
function Refresh-ModelCatalog {
    $taskStamp = (Get-Item -LiteralPath (Join-Path $taskRoot 'models.json')).LastWriteTimeUtc.Ticks
    if ($taskStamp -eq $script:taskCatalogStamp) { return }
    $taskFreshModels = (Get-Content -LiteralPath (Join-Path $taskRoot 'models.json') -Raw -Encoding UTF8 | ConvertFrom-Json).models
    $taskSelectedModel = [string]$taskModel.SelectedItem; $taskSelectedEffort = [string]$taskEffort.SelectedItem
    $script:taskModelCatalog = $taskFreshModels
    $taskModel.Items.Clear(); $taskModel.Items.AddRange([object[]]@($taskFreshModels | ForEach-Object { $_.id }))
    $taskModel.SelectedItem = $taskSelectedModel
    if ($taskEffort.Items.Contains($taskSelectedEffort)) { $taskEffort.SelectedItem = $taskSelectedEffort }
    $script:taskCatalogStamp = $taskStamp
}
$taskModelSettings = Read-BridgeSettings
$taskModel.SelectedItem = [string]$taskModelSettings.model
$taskEffort.SelectedItem = [string]$taskModelSettings.reasoningEffort
$taskSaveModel = Button-At '儲存模型設定' 625 707 180
$taskForm.Controls.AddRange(@($taskModelLabel, $taskModel, $taskEffort, $taskSaveModel))
$taskSaveModel.Add_Click({
    try {
        if (-not $taskModel.SelectedItem) { throw '請從選單選擇模型。' }
        $taskChosenModel = [string]$taskModel.SelectedItem
        if (-not $taskEffort.SelectedItem) { throw '請選擇推理強度。' }
        $taskChosenDefinition = @($taskModelCatalog | Where-Object { $_.id -eq $taskChosenModel })
        if ($taskChosenDefinition.Count -eq 1 -and $taskChosenDefinition[0].available -eq $false) { throw '此模型尚未出現在目前 CLI 可用清單；6.3 Astra 需 Codex CLI 0.177.1 以上。請更新 Codex 後同步模型。' }
        if ($taskChosenDefinition.Count -ne 1 -or $taskChosenDefinition[0].reasoningEfforts -notcontains [string]$taskEffort.SelectedItem) { throw '模型或推理強度不在支援選單內。' }
        $taskSettings = Read-BridgeSettings
        $taskSettings | Add-Member -NotePropertyName model -NotePropertyValue $taskChosenModel -Force
        $taskSettings | Add-Member -NotePropertyName reasoningEffort -NotePropertyValue ([string]$taskEffort.SelectedItem) -Force
        Write-BridgeSettings $taskSettings
        [System.Windows.Forms.MessageBox]::Show('已儲存，適用於新任務；既有修改申請需重新提出。', '模型設定') | Out-Null
    } catch { Show-BridgeError $_.Exception.Message }
})

$taskClaudeLabel = New-Object System.Windows.Forms.Label
$taskClaudeLabel.Text = 'Claude 模型'; $taskClaudeLabel.SetBounds(18, 751, 85, 28)
$taskClaudeModel = New-Object System.Windows.Forms.ComboBox
$taskClaudeModel.DropDownStyle = 'DropDownList'; $taskClaudeModel.SetBounds(105, 747, 320, 30)
$taskClaudeModels = Get-Content -LiteralPath (Join-Path $taskRoot 'claude-models.json') -Raw -Encoding UTF8 | ConvertFrom-Json
$taskClaudeModel.Items.AddRange([object[]]$taskClaudeModels)
$taskClaudeModel.SelectedItem = if ($taskModelSettings.claudeModel) { [string]$taskModelSettings.claudeModel } else { 'sonnet' }
$taskClaudeEffort = New-Object System.Windows.Forms.ComboBox
$taskClaudeEffort.DropDownStyle = 'DropDownList'; $taskClaudeEffort.SetBounds(445, 747, 160, 30)
$taskClaudeEffort.Items.AddRange(@('low', 'medium', 'high'))
$taskClaudeEffort.SelectedItem = if ($taskModelSettings.claudeReasoningEffort) { [string]$taskModelSettings.claudeReasoningEffort } else { 'medium' }
$taskSaveClaude = Button-At '儲存 Claude 模型' 625 747 180
$taskSaveClaude.Add_Click({
    try {
        if (-not $taskClaudeModel.SelectedItem -or -not $taskClaudeEffort.SelectedItem) { throw '請選擇 Claude 模型與推理強度。' }
        $taskSettings = Read-BridgeSettings
        $taskSettings | Add-Member -NotePropertyName claudeModel -NotePropertyValue ([string]$taskClaudeModel.SelectedItem) -Force
        $taskSettings | Add-Member -NotePropertyName claudeReasoningEffort -NotePropertyValue ([string]$taskClaudeEffort.SelectedItem) -Force
        Write-BridgeSettings $taskSettings
        [System.Windows.Forms.MessageBox]::Show('已儲存。若切換模型或推理強度，既有 Claude 寫入申請需重新提出。', 'Claude 模型設定') | Out-Null
    } catch { Show-BridgeError $_.Exception.Message }
})
$taskForm.Controls.AddRange(@($taskClaudeLabel, $taskClaudeModel, $taskClaudeEffort, $taskSaveClaude))

$taskTabs = New-Object System.Windows.Forms.TabControl
$taskTabs.Dock = 'Fill'
$taskSettingsPage = New-Object System.Windows.Forms.TabPage
$taskSettingsPage.Text = '資料夾與修改授權'
$taskSettingsPage.AutoScroll = $true
$taskModelsPage = New-Object System.Windows.Forms.TabPage
$taskModelsPage.Text = '模型設定'
$taskModelsPage.AutoScroll = $true
$taskProgressPage = New-Object System.Windows.Forms.TabPage
$taskProgressPage.Text = '任務進度與結果'
$taskProgressPage.AutoScroll = $true
$taskExistingControls = @($taskForm.Controls)
foreach ($taskExistingControl in $taskExistingControls) { $taskSettingsPage.Controls.Add($taskExistingControl) }
$taskModelControls = @($taskModelLabel, $taskModel, $taskEffort, $taskSaveModel, $taskClaudeLabel, $taskClaudeModel, $taskClaudeEffort, $taskSaveClaude)
foreach ($taskControl in $taskModelControls) {
    $taskControl.Top -= 685
    $taskModelsPage.Controls.Add($taskControl)
}
$taskModelHint = New-Object System.Windows.Forms.Label
$taskModelHint.Text = '選完整型號可指定版本。sonnet、opus、haiku 由 Claude Code 選版本。任務完成後可查看 Claude 回報的型號。'
$taskModelHint.SetBounds(18, 115, 780, 50)
$taskModelsPage.Controls.Add($taskModelHint)
$taskTabs.TabPages.AddRange(@($taskSettingsPage, $taskProgressPage, $taskModelsPage))
$taskForm.Controls.Add($taskTabs)
$taskProgressIntro = New-Object System.Windows.Forms.Label
$taskProgressIntro.Text = '每 2 秒讀取本機任務紀錄。選取左側任務，查看執行端、狀態、模型、時間與回覆。'
$taskProgressIntro.SetBounds(18, 15, 780, 35)
$taskAutoStartButton = Button-At '啟動自動派送' 810 15 190
$taskAutoStartButton.Add_Click({ try { Start-BridgeAutoService } catch { Show-BridgeError $_.Exception.Message } })
$taskProgressPage.Controls.Add($taskAutoStartButton)
$taskProgressList = New-Object System.Windows.Forms.ListBox
$taskProgressList.SetBounds(18, 60, 410, 625)
$taskProgressDetails = New-Object System.Windows.Forms.TextBox
$taskProgressDetails.Multiline = $true; $taskProgressDetails.ReadOnly = $true
$taskProgressDetails.ScrollBars = 'Both'; $taskProgressDetails.WordWrap = $false
$taskProgressDetails.SetBounds(445, 60, 557, 625)
$taskProgressFoot = New-Object System.Windows.Forms.Label
$taskProgressFoot.Text = '「已允許，尚未派出」代表 Codex 還沒收到任務。「完成」代表收到回覆，請檢查結果。若橋接程序被關閉，執行中紀錄可能尚未更新；此頁不顯示即時操作或百分比。'
$taskProgressFoot.SetBounds(18, 705, 990, 65)
$taskProgressPage.Controls.AddRange(@($taskProgressIntro, $taskProgressList, $taskProgressDetails, $taskProgressFoot))
$script:taskProgressRows = @()
function Read-ProgressRows {
    $taskRecords = @()
    $taskSessionRoot = Join-Path $taskRoot 'sessions'
    if (Test-Path -LiteralPath $taskSessionRoot) {
        foreach ($taskSession in Get-ChildItem -LiteralPath $taskSessionRoot -Directory) {
            $taskStorePath = Join-Path $taskSession.FullName 'tasks.json'
            if (-not (Test-Path -LiteralPath $taskStorePath)) { continue }
            try { $taskRecords += @((Get-Content -LiteralPath $taskStorePath -Raw -Encoding UTF8 | ConvertFrom-Json).tasks) } catch { continue }
        }
    }
    $taskRows = @()
    foreach ($taskRecord in $taskRecords) {
        if (-not $taskRecord.id) { continue }
        $taskStatusText = switch ($taskRecord.status) {
            'queued' { '已派出，等待執行' }
            'running' { '執行中（紀錄狀態）' }
            'completed' { '完成，已有回覆' }
            'failed' { '失敗' }
            'cancelled' { '已取消' }
            default { [string]$taskRecord.status }
        }
        $taskRows += [pscustomobject]@{ Key = $taskRecord.id; State = $taskStatusText; SortTime = $taskRecord.createdAt; Record = $taskRecord; Request = $null }
    }
    foreach ($taskApproval in @(Read-ApprovalRows)) {
        $taskRequest = $taskApproval.Request
        if (@($taskRecords | Where-Object { $_.metadata.bridge_approval_id -eq $taskRequest.id }).Count -gt 0) { continue }
        $taskStatusText = switch ($taskApproval.State) {
            '待允許' { '尚待你允許，未派出' }
            '已允許' { if ($taskApproval.Dispatch.state -eq 'failed') { '自動派送失敗' } elseif ($taskApproval.Grant.autoSubmit) { '已允許，等待自動派送' } else { '已允許，尚未派出' } }
            '已使用' { '授權已使用，未找到任務紀錄' }
            '已撤回' { '授權已撤回，未派出' }
            '已過期' { '授權已過期，未派出' }
        }
        $taskRows += [pscustomobject]@{ Key = 'approval:' + $taskRequest.id; State = $taskStatusText; SortTime = $taskRequest.createdAt; Record = $null; Request = $taskRequest; DispatchError = $taskApproval.Dispatch.error }
    }
    return @($taskRows | Sort-Object SortTime -Descending | Select-Object -First 200)
}
function Show-SelectedProgress {
    if ($script:taskProgressRefreshing) { return }
    if ($taskProgressList.SelectedIndex -lt 0) { $taskProgressDetails.Text = '選取左側任務查看詳情。'; return }
    $taskRow = $script:taskProgressRows[$taskProgressList.SelectedIndex]
    if ($taskRow.Record) {
        $taskRecord = $taskRow.Record
        $taskModelText = if ($taskRecord.metadata.bridge_model) { $taskRecord.metadata.bridge_model } else { '舊任務未記錄' }
        if ($taskRecord.targetAgent -eq 'claude') {
            $taskReportedModel = if ($taskRecord.metadata.'worker.reported_models') { $taskRecord.metadata.'worker.reported_models' } else { '尚無型號回報' }
            $taskModelText += "`r`nClaude 回報型號: $taskReportedModel"
        }
        $taskProgressDetailText = "Task ID: $($taskRecord.id)`r`n狀態: $($taskRow.State)`r`n工作區: $($taskRecord.workspace)`r`n模型: $taskModelText`r`n思考程度: $($taskRecord.metadata.bridge_reasoning_effort)`r`n模式: $($taskRecord.mode)`r`n建立: $($taskRecord.createdAt)`r`n開始: $($taskRecord.startedAt)`r`n完成: $($taskRecord.completedAt)`r`n紀錄更新: $($taskRecord.updatedAt)`r`n`r`n任務:`r`n$($taskRecord.task)`r`n`r`nCodex 回覆:`r`n$($taskRecord.result)`r`n`r`n錯誤:`r`n$($taskRecord.error)"
    } else {
        $taskRequest = $taskRow.Request
        $taskProgressDetailText = "授權申請 ID: $($taskRequest.id)`r`n狀態: $($taskRow.State)`r`n工作區: $($taskRequest.workspace)`r`n模型: $($taskRequest.model)`r`n思考程度: $($taskRequest.reasoningEffort)`r`n`r`n尚未找到對應 Task ID。新版管理視窗允許後會自動派送；若顯示失敗，請檢查自動派送錯誤，不要重複送出。`r`n`r`n任務:`r`n$($taskRequest.task)"
    }
    if ($taskRow.DispatchError) { $taskProgressDetailText += "`r`n`r`n自動派送錯誤: $($taskRow.DispatchError)" }
    $taskRecipient = if ($taskRow.Record.targetAgent -eq 'claude' -or $taskRow.Request.targetAgent -eq 'claude') { 'Claude Code' } else { 'Codex' }
    $taskProgressDetailText = "執行端: $taskRecipient`r`n" + $taskProgressDetailText.Replace('Codex 回覆:', '執行結果:')
    if ($taskProgressDetails.Text -ne $taskProgressDetailText) { $taskProgressDetails.Text = $taskProgressDetailText }
}
function Refresh-Progress {
    $taskSelectedKey = $null
    if ($taskProgressList.SelectedIndex -ge 0) { $taskSelectedKey = $script:taskProgressRows[$taskProgressList.SelectedIndex].Key }
    $taskProgressList.BeginUpdate()
    $script:taskProgressRefreshing = $true
    try {
        $script:taskProgressRows = @(Read-ProgressRows)
        $taskProgressList.Items.Clear()
        foreach ($taskRow in $script:taskProgressRows) {
            $taskItem = if ($taskRow.Record) { $taskRow.Record } else { $taskRow.Request }
            $taskSummary = ($taskItem.task -replace '[\r\n]+', ' ')
            if ($taskSummary.Length -gt 30) { $taskSummary = $taskSummary.Substring(0,30) + '…' }
            $taskIndex = $taskProgressList.Items.Add('[' + $taskRow.State + '] ' + $taskItem.workspace + ': ' + $taskSummary)
            if ($taskRow.Key -eq $taskSelectedKey) { $taskProgressList.SelectedIndex = $taskIndex }
        }
    } finally { $script:taskProgressRefreshing = $false; $taskProgressList.EndUpdate() }
    if ($taskProgressList.SelectedIndex -lt 0 -and $taskProgressList.Items.Count -gt 0) { $taskProgressList.SelectedIndex = 0 }
    Show-SelectedProgress
}
$taskProgressList.Add_SelectedIndexChanged({ Show-SelectedProgress })
$taskTimer = New-Object System.Windows.Forms.Timer
$taskTimer.Interval = 2000
$taskTimer.Add_Tick({ try { Refresh-ModelCatalog; Refresh-Approvals; Refresh-Progress } catch { } })
try {
    Refresh-Folders; Refresh-Approvals; Refresh-Progress; $taskTimer.Start()
    if ($CheckUi) {
        if ($taskSettingsPage.Controls.Count -lt 10 -or $taskTabs.TabPages.Count -ne 3 -or $taskClaudeModel.Parent -ne $taskModelsPage) { throw 'Management controls are missing.' }
        if ($taskForm.FormBorderStyle -ne 'Sizable' -or -not $taskForm.MaximizeBox -or -not $taskModelsPage.AutoScroll) { throw 'Model settings must remain accessible when resizing.' }
        if (-not $taskClaudeModel.Items.Contains('claude-sonnet-5-5')) { throw 'Full Claude model IDs did not load.' }
        if ($taskFolders.Items.Count -lt 1) { throw 'Configured workspaces did not load.' }
        if ($taskAllow.Enabled) { throw 'Allow button must be disabled without a pending selection.' }
        if (-not $taskModel.Text -or -not $taskEffort.SelectedItem) { throw 'Model selection did not load.' }
        if ($taskModel.DropDownStyle -ne 'DropDownList') { throw 'Model field must reject typed names.' }
        $taskModel.SelectedItem = 'gpt-typo'
        if ($taskModel.SelectedItem -eq 'gpt-typo') { throw 'Unknown model must not be selectable.' }
        foreach ($taskDefinition in $taskModelCatalog) {
            $taskModel.SelectedItem = [string]$taskDefinition.id
            if ($taskEffort.Items.Count -ne $taskDefinition.reasoningEfforts.Count) { throw 'Reasoning options do not match the model.' }
            foreach ($taskAllowedEffort in $taskDefinition.reasoningEfforts) {
                if (-not $taskEffort.Items.Contains([string]$taskAllowedEffort)) { throw 'Supported reasoning option is missing.' }
            }
        }
        $taskModel.SelectedItem = [string]$taskModelSettings.model
        $taskEffort.SelectedItem = [string]$taskModelSettings.reasoningEffort
        if ($taskProgressList.Items.Count -ne $script:taskProgressRows.Count) { throw 'Progress records did not load.' }
        for ($taskCheckIndex = 0; $taskCheckIndex -lt $taskProgressList.Items.Count; $taskCheckIndex++) {
            $taskProgressList.SelectedIndex = $taskCheckIndex
            if (-not $taskProgressDetails.Text.Contains($script:taskProgressRows[$taskCheckIndex].State)) { throw 'Progress details did not match the selected task.' }
            $taskCheckRecord = $script:taskProgressRows[$taskCheckIndex].Record
            if ($taskCheckRecord.result -and -not $taskProgressDetails.Text.Contains([string]$taskCheckRecord.result)) { throw 'Task result did not appear in details.' }
            $taskCheckReportedModel = $taskCheckRecord.metadata.'worker.reported_models'
            if ($taskCheckReportedModel -and -not $taskProgressDetails.Text.Contains([string]$taskCheckReportedModel)) { throw 'Reported Claude model ID did not appear in details.' }
            if ($taskCheckRecord.error -and -not $taskProgressDetails.Text.Contains([string]$taskCheckRecord.error)) { throw 'Task error did not appear in details.' }
            $taskCheckDispatchError = $script:taskProgressRows[$taskCheckIndex].DispatchError
            if ($taskCheckDispatchError -and -not $taskProgressDetails.Text.Contains([string]$taskCheckDispatchError)) { throw 'Automatic dispatch error did not appear in details.' }
        }
        Write-Output (@{ states = @($script:taskProgressRows | ForEach-Object { $_.State }); ids = @($script:taskProgressRows | ForEach-Object { $_.Key }) } | ConvertTo-Json -Compress)
        Write-Output ('Progress records: ' + $script:taskProgressRows.Count)
        Write-Output 'Management window initialized; folders loaded; no write approval was granted.'
    } else { [void]$taskForm.ShowDialog() }
} finally { $taskTimer.Stop(); $taskTimer.Dispose(); $taskForm.Dispose(); $taskMutex.ReleaseMutex(); $taskMutex.Dispose() }
