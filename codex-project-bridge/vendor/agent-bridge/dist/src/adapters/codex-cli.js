import { findCommand, runCommand, workerEnvironment } from "./command.js";
export class CodexCliAdapter {
    config;
    name = "codex";
    kind = "codex-cli";
    constructor(config) {
        this.config = config;
    }
    async isAvailable() {
        if (!this.config.enabled) {
            return {
                installed: false,
                commandFound: false,
                readiness: "unknown",
                providerCheck: "not performed",
                detail: "disabled in configuration"
            };
        }
        const executable = await findCommand(this.config.command);
        if (!executable) {
            return {
                installed: false,
                commandFound: false,
                readiness: "unknown",
                providerCheck: "not performed",
                detail: `command '${this.config.command}' was not found in PATH`
            };
        }
        return {
            installed: true,
            commandFound: true,
            executablePath: executable,
            readiness: "unknown",
            providerCheck: "not performed",
            detail: `found at ${executable}; readiness not verified (no auth/quota check performed)`
        };
    }
    async run(request) {
        const sandbox = request.task.mode === "read_only" ? "read-only" : "workspace-write";
        const args = [
            "--ask-for-approval",
            "never",
            "exec",
            "--ephemeral",
            "--json",
            "--sandbox",
            sandbox,
            "--skip-git-repo-check"
        ];
        if (this.config.model)
            args.push("--model", this.config.model);
        args.push(request.prompt);
        const completed = await runCommand({
            command: this.config.command,
            args,
            cwd: request.workspacePath,
            signal: request.signal,
            timeoutMs: this.config.timeoutMs,
            env: workerEnvironment("codex"),
            completionMarker: '"type":"turn.completed"'
        });
        if (completed.exitCode !== 0) {
            throw new Error(`Codex exited with ${completed.exitCode}: ${completed.stderr.trim()}`);
        }
        const events = [];
        for (const line of completed.stdout.split(/\r?\n/).filter(Boolean)) {
            try {
                events.push(JSON.parse(line));
            }
            catch {
                // Ignore non-JSON progress lines; the final result still must be present below.
            }
        }
        const failure = events.findLast((event) => event.type === "turn.failed" || event.type === "error");
        if (failure)
            throw new Error(failure.message ?? "Codex reported a failed turn.");
        const messages = events
            .filter((event) => event.type === "item.completed" && event.item?.type === "agent_message")
            .map((event) => event.item?.text?.trim())
            .filter((text) => Boolean(text));
        const output = messages.at(-1);
        if (!output)
            throw new Error("Codex completed without an agent message in its JSONL output.");
        return { output };
    }
}
//# sourceMappingURL=codex-cli.js.map