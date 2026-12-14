import { ClaudeCliAdapter } from "./claude-cli.js";
import { CodexCliAdapter } from "./codex-cli.js";
import { MockAdapter } from "./mock.js";
export function buildAdapters(config) {
    return {
        claude: buildAdapter("claude", config),
        codex: buildAdapter("codex", config)
    };
}
function buildAdapter(name, config) {
    const agent = config.agents[name];
    switch (agent.adapter) {
        case "claude-cli":
            if (name !== "claude")
                throw new Error("claude-cli adapter can only be assigned to claude");
            return new ClaudeCliAdapter(agent);
        case "codex-cli":
            if (name !== "codex")
                throw new Error("codex-cli adapter can only be assigned to codex");
            return new CodexCliAdapter(agent);
        case "mock":
            return new MockAdapter(name);
    }
}
//# sourceMappingURL=index.js.map