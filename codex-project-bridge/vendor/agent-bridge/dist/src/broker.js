import { randomUUID } from "node:crypto";
import { access } from "node:fs/promises";
import { constants } from "node:fs";
import { buildDelegationPrompt } from "./prompt.js";
import { BRIDGE_VERSION, fingerprintPath } from "./instance.js";
export class AgentBridgeBroker {
    config;
    store;
    adapters;
    active = new Map();
    abortControllers = new Map();
    instanceId = randomUUID();
    startedAt = new Date().toISOString();
    constructor(config, store, adapters) {
        this.config = config;
        this.store = store;
        this.adapters = adapters;
    }
    async initialize() {
        await this.store.initialize();
        await this.store.recoverInterrupted();
        await this.store.enforceRetention(this.config.retention);
        this.schedule("claude");
        this.schedule("codex");
    }
    async capabilities() {
        const agents = await Promise.all(Object.keys(this.adapters).map(async (name) => {
            const availability = await this.adapters[name].isAvailable();
            return [name, {
                    adapter: this.adapters[name].kind,
                    enabled: this.config.agents[name].enabled,
                    ...availability
                }];
        }));
        return {
            protocol: "MCP",
            version: BRIDGE_VERSION,
            agents: Object.fromEntries(agents),
            workspaces: Object.keys(this.config.workspaces),
            defaultWorkspace: this.config.defaultWorkspace,
            maxDelegationDepth: this.config.maxDelegationDepth,
            supportedModes: ["read_only", "workspace_write"],
            execution: "asynchronous; call get_task to retrieve the result"
        };
    }
    instanceMetadata() {
        return {
            instanceId: this.instanceId,
            pid: process.pid,
            version: BRIDGE_VERSION,
            configFingerprint: fingerprintPath(this.config.configPath),
            dataDirFingerprint: fingerprintPath(this.config.dataDirectory),
            startedAt: this.startedAt
        };
    }
    async delegate(input) {
        const normalizedTask = input.task.trim();
        if (!normalizedTask)
            throw new Error("task must not be empty");
        if (normalizedTask.length > this.config.maxTaskCharacters) {
            throw new Error(`task exceeds ${this.config.maxTaskCharacters} characters`);
        }
        const contextSize = input.context?.length ?? 0;
        const criteriaSize = input.successCriteria?.reduce((total, value) => total + value.length, 0) ?? 0;
        if (normalizedTask.length + contextSize + criteriaSize > this.config.maxTaskCharacters) {
            throw new Error(`combined task, context, and success criteria exceed ${this.config.maxTaskCharacters} characters`);
        }
        if (input.sourceAgent === input.targetAgent) {
            throw new Error("sourceAgent and targetAgent must differ for cross-vendor delegation");
        }
        const availability = await this.adapters[input.targetAgent].isAvailable();
        if (!availability.installed) {
            throw new Error(`${input.targetAgent} worker command not found: ${availability.detail}`);
        }
        const workspace = input.workspace ?? this.config.defaultWorkspace;
        const workspacePath = this.config.workspaces[workspace];
        if (!workspacePath) {
            throw new Error(`Unknown workspace '${workspace}'. Allowed: ${Object.keys(this.config.workspaces).join(", ")}`);
        }
        await access(workspacePath, input.mode === "workspace_write" ? constants.R_OK | constants.W_OK : constants.R_OK);
        let delegationDepth = 0;
        if (input.parentTaskId) {
            const parent = await this.store.get(input.parentTaskId);
            if (!parent)
                throw new Error(`Parent task '${input.parentTaskId}' was not found`);
            delegationDepth = parent.delegationDepth + 1;
        }
        if (delegationDepth > this.config.maxDelegationDepth) {
            throw new Error(`Delegation depth ${delegationDepth} exceeds maximum ${this.config.maxDelegationDepth}`);
        }
        const now = new Date().toISOString();
        const task = {
            id: randomUUID(),
            targetAgent: input.targetAgent,
            sourceAgent: input.sourceAgent,
            task: normalizedTask,
            workspace,
            mode: input.mode ?? "read_only",
            ...(input.context?.trim() ? { context: input.context.trim() } : {}),
            successCriteria: input.successCriteria?.map((value) => value.trim()).filter(Boolean) ?? [],
            ...(input.parentTaskId ? { parentTaskId: input.parentTaskId } : {}),
            delegationDepth,
            status: "queued",
            createdAt: now,
            updatedAt: now,
            metadata: input.metadata ?? {}
        };
        const created = await this.store.create(task);
        this.schedule(task.targetAgent);
        return created;
    }
    get(id) {
        return this.store.get(id);
    }
    list(options) {
        return this.store.list(options);
    }
    async cancel(id) {
        const existing = await this.store.get(id);
        if (!existing)
            throw new Error(`Task '${id}' was not found`);
        if (["completed", "failed", "cancelled"].includes(existing.status))
            return existing;
        this.abortControllers.get(id)?.abort();
        const cancelled = await this.store.update(id, (task) => {
            task.status = "cancelled";
            task.completedAt = new Date().toISOString();
            task.error = "Cancelled by request.";
        });
        if (!cancelled)
            throw new Error(`Task '${id}' disappeared during cancellation`);
        return cancelled;
    }
    async waitForIdle() {
        await Promise.all(this.active.values());
    }
    schedule(agent) {
        if (this.active.has(agent))
            return;
        const run = this.runQueue(agent).finally(() => {
            this.active.delete(agent);
        });
        this.active.set(agent, run);
    }
    async runQueue(agent) {
        while (true) {
            const queued = (await this.store.list({ status: "queued", targetAgent: agent, limit: 200 }))
                .sort((a, b) => a.createdAt.localeCompare(b.createdAt))[0];
            if (!queued)
                return;
            await this.execute(queued);
        }
    }
    async execute(queued) {
        const controller = new AbortController();
        this.abortControllers.set(queued.id, controller);
        const started = await this.store.update(queued.id, (task) => {
            if (task.status !== "queued")
                return;
            task.status = "running";
            task.startedAt = new Date().toISOString();
            delete task.error;
        });
        if (!started || started.status !== "running")
            return;
        try {
            const result = await this.adapters[started.targetAgent].run({
                task: started,
                workspacePath: this.config.workspaces[started.workspace],
                prompt: buildDelegationPrompt(started),
                signal: controller.signal
            });
            await this.store.update(started.id, (task) => {
                if (task.status === "cancelled")
                    return;
                task.status = "completed";
                task.completedAt = new Date().toISOString();
                task.result = result.output;
                if (result.metadata) {
                    for (const [key, value] of Object.entries(result.metadata)) {
                        task.metadata[`worker.${key}`] = String(value);
                    }
                }
            });
        }
        catch (error) {
            await this.store.update(started.id, (task) => {
                if (task.status === "cancelled")
                    return;
                task.status = "failed";
                task.completedAt = new Date().toISOString();
                task.error = error instanceof Error ? error.message : String(error);
            });
        }
        finally {
            this.abortControllers.delete(started.id);
            await this.store.enforceRetention(this.config.retention);
        }
    }
}
//# sourceMappingURL=broker.js.map