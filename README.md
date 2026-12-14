# Codex Project Bridge 1.3.0

本 fork 基於 [JC Harvey 的 Claude + ChatGPT Agent Bridge v0.2.0](https://github.com/jcharveyjr/claude-chatgpt-agent-bridge/tree/v0.2.0)，並沿用 [MIT 授權](LICENSE)。這個版本為 Windows 的 Claude Cowork、Claude Code 與 Codex 加入以下工作流程。

- **雙向委派**：Claude Cowork 可呼叫 Codex，Codex 可呼叫本機 Claude Code，兩端都能取得任務結果。
- **工作區與寫入核准**：用同一個管理視窗切換專案資料夾、選模型與思考強度、追蹤進度。任務預設唯讀，寫入須由使用者逐筆核准，核准後自動派送。
- **共用審查準則**：兩端的執行者會收到同一套獨立審查準則，涵蓋程式退化、測試與性能驗證。Windows 上的 Claude 執行端目前支援檔案操作，終端機執行仍列為待辦。

## 安裝 1.3.0

在 Windows 準備 Node.js 20 以上與 npm、已登入的 Codex CLI，以及支援本機自訂 MCP 插件的 Claude Cowork。若要由 Codex 委派給 Claude，也需要已登入的 Claude Code。在本 repository 根目錄執行：

```powershell
cd codex-project-bridge
npm install --ignore-scripts
npm run setup
```

開啟 setup 印出的 `Open-Manager.cmd` 設定工作區，再依 [使用與交接說明](codex-project-bridge/MAINTENANCE.md) 登記兩個方向的 MCP 連線。可查閱 [套件 README](codex-project-bridge/README.md) 與 [版本紀錄](codex-project-bridge/CHANGELOG.md)。

---

以下保留上游專案的 README。

# Claude + ChatGPT Agent Bridge

Agent Bridge is a working MCP task broker that lets Claude and Codex/ChatGPT agents assign bounded work to one another, continue independently, and retrieve the peer result later.

The linked Cognito Forms video demonstrates a useful shared-tool pattern: both AI products connect to one external MCP-backed system. Agent Bridge extends that pattern with a task queue and worker adapters, because sharing a connector alone does not create agent-to-agent delegation.

## Documentation

New here? Start with the [User Guide](docs/USER_GUIDE.md). See also the
[Demo Console](docs/DEMO-CONSOLE.md), [Development workflow](docs/DEVELOPMENT.md),
[Setup Tutorial](docs/TUTORIAL.md),
and [Validation and Compatibility](docs/VALIDATION.md).

## Current Status

- Working MCP server over local stdio and remote-capable Streamable HTTP
- Persistent asynchronous task queue
- Claude Code and Codex CLI worker adapters
- Read-only and workspace-write modes
- Workspace allowlist instead of arbitrary paths
- Cancellation, restart recovery, nesting limits, and circular-delegation protection
- Static bearer authentication for local/private setups
- OAuth/JWT protected-resource support for hosted connectors
- Shared Claude/Codex delegation skill and plugin scaffolds
- Automated protocol and queue tests
- Real authenticated Codex-to-Claude and Claude-to-Codex Windows handoffs completed
- Loopback-only demo console with live task submission, polling, results, and cancellation

See [Validation and Compatibility](docs/VALIDATION.md) for what is proven, what depends on account access, and the product-by-product support matrix. Follow [Setup Tutorial](docs/TUTORIAL.md) to install it.

## Quick Local Start

On Windows, macOS, or Linux, the repeatable setup command checks the prerequisites, builds and tests the bridge, creates the local config if needed, and registers the MCP endpoint with both CLIs:

```bash
node scripts/setup-local.mjs
```

To make a particular project the default allowed workspace during setup:

```powershell
node .\scripts\setup-local.mjs --workspace-name my-project --workspace "C:\path\to\project"
```

Existing config and MCP registrations are preserved. To perform the same steps manually:

```bash
npm install
npm run build
cp bridge.config.example.json bridge.config.json
npm run doctor
```

Edit `bridge.config.json` so its named workspaces point to the project folders the agents may access. Start the single local broker before opening either agent:

```bash
npm run start:http
```

Windows can run the broker detached with `npm run start:windows` and stop it with `npm run stop:windows`. The setup tutorial also shows the optional sign-in startup entry.

Open `http://127.0.0.1:8787/console/` for the local demo console.

Connect both Claude Code and Codex to `http://127.0.0.1:8787/mcp` using the examples in `configs/`. One shared HTTP process is the recommended two-agent setup. Stdio is included for single-client or diagnostic use.

The MCP tools are:

- `agent_bridge_capabilities`
- `delegate_task`
- `get_task`
- `list_tasks`
- `cancel_task`

## Security Model

The bridge never asks for or copies ChatGPT or Claude session tokens. Local workers reuse the authenticated `claude` and `codex` CLIs on the same machine. HTTP deployment requires a bearer token or OAuth/JWT configuration when it binds outside loopback. Provider API/CLI credentials remain on the worker host and are not returned through MCP.

See [Security](docs/SECURITY.md) before exposing the HTTP endpoint.
