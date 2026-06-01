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

import { BrowserAgentRuntime, type TaskOutcome } from "./runtime.js";
import type { ExecuteToolFn } from "./types.js";

const HIGH_LEVEL_TOOLS = new Set([
  "browser_run_task",
  "browser_continue",
  "browser_status",
  "browser_stop",
  "browser_debug_state",
]);

export function isHighLevelBrowserTool(name: string): boolean {
  return HIGH_LEVEL_TOOLS.has(name);
}

export interface HighLevelContext {
  runtime: BrowserAgentRuntime;
  executeTool: ExecuteToolFn;
  profile: Record<string, any>;
  /** A stable session id for this agent run. */
  defaultSessionId: string;
  /** Tracks whether the default session has been created yet. */
  ensured: { value: boolean };
}

export function createHighLevelContext(
  executeTool: ExecuteToolFn,
  profile: Record<string, any>,
  sessionId: string
): HighLevelContext {
  return {
    runtime: new BrowserAgentRuntime(),
    executeTool,
    profile,
    defaultSessionId: sessionId,
    ensured: { value: false },
  };
}

function ensureSession(ctx: HighLevelContext): void {
  if (!ctx.ensured.value) {
    ctx.runtime.createSession({
      sessionId: ctx.defaultSessionId,
      executeTool: ctx.executeTool,
      profile: ctx.profile,
    });
    ctx.ensured.value = true;
  }
}

export async function handleHighLevelTool(
  ctx: HighLevelContext,
  name: string,
  input: Record<string, any>
): Promise<{ success: boolean; output?: any; error?: string }> {
  ensureSession(ctx);
  const sid = input.session_id || ctx.defaultSessionId;

  try {
    switch (name) {
      case "browser_run_task": {
        const outcome: TaskOutcome = await ctx.runtime.runTask(sid, {
          task: String(input.task ?? ""),
          url: input.url,
          context: input.context,
        });
        return { success: outcome.status !== "error", output: { session_id: sid, ...outcome } };
      }
      case "browser_continue": {
        const outcome = await ctx.runtime.continueTask(sid, String(input.message ?? ""));
        return { success: outcome.status !== "error", output: { session_id: sid, ...outcome } };
      }
      case "browser_status": {
        return { success: true, output: ctx.runtime.status(input.session_id) };
      }
      case "browser_stop": {
        return { success: true, output: ctx.runtime.stop(sid, Boolean(input.remove)) };
      }
      case "browser_debug_state": {
        return { success: true, output: ctx.runtime.debugState(sid) };
      }
      default:
        return { success: false, error: `Not a high-level browser tool: ${name}` };
    }
  } catch (err: any) {
    return { success: false, error: err?.message ?? String(err) };
  }
}
