# Codex Project Bridge

See [CHANGELOG.md](CHANGELOG.md) for version history and the release numbering policy.

See [使用與交接說明](MAINTENANCE.md) for installation, operation, architecture, account migration, and recovery.

Delegate local tasks in both directions between Claude Cowork / Claude Code and Codex. One fixed plugin, separate folder settings, read-only by default. Writes require a human to approve one exact task in an independent Windows management window.

## Requirements

- Node.js 20+ and npm.
- A working Codex CLI with existing login.
- Claude Cowork with local MCP/plugin support.
- Windows for the graphical approval manager. The broker and mock tests also run on Linux; a Linux approval UI is not included.

## Install

Clone or download this repository, then run:

```powershell
npm install --ignore-scripts
npm run setup
```

Setup preserves existing settings and creates a local .mcp.json using this computer's Node and repository paths. Local settings/approvals are stored under the user's .codex-project-bridge directory, outside the repository. CODEX_PROJECT_BRIDGE_HOME overrides that location. Open the generated Open-Manager.cmd to add project folders and select a default.

Import this repository as a custom Cowork plugin. If uploading an archive, include .claude-plugin/plugin.json, .mcp.json, and skills/ at the archive root. Keep the installed repository and node_modules in place. The generated .mcp.json is specific to your computer and must not be published; each user runs setup to generate their own. This repository contains a reusable .mcp.json.example instead.

In Cowork: “Use project-bridge to inspect the selected workspace in read_only mode. Track the same task ID to completion and show the actual Codex result.”

## Human-approved changes

Claude calls request_write_approval with a concrete task, folder, context, and success criteria. No worker is started. The human reviews the complete request in the management window and clicks Allow and Start. This starts a hidden Windows supervisor and automatically queues only that grant. A per-directory named mutex keeps one automatic service; its Codex tasks run serially. Claude polls get_write_approval for task_id, then get_task for results. It must not submit the same task again. Old grants without the autoSubmit flag are never automatically swept up.

Each grant is single-use, expires after 8 hours, and is checked again at worker start and during execution. Changed task content or folder requires new approval. Revocation requests worker cancellation; it does not roll back edits already made. Each worker has a one-hour timeout. No MCP tool grants approval.

Folder changes are read dynamically; adding/switching a folder does not require rebuilding the plugin or restarting the server. Code updates require restarting the MCP server.

## Delegate from Codex to Claude

Install and sign in to Claude Code with support for restricted mode and safe mode. On Windows the bridge finds the native executable in the user's .local/bin or on PATH. Set claudeCommand in the bridge settings for an alternate native executable.

Use Codex's local MCP configuration to register a stdio server named codex_project_bridge, with Node as the command and the absolute src/server.mjs path followed by --caller=codex as arguments. If using a custom control directory, pass the same CODEX_PROJECT_BRIDGE_HOME as the Cowork plugin. In Codex, ask the bridge to delegate the task to Claude. The same human approval window covers both directions. It displays the destination and keeps separate model settings.

The reverse worker uses Claude Code's restricted mode and gives it only workspace file tools. Windows shell and Python execution are unavailable through that worker. Claude responds as a separate CLI session, using its own account.

## Tools

agent_bridge_capabilities, request_write_approval, get_write_approval, delegate_task, get_task, list_tasks, cancel_task.

## Security and operational limits

- Application-level human approval, not isolation from other software with the same operating-system user privileges. Do not let agents edit control files or approve themselves.
- Read-only mode may read other accessible files; workspace selection is not a complete read boundary.
- Write workers use Codex workspace-write, no additional writable roots, and no sandbox network access. User config is ignored to prevent inherited extra roots/custom tools. On Windows the elevated sandbox backend is selected explicitly; existing administrator-approved setup is required. The bridge does not disable sandboxing if setup is absent.
- The model is explicitly selected with CLI --model (setup default: gpt-6.1-sol, reasoning medium). Capabilities and each task record expose the requested selection; backend model identity is not independently attested. No credentials are bundled.
- Each MCP connection has a separate task store; get_task also reads persisted local session results. GUI automatic tasks run in their own background service and continue when the management window or Cowork is closed. Restarting does not automatically resume interrupted workers. list_tasks is current-session only. The service waits in the background without calling a model while idle; it exits on Windows logout/shutdown. A stopped service can be started again from the progress page. Results are retrieved via get_task, not in the Codex desktop chat list.
- completed means the CLI returned a final response; it does not guarantee the requested review succeeded. Read the actual result and validation evidence.

## Default independent review

Every worker receives bridge-owned review-policy.json guidelines independent of the delegating agent context. The policy covers model architecture, physics/loss/gradient changes, data leakage, training and evaluation settings, and weakened metrics/tests. Reports must separate observed defects, suspected risks, executed tests, and unverified performance. Missing or invalid rules block launch. Capabilities expose the rule version/hash; successful task metadata records the injected policy hash. This proves which instructions were attached, not that a review caught every defect. It does not intercept writes made by Claude outside this bridge or replace a trusted Git baseline and human review.

## Test

```text
npm test
```

Tests use mock workers, including default read-only, exact-task binding, replay/concurrency, expiry, revocation, running-worker abort, dynamic folders, and MCP integration. They do not call a model or prove real Codex/Cowork compatibility on every machine. Real Windows backend regression needs a host smoke test.

## Attribution

Based on JC Harvey's MIT-licensed [Agent Bridge](https://github.com/jcharveyjr/claude-chatgpt-agent-bridge), v0.2.0. See NOTICE.md and preserved upstream licenses. Not an official OpenAI/Anthropic plugin.
