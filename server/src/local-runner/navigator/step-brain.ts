/**
 * Step Brain — bounded per-step reasoning for the autopilot navigator.
 *
 * For `unknown` / pure-navigation pages, the navigator delegates ONE small move
 * to the legacy per-step LLM agent loop (`runAgentLoop`) with a tight step
 * budget and a constrained task: get to the next page, never fill the
 * application form. This reuses loop.ts's existing guards (malformed-computer,
 * repeated-failure, full-read throttle) rather than reinventing them.
 */

import { runAgentLoop, type AgentLoopParams, type AgentLoopResult } from "../../agent/loop.js";
import type { ExecuteToolFn } from "../../browser-agent/types.js";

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
}

export interface StepBrainResult {
  status: "complete" | "error" | "max_steps";
  answer: string;
  steps: number;
}

const STEP_BRAIN_TASK =
  "You are navigating toward a job application form. Take the SINGLE next step " +
  "that moves toward the application: click an \"Apply\" / \"Apply Now\" button, " +
  "follow an external apply link, dismiss a cookie/consent banner, or navigate. " +
  "Do NOT fill in application form fields. Do NOT sign in or create an account. " +
  "Only advance to the next page, then stop.";

/**
 * Take one bounded navigation step. `context` carries page hints (URL, title,
 * why the navigator is stuck) so the agent loop has grounding.
 */
export async function takeNavStep(context: string, deps: StepBrainDeps): Promise<StepBrainResult> {
  const run = deps.runAgentLoopFn ?? runAgentLoop;
  const res = await run({
    task: STEP_BRAIN_TASK,
    context,
    executeTool: deps.executeTool,
    model: deps.model,
    maxSteps: deps.maxSteps ?? 4,
    profile: deps.profile,
    signal: deps.signal,
    onPayload: deps.onPayload,
  });
  return { status: res.status, answer: res.answer, steps: res.steps };
}
