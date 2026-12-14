export class MockAdapter {
    name;
    handler;
    kind = "mock";
    constructor(name, handler = async (request) => ({
        output: `Mock ${request.task.targetAgent} completed: ${request.task.task}`
    })) {
        this.name = name;
        this.handler = handler;
    }
    async isAvailable() {
        return {
            installed: true,
            commandFound: true,
            readiness: "unknown",
            providerCheck: "not performed",
            detail: "in-process test adapter"
        };
    }
    run(request) {
        return this.handler(request);
    }
}
//# sourceMappingURL=mock.js.map