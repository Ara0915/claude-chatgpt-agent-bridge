import path from 'node:path';
import { homedir } from 'node:os';
import { readFileSync } from 'node:fs';

export const claudeModels = JSON.parse(readFileSync(new URL('./claude-models.json', import.meta.url), 'utf8'));
export const claudeEfforts = ['low', 'medium', 'high'];

export function claudeSelection(settings) {
 const model = settings.claudeModel ?? 'sonnet';
 const reasoningEffort = settings.claudeReasoningEffort ?? 'medium';
 if (!claudeModels.includes(model) || !claudeEfforts.includes(reasoningEffort)) {
  throw new Error('Claude 模型或推理強度設定無效。');
 }
 return { model, reasoningEffort };
}

export function claudeArgs(mode, selection) {
 if (!['read_only', 'workspace_write'].includes(mode)) throw new Error('Invalid permission mode.');
 const canWrite = mode === 'workspace_write';
 const tools = ['Read', 'Glob', 'Grep', ...(canWrite ? ['Edit', 'Write'] : [])];
 return [
  '--print', '--output-format', 'json', '--no-session-persistence',
  '--restricted', '--safe-mode', '--disable-slash-commands', '--no-chrome',
  '--strict-mcp-config', '--mcp-config', '{"mcpServers":{}}',
  '--permission-mode', canWrite ? 'acceptEdits' : 'dontAsk',
  '--model', selection.model, '--effort', selection.reasoningEffort,
  '--tools', ...tools,
 ];
}

export function createClaudeWorker({ policy, findCommand, runCommand, workerEnvironment }) {
 async function executable() {
  const { claudeCommand } = await policy.settings();
  const native = path.join(homedir(), '.local', 'bin', process.platform === 'win32' ? 'claude.exe' : 'claude');
  for (const candidate of claudeCommand ? [claudeCommand] : [native, 'claude']) {
   const command = await findCommand(candidate);
   if (command && !/\.(?:cmd|bat|ps1)$/i.test(command)) return command;
  }
  throw new Error('找不到 Claude Code 原生執行檔。請安裝並登入，或設定 claudeCommand。');
 }
 return {
  name: 'claude',
  kind: 'claude-code-restricted',
  async isAvailable() {
   const common = { readiness: 'unknown', shellExecution: false, supportedModes: ['read_only', 'workspace_write'] };
   try { return { ...common, installed: true, commandFound: true, executablePath: await executable() }; }
   catch (error) { return { ...common, installed: false, commandFound: false, detail: error.message }; }
  },
  async run(request) {
   const { bridge_model: model, bridge_reasoning_effort: reasoningEffort } = request.task.metadata;
   const command = await executable();
   const env = workerEnvironment('claude');
   // A delegated CLI must not inherit an interactive Claude session's nesting markers.
   delete env.CLAUDECODE;
   delete env.CLAUDE_CODE_ENTRYPOINT;
   request.signal.throwIfAborted();
   const completed = await runCommand({
    command, args: claudeArgs(request.task.mode, { model, reasoningEffort }),
    cwd: request.workspacePath, env, signal: request.signal, timeoutMs: 3600000,
    input: request.prompt + '\n\nUse the provided file tools. Shell commands and further delegation are unavailable. Report which validation was actually performed.',
   });
   let parsed;
   try { parsed = JSON.parse(completed.stdout); } catch {}
   if (completed.exitCode !== 0 || parsed?.is_error || (parsed?.subtype && parsed.subtype !== 'success')) {
    throw new Error('Claude Code: ' + (parsed?.result || parsed?.errors?.join('; ') || completed.stderr.trim() || 'Worker failed without an error message.'));
   }
   if (typeof parsed?.result !== 'string' || !parsed.result.trim()) throw new Error('Claude Code did not return a final result.');
   return {
    output: parsed.result,
    metadata: { requested_model: model, reasoning_effort: reasoningEffort, reported_models: Object.keys(parsed.modelUsage ?? {}).join(', ') }
   };
  },
 };
}
