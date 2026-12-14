# Codex Project Bridge 1.3.0 使用與交接說明

這是基於 JC Harvey 的 [Agent Bridge v0.2.0](https://github.com/jcharveyjr/claude-chatgpt-agent-bridge/tree/v0.2.0) 的 Windows 工作流。Claude Cowork 可以派任務給 Codex；Codex 也可以派任務給本機 Claude Code。兩個方向都使用同一份工作區清單與人工寫入核准。反向任務的結果回到 Codex，正向任務的結果回到 Cowork，管理視窗也可以查。

## 在新電腦架設

1. 在 Windows 準備 Node.js 20 以上與 npm、可登入的 Codex CLI、支援本機自訂 MCP 插件的 Claude Cowork，以及 Claude Code 原生 CLI。反向需要 Claude Code 2.1.248 以上。兩個 CLI 各自登入各自的服務。使用 `codex login status` 與 `claude auth status` 核對登入，把 Claude 的原始登入輸出留在本機。
2. 取得本版本的程式碼，確認目前資料夾含有 `package.json`、`bin/` 和 `src/`，再執行以下命令。若 fork 分支上同時保留上游程式，請先切到本套件所在的資料夾。

   ```powershell
   npm install --ignore-scripts
   npm test
   npm run setup
   ```

3. 設定程式會印出設定目錄和管理視窗路徑。預設是 `%USERPROFILE%\.codex-project-bridge\Open-Manager.cmd`。開啟它，在「資料夾與修改授權」加入要讓模型使用的資料夾並指定簡短名稱。第一次測試請另外建一個小型測試工作區。不要把含帳號資料或橋接控制檔的資料夾登記成工作區。
4. **Cowork → Codex**。將套件匯入 Claude Cowork 的本機自訂插件。若介面要求 ZIP，將本機生成的 `.mcp.json`、`.claude-plugin/plugin.json` 與 `skills/` 放在 ZIP 根目錄。保留原本安裝的套件與 `node_modules`，生成的設定會指向該電腦上的 Node 與 `src/server.mjs`。重新載入插件，開新 Cowork 對話查 `agent_bridge_capabilities`，看到 `caller=claude`、`targetAgent=codex` 即找到正向入口。
5. **Codex → Claude**。替 Codex 登記同一支程式，再加上 `--caller=codex`。在套件根目錄執行下列 PowerShell。若已存在同名登記，先用 `codex mcp get codex_project_bridge` 查看原本的設定，只更新該筆。

   ```powershell
   $bridgeNode = (Get-Command node.exe -ErrorAction Stop).Source
   $bridgeServer = (Resolve-Path '.\src\server.mjs').Path
   $bridgeControl = Join-Path $env:USERPROFILE '.codex-project-bridge'
   codex mcp add codex_project_bridge --env "CODEX_PROJECT_BRIDGE_HOME=$bridgeControl" -- $bridgeNode $bridgeServer --caller=codex
   codex mcp get codex_project_bridge
   ```

   如果安裝時設定了自訂 `CODEX_PROJECT_BRIDGE_HOME`，請把 `$bridgeControl` 改成安裝時印出的絕對路徑。若 Codex CLI 沒在 PATH，用桌面 App 的 **Settings → MCP servers** 新增 STDIO 連線，填同一支 Node、以上兩個參數和相同的環境變數。重開 Codex 並在新聊天查 capabilities，確認 `caller=codex`、`targetAgent=claude`。請參考 [Codex MCP 登記文件](https://developers.openai.com/codex/mcp)。

若移動套件資料夾、替換 Node 或改控制目錄，重新執行 setup，並更新兩端指向的路徑。兩個方向與管理視窗須使用同一個控制目錄。工作區清單和模型選擇可在管理視窗修改，下一筆任務會重新讀取。

## 日常使用與驗收

| 操作 | 做法與驗收 |
| --- | --- |
| 唯讀 | 在發起端說「用橋接器請對方唯讀讀取 `test` 的 `fixture.txt)，回報檔內的值」。先自行放入一個測試字串，派送提示中只給檔名。核對返回值和 Task ID，再確認檔案未變。兩個方向各測一次。 |
| 寫入 | 請發起端替對方申請在 `test` 新增一個唯一檔名，寫指定的一行文字。使用者在管理視窗確認執行端、完整任務、工作區和模型，按「允許並開始執行（一次）」。畫面應從等待核准進入排隊或執行。完成後實際開啟檔案核對內容。 |
| 看結果 | 管理視窗的「任務進度與結果」看狀態、回覆、錯誤及模型。發起端可用 `get_write_approval` 找到 Task ID，再用 `get_task` 讀取結果。`completed` 表示程序交回最終回覆；任務是否達標要核對回覆與實物。 |
| 改模型 | 在「模型設定」分頁分別儲存 Codex、Claude 的模型與思考強度。Claude 的完整型號可指定版本，`sonnet` 等別名由 Claude Code 解析。執行結果顯示 Claude 回報的型號（如有）。已派送任務以送出時的設定為準。 |

同一筆人工核准最多使用一次，有效期從按下同意起算 8 小時。更動任務、執行端、工作區路徑、上下文或核准所綁定的模型設定時，重新申請。撤回會要求停止排隊或執行，已寫入的內容需由人檢查並視需要回復。每個 worker 最長執行一小時。管理視窗可關閉，自動派送在背景繼續；中斷的任務要先確認狀態，再視需要申請重做。

## 程式怎麼運作

1. [`src/server.mjs`](src/server.mjs) 接收本機 MCP 請求。預設發起端是 Claude；`--caller=codex` 將發起端設為 Codex。它核對請求的發起端與執行端，挑選 worker，再交給 broker。七個工具是 `agent_bridge_capabilities`、`delegate_task`、`request_write_approval`、`get_write_approval`、`get_task`、`list_tasks`、`cancel_task`。
2. [`src/policy.mjs`](src/policy.mjs) 把命名工作區解成實際路徑，建立任務快照。快照包含路徑、完整任務、上下文、驗收條件、模型與思考強度。反向核准也綁定執行端；舊版正向紀錄仍可辨認。啟動 worker 前比對核准、到期及撤回，再記錄使用狀態防止重送。
3. [`bin/Manage-CodexBridge.ps1`](bin/Manage-CodexBridge.ps1) 提供工作區、模型、核准及進度介面。使用者按下允許才建立自動派送所需的核准並觸發背景服務。[`src/auto-service.mjs`](src/auto-service.mjs) 由 `Start-AutoDispatch.ps1` 啟動；同一控制目錄只保留一個背景服務，[`src/auto-dispatch.mjs`](src/auto-dispatch.mjs) 依核准內容送入佇列，同時只派送一筆自動任務。發起端取得申請 ID 後只查狀態，別再送一份。
4. Codex worker 在 `server.mjs` 呼叫 `codex exec`，依核准選唯讀或工作區寫入模式。[`src/codex-command.mjs`](src/codex-command.mjs) 處理 CLI 路徑變更；[`src/python-runtime.mjs`](src/python-runtime.mjs) 探測 Python。Windows 沙箱準備、所需套件與實際 Python 啟動都要在目標機另外驗證。[`src/claude-worker.mjs`](src/claude-worker.mjs) 以受限 Claude Code 執行檔案工具，Windows 反向 worker 目前無終端機。兩端都開獨立 CLI 任務，發起端需提供必要背景。
5. [`src/review-policy.json`](src/review-policy.json) 的 `ml-review-2` 由 [`src/review-policy.mjs`](src/review-policy.mjs) 同時附加給兩個 worker。程式審查會查真實檔案、可取得的差異與基準，核對模型架構、資料、訓練、評估及測試；方案與資料任務按自己的證據評估。回覆紀錄帶規則版本與雜湊，可查是否附加。橋接器無法替使用者驗證所有審查結論。
6. [`vendor/agent-bridge/`](vendor/agent-bridge/) 是上游的 broker、儲存與相關程式。工作區設定在 `settings.json`，工作區以外的本機控制目錄保留 `approvals/`、`sessions/`、背景服務心跳和日誌。`get_task` 可按 ID 找已保存的任務；`list_tasks` 只列出該連線的紀錄。安裝時從 [`src/models.json`](src/models.json) 及 [`src/claude-models.json`](src/claude-models.json) 複製選單。Codex 同步、派送和管理視窗共用控制目錄的 `models.json`；同步預設讀取可用的本機快取，帳號可用性要用實際派送確認。

## 換帳號、換機、升級與回復

- **只換 ChatGPT 帳號**：在管理視窗確認已排隊和執行中的任務已結束。確認 `settings.json` 的 `codexCommand`，針對橋接器實際使用的 CLI 執行 `logout`、`login`、`login status`。登入時在瀏覽器選新帳號。`login status` 可核對登入方式；新帳號的身分、模型和額度仍要確認。Claude Code 帳號另由 Claude 的登入管理。
- **換 Windows 使用者或電腦**：用前述流程重新架設，在新位置重建工作區映射、模型設定及 MCP 登記。只搬程式、文件和必要的非機密設定。每個 CLI 重新登入，每個寫入任務重新核准。原對話與帳號記憶不會跟著 MCP 設定遷移。
- **升級或還原套件**：等任務結束後，保存上一版套件與本機 `settings.json` 的私人備份，切換套件版本並重跑 setup。重新載入 Cowork 插件、重開 Codex 和管理視窗。背景自動派送是獨立程序，關視窗後仍會載入舊程式。可在 Windows 登出再登入或重開機讓舊程序結束，再用管理視窗「啟動自動派送」或下次人工核准啟動新版。用 capabilities 確認版本，執行一筆唯讀測試後再測寫入。若需要回復，切回上一版程式與其對應登記，按相同順序驗證。
- **排錯順序**：先查 capabilities 的版本、`caller`、`targetAgent` 和工作區，再查 CLI 是否存在／登入、Windows 沙箱與模型是否可用。卡在已允許未派出時，查背景服務心跳與自動派送錯誤；若是逾期或任務內容不相符，發一筆新的申請。結果找不到時，用申請 ID 找 Task ID，兩端都確認連到相同控制目錄。遇到 `blocked by policy` 應保留錯誤並定位是哪一層拒絕。

## 驗證範圍與待辦

- 1.3.0 的套件自動測試涵蓋兩個 MCP 方向、單次核准、防重送、撤回、完整模型 ID、審查規則及記錄。自動測試使用模擬 worker。現有 Windows 安裝另跑通 Claude → Codex 的小型讀檔，及 Codex → Claude 的唯讀與人工核准後新增檔案。新電腦與新帳號仍需按上述步驟驗收。
- **後續待辦：讓反向 Claude 能跑 Python／測試。** 先選 WSL2、容器或虛擬機。WSL2 路線需要 WSL2、Linux 發行版及在 Linux 中可登入的 Claude Code。完成後新增受限執行方式，實測唯讀、人工核准後工作區寫入、外部路徑拒絕、取消及結果回傳。這個待辦目前尚未實作。Mac 的安裝及核准介面同樣待實機驗證。
- 其他後續驗證包括 Codex 沙箱內的 Python／專案依賴、各帳號的模型可用性，以及獨立的每日模型同步排程。
- 公開版只包含程式、通用文件、測試與上游授權。發布時排除 `.mcp.json` 本機設定、登入憑證、帳號資料庫、個人路徑、工作區內容、核准、日誌、CLI 及已安裝依賴。
