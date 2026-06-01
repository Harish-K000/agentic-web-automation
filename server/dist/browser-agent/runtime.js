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
import { runOrchestrator } from "./orchestrator.js";
import { parseContextIntoProfile } from "./value-resolver.js";
import { isFinalSubmitAllowed } from "../local-runner/safety-policy.js";
export class BrowserAgentRuntime {
    sessions = new Map();
    createSession(config) {
        this.sessions.set(config.sessionId, {
            sessionId: config.sessionId,
            executeTool: config.executeTool,
            profile: config.profile ?? {},
            status: "idle",
            steps: [],
            emailVerifier: config.emailVerifier,
            snapshotFn: config.snapshotFn,
            widgetResolver: config.widgetResolver,
            onStep: config.onStep,
            allowFinalSubmit: config.allowFinalSubmit,
        });
    }
    /** browser_run_task */
    async runTask(sessionId, args) {
        const session = this.sessions.get(sessionId);
        if (!session)
            return errorOutcome(`Unknown session ${sessionId}`);
        session.status = "running";
        session.task = args.task;
        session.steps = [];
        session.abort = new AbortController();
        // Merge any key-value hints from the context string into the profile.
        // profile.json values take precedence; context fills in gaps.
        const effectiveProfile = args.context
            ? parseContextIntoProfile(args.context, session.profile)
            : session.profile;
        // Final-submit permission: explicit session config OR profile/context grant.
        const allowFinalSubmit = session.allowFinalSubmit ??
            isFinalSubmitAllowed(effectiveProfile, args.context);
        const result = await runOrchestrator({
            task: args.task,
            url: args.url,
            context: args.context,
            executeTool: session.executeTool,
            profile: effectiveProfile,
            signal: session.abort.signal,
            onStep: (e) => {
                session.steps.push(e);
                session.onStep?.(e);
            },
            emailVerifier: session.emailVerifier,
            snapshotFn: session.snapshotFn,
            widgetResolver: session.widgetResolver,
            allowFinalSubmit,
        });
        session.lastResult = result;
        session.lastBlocker = result.blocker;
        session.status =
            result.status === "complete"
                ? "complete"
                : result.status === "blocked"
                    ? "blocked"
                    : result.status === "cancelled"
                        ? "stopped"
                        : "error";
        return toOutcome(result);
    }
    /** browser_continue — resume a blocked session with a user message/answer. */
    async continueTask(sessionId, message) {
        const session = this.sessions.get(sessionId);
        if (!session)
            return errorOutcome(`Unknown session ${sessionId}`);
        if (!session.task)
            return errorOutcome("No prior task to continue.");
        // Inject the user's answer into the profile (best-effort) so the next run
        // can resolve the previously-missing field. If the blocker carried a field,
        // store the message under a deterministic key the resolver can find.
        if (session.lastBlocker?.field) {
            const key = session.lastBlocker.field.toLowerCase().replace(/\s+/g, "");
            session.profile[key] = message;
        }
        session.profile["__lastUserMessage"] = message;
        return this.runTask(sessionId, {
            task: `${session.task}\n\nUser guidance: ${message}`,
        });
    }
    /** browser_status */
    status(sessionId) {
        if (sessionId) {
            const s = this.sessions.get(sessionId);
            if (!s)
                return { sessions: [], error: `Unknown session ${sessionId}` };
            return { sessions: [this.sessionSummary(s)] };
        }
        return { sessions: [...this.sessions.values()].map((s) => this.sessionSummary(s)) };
    }
    /** browser_stop */
    stop(sessionId, remove = false) {
        const s = this.sessions.get(sessionId);
        if (!s)
            return { stopped: false };
        s.abort?.abort();
        s.status = "stopped";
        if (remove)
            this.sessions.delete(sessionId);
        return { stopped: true };
    }
    /** browser_debug_state (developer-only) */
    debugState(sessionId) {
        const s = this.sessions.get(sessionId);
        if (!s)
            return { error: `Unknown session ${sessionId}` };
        return {
            sessionId: s.sessionId,
            status: s.status,
            task: s.task,
            lastResult: s.lastResult,
            lastBlocker: s.lastBlocker,
            stepCount: s.steps.length,
            steps: s.steps,
        };
    }
    sessionSummary(s) {
        return {
            sessionId: s.sessionId,
            status: s.status,
            task: s.task,
            lastAnswer: s.lastResult?.answer,
            blocker: s.lastBlocker,
            steps: s.lastResult?.steps,
        };
    }
}
function toOutcome(r) {
    return {
        status: r.status,
        answer: r.answer,
        steps: r.steps,
        blocker: r.blocker,
    };
}
function errorOutcome(message) {
    return { status: "error", answer: message, steps: 0 };
}
