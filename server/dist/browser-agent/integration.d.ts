/**
 * Integration shim between the managed agent loop and the browser-agent runtime.
 *
 * The managed loop (server/src/agent/loop.ts) runs an LLM that now sees only the
 * high-level tools (browser_run_task / browser_continue / browser_status /
 * browser_stop). When the model calls one of those, the loop routes it here.
 * We instantiate a runtime backed by the SAME low-level `executeTool` bridge
 * (the WebSocket relay to the Chrome extension, or CDP for the local runner) so
 * the orchestrator can perform perception/actions internally.
 */
import { BrowserAgentRuntime } from "./runtime.js";
import type { ExecuteToolFn } from "./types.js";
export declare function isHighLevelBrowserTool(name: string): boolean;
export interface HighLevelContext {
    runtime: BrowserAgentRuntime;
    executeTool: ExecuteToolFn;
    profile: Record<string, any>;
    /** A stable session id for this agent run. */
    defaultSessionId: string;
    /** Tracks whether the default session has been created yet. */
    ensured: {
        value: boolean;
    };
}
export declare function createHighLevelContext(executeTool: ExecuteToolFn, profile: Record<string, any>, sessionId: string): HighLevelContext;
export declare function handleHighLevelTool(ctx: HighLevelContext, name: string, input: Record<string, any>): Promise<{
    success: boolean;
    output?: any;
    error?: string;
}>;
