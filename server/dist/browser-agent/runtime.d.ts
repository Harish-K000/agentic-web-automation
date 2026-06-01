/**
 * Browser Agent Runtime
 *
 * Owns session lifecycle and the bridge to the real browser.  A session pairs a
 * task with an ExecuteToolFn (which routes low-level tool calls to the Chrome
 * extension via the WebSocket relay, or to CDP for the local runner).
 *
 * The runtime exposes exactly the high-level surface the model-facing tools map
 * to:
 *   – runTask(...)   ← browser_run_task
 *   – continueTask() ← browser_continue
 *   – status()       ← browser_status
 *   – stop()         ← browser_stop
 *   – debugState()   ← browser_debug_state (developer-only)
 *
 * No low-level browser tool (read_page, computer, form_input, select_option,
 * inspect_ui, screenshots, javascript) is ever surfaced to the model.  Those
 * are internal-only and invoked by the orchestrator/adapters.
 */
import type { ExecuteToolFn, StepEvent, BlockerInfo, EmailVerifier } from "./types.js";
export interface SessionConfig {
    sessionId: string;
    executeTool: ExecuteToolFn;
    profile?: Record<string, any>;
    /** Directory for recipe persistence (optional). */
    recipeDir?: string;
    /** Optional Gmail-IMAP email verifier (OTP / magic link). */
    emailVerifier?: EmailVerifier;
    /**
     * Optional Playwright-native snapshot function. When provided (Playwright
     * engine path), the orchestrator calls this for perception instead of
     * buildActiveSnapshot(executeTool). Both return ActiveLayer.
     */
    snapshotFn?: (rootSel?: string) => Promise<import("./types.js").ActiveLayer>;
    widgetResolver?: import("./types.js").WidgetResolver;
    onStep?: (event: StepEvent) => void;
    /**
     * Whether the runtime may click a FINAL submit. Default false. Set true only
     * when the profile/context grants explicit auto-submit permission.
     */
    allowFinalSubmit?: boolean;
}
export declare class BrowserAgentRuntime {
    private sessions;
    createSession(config: SessionConfig): void;
    /** browser_run_task */
    runTask(sessionId: string, args: {
        task: string;
        url?: string;
        context?: string;
    }): Promise<TaskOutcome>;
    /** browser_continue — resume a blocked session with a user message/answer. */
    continueTask(sessionId: string, message: string): Promise<TaskOutcome>;
    /** browser_status */
    status(sessionId?: string): StatusReport;
    /** browser_stop */
    stop(sessionId: string, remove?: boolean): {
        stopped: boolean;
    };
    /** browser_debug_state (developer-only) */
    debugState(sessionId: string): unknown;
    private sessionSummary;
}
export interface TaskOutcome {
    status: "complete" | "blocked" | "error" | "max_steps" | "cancelled";
    answer: string;
    steps: number;
    /** Present only when status === "blocked" — gives the caller actionable info. */
    blocker?: BlockerInfo;
}
export interface SessionSummary {
    sessionId: string;
    status: string;
    task?: string;
    lastAnswer?: string;
    blocker?: BlockerInfo;
    steps?: number;
}
export interface StatusReport {
    sessions: SessionSummary[];
    error?: string;
}
