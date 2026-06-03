/**
 * Step Brain — bounded per-step reasoning for the autopilot navigator.
 *
 * For `unknown` / pure-navigation pages, the navigator delegates ONE small move
 * to the legacy per-step LLM agent loop (`runAgentLoop`) with a tight step
 * budget and a constrained task: get to the next page, never fill the
 * application form. This reuses loop.ts's existing guards (malformed-computer,
 * repeated-failure, full-read throttle) rather than reinventing them.
 */
import { type AgentLoopParams, type AgentLoopResult } from "../../agent/loop.js";
import type { ExecuteToolFn } from "../../browser-agent/types.js";
import type { MessageManager } from "../agent-loop/message-manager.js";
import { type AgentState } from "../agent-loop/agent-state.js";
export interface StepBrainDeps {
    executeTool: ExecuteToolFn;
    /** routing.navigatorModel */
    model: string;
    profile?: Record<string, any>;
    signal?: AbortSignal;
    onPayload?: (event: Record<string, any>) => void;
    /** Step budget for a single navigation move (default 4). */
    maxSteps?: number;
    /** Injectable for tests; defaults to the real runAgentLoop. */
    runAgentLoopFn?: (params: AgentLoopParams) => Promise<AgentLoopResult>;
    /**
     * Optional sliding-window history from the BrowserAgent loop.
     * When provided, its last N messages are prepended to the context so the
     * LLM knows what it already tried in this session.
     */
    messageManager?: MessageManager;
    /**
     * Optional accumulated agent state from the BrowserAgent loop.
     * When provided, renderState() is prepended to the context.
     */
    agentState?: AgentState;
}
export interface StepBrainResult {
    status: "complete" | "error" | "max_steps";
    answer: string;
    steps: number;
}
/**
 * Take one bounded navigation step. `context` carries page hints (URL, title,
 * why the navigator is stuck) so the agent loop has grounding.
 */
export declare function takeNavStep(context: string, deps: StepBrainDeps): Promise<StepBrainResult>;
/**
 * LLM fill-fallback: hand a stuck application form to the reference-style agent
 * loop so it can read the DOM and complete the page when the deterministic
 * Actor (recipe / orchestrator) could not. Unlike takeNavStep this is allowed to
 * fill fields and click Save/Continue, but still stops before the final Submit.
 *
 * `context` should carry the page URL/title and the deterministic blocker message
 * so the LLM knows exactly what the runtime failed to do.
 */
export declare function runFillStep(context: string, deps: StepBrainDeps): Promise<StepBrainResult>;
/**
 * LLM-driven auth step: handles login OR account-creation for any ATS/platform.
 *
 * The deterministic auth handlers (fillCredentials + clickAuthSubmit) are fragile
 * on multi-step flows (Workday: email-first → password next, or email-first →
 * create-account). This hands the auth page directly to the LLM with the actual
 * credentials from the profile so it can read the DOM and drive every step.
 *
 * The LLM is told: complete the sign-in OR create-account flow, stop when past
 * the auth gate (logged in + application page visible). Budget: 16 steps.
 */
export declare function runAuthStep(context: string, deps: StepBrainDeps & {
    email?: string;
    password?: string;
}): Promise<StepBrainResult>;
