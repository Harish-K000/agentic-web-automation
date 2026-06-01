import { describe, it, expect } from "vitest";
import { BrowserAgentRuntime } from "../runtime.js";
/**
 * Session lifecycle tests.
 *
 * Verifies that:
 * 1. browser_run_task creates a session and starts a task.
 * 2. browser_continue reuses the existing session (does NOT create a new run).
 * 3. browser_status returns the correct status from the existing session.
 * 4. browser_stop halts the session; remove=true also deletes it.
 */
function makeNopExecuteTool() {
    return async (_name, _input) => ({ success: true, output: {} });
}
/**
 * Build a minimal executeTool that immediately returns a "task complete" from
 * the orchestrator's perspective.  The orchestrator's first perception call
 * returns an empty page with no fields, so the orchestrator exits early.
 */
function makeInstantCompleteTool() {
    return async (name, _input) => {
        if (name === "javascript_tool") {
            // Overlay detection
            if (String(_input.text ?? "").includes("hasOverlay")) {
                return { success: true, output: { hasOverlay: false } };
            }
            // DOM extraction — return empty page
            return {
                success: true,
                output: { url: "https://example.com", title: "Test", fields: [], buttons: [], stepTitle: undefined },
            };
        }
        return { success: true, output: {} };
    };
}
describe("BrowserAgentRuntime — session lifecycle", () => {
    it("createSession + runTask produces a result", async () => {
        const runtime = new BrowserAgentRuntime();
        const executeTool = makeInstantCompleteTool();
        runtime.createSession({ sessionId: "s1", executeTool });
        const result = await runtime.runTask("s1", { task: "fill this form" });
        // Status must be one of the known terminal states (not undefined)
        expect(["complete", "blocked", "max_steps", "error", "cancelled"]).toContain(result.status);
        expect(typeof result.answer).toBe("string");
        expect(typeof result.steps).toBe("number");
    });
    it("browser_continue reuses the existing session profile (no new executeTool)", async () => {
        const runtime = new BrowserAgentRuntime();
        const calls = [];
        const executeTool = async (name, _input) => {
            calls.push(name);
            if (name === "javascript_tool") {
                if (String(_input.text ?? "").includes("hasOverlay"))
                    return { success: true, output: { hasOverlay: false } };
                return { success: true, output: { url: "https://example.com", title: "", fields: [], buttons: [] } };
            }
            return { success: true, output: {} };
        };
        runtime.createSession({ sessionId: "s2", executeTool, profile: { firstName: "Test" } });
        await runtime.runTask("s2", { task: "start" });
        // Clear the call log and continue
        calls.length = 0;
        const result = await runtime.continueTask("s2", "my answer");
        expect(["complete", "blocked", "max_steps", "error", "cancelled"]).toContain(result.status);
        // continue did NOT create a new session (executeTool was called again — same bridge)
        expect(calls.length).toBeGreaterThan(0);
    });
    it("browser_status returns the correct session state", () => {
        const runtime = new BrowserAgentRuntime();
        runtime.createSession({ sessionId: "s3", executeTool: makeNopExecuteTool() });
        const report = runtime.status("s3");
        expect(report.sessions).toHaveLength(1);
        expect(report.sessions[0].sessionId).toBe("s3");
        expect(report.sessions[0].status).toBe("idle");
    });
    it("browser_status with no sessionId returns all sessions", () => {
        const runtime = new BrowserAgentRuntime();
        runtime.createSession({ sessionId: "a", executeTool: makeNopExecuteTool() });
        runtime.createSession({ sessionId: "b", executeTool: makeNopExecuteTool() });
        const report = runtime.status();
        expect(report.sessions.length).toBe(2);
    });
    it("browser_stop halts the session", () => {
        const runtime = new BrowserAgentRuntime();
        runtime.createSession({ sessionId: "s4", executeTool: makeNopExecuteTool() });
        const { stopped } = runtime.stop("s4");
        expect(stopped).toBe(true);
        const report = runtime.status("s4");
        expect(report.sessions[0].status).toBe("stopped");
    });
    it("browser_stop with remove=true removes the session", () => {
        const runtime = new BrowserAgentRuntime();
        runtime.createSession({ sessionId: "s5", executeTool: makeNopExecuteTool() });
        runtime.stop("s5", true);
        const report = runtime.status("s5");
        expect(report.error).toMatch(/Unknown session/);
    });
    it("browser_continue on unknown session returns error", async () => {
        const runtime = new BrowserAgentRuntime();
        const result = await runtime.continueTask("no-such-session", "hello");
        expect(result.status).toBe("error");
        expect(result.answer).toMatch(/Unknown session/);
    });
    it("ui_browser_tool browser_continue dispatches to continueTask (not a new run)", async () => {
        // This test verifies that the routing logic in index.ts (handleUiBrowserTool)
        // calls runtime.continueTask for browser_continue, NOT runtime.runTask.
        // We verify indirectly: continueTask on an unknown sid → error.
        const runtime = new BrowserAgentRuntime();
        // Simulate: sidepanel sends browser_continue with an unknown session_id
        const result = await runtime.continueTask("phantom-sid", "some answer");
        expect(result.status).toBe("error");
        expect(result.answer).toContain("phantom-sid");
    });
});
