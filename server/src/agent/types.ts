/**
 * agent/types.ts — shared types for the agentic loop.
 * Self-contained so every layer (loop, guard, cache, verify, action) can import
 * from here without circular deps.
 */

export interface BlockerInfo {
  errorCode:
    | "LOOP_GUARD_STOPPED"
    | "FINAL_SUBMIT_CONFIRMATION_REQUIRED"
    | "SENSITIVE_DATA_REQUIRED"
    | "USER_INPUT_REQUIRED"
    | "EMAIL_CREDENTIALS_REQUIRED"
    | "EMAIL_NOT_FOUND"
    | "OVERLAY_BLOCKING"
    | "AUTH_REQUIRED"
    | string;
  message: string;
  field?: string;
}

/** One action the loop dispatched, recorded in the cache on success. */
export interface LoopAction {
  tool: string;
  params: Record<string, unknown>;
}

/** For the loop-guard's per-action fail counting. */
export interface GuardAction {
  tool: string;
  label?: string;
  value?: string;
}

export interface LoopGuardEntry {
  layerKey: string;
  actionKey: string;
  failCount: number;
  lastErrorCode?: string;
}

export interface ToolResult {
  ok: boolean;
  output: string;
  blocker?: BlockerInfo;
}

export interface AgentResult {
  status: "complete" | "blocked" | "cancelled" | "max_steps";
  answer: string;
  steps: number;
  blocker?: BlockerInfo;
  llmCalls: number;
  cacheHits: number;
}

export interface AgentOptions {
  task: string;
  url?: string;
  profile?: Record<string, unknown>;
  maxSteps?: number;
  allowFinalSubmit?: boolean;
  noCacheRead?: boolean;
  noCacheWrite?: boolean;
  signal?: AbortSignal;
  onStep?: (event: StepEvent) => void;
  /** Inject a custom LLM fn for testing. Defaults to llm/client.ts callLLM. */
  callLLM?: LLMCallFn;
  /** LLM model ID override (default: the active provider's configured model). */
  model?: string;
  /** Attach a set-of-marks screenshot each step (default true; needs a vision provider). */
  useVision?: boolean;
  /** Gmail IMAP email verifier for OTP/magic-link steps. */
  emailVerifier?: import("../domain/gmail/types.js").EmailVerifier;
  /** Directory for the act-cache JSON. Defaults to process.cwd()/cache. */
  cacheDir?: string;
  /**
   * Pre-created ActCache instance. Takes precedence over cacheDir.
   * Primarily for tests that need to share one cache across multiple runAgentLoop calls.
   */
  cache?: import("./cache.js").ActCache;
}

export interface StepEvent {
  step: number;
  type: "perception" | "action" | "tool_result" | "cache_hit" | "verify" | "blocker" | "complete";
  tool?: string;
  detail?: string;
  /** For tool_result events: the exact input the tool was called with. */
  input?: Record<string, unknown>;
  /** For tool_result events: the exact text returned to the LLM (what it sees next). */
  output?: string;
  /** For tool_result events: whether the tool reported success. */
  ok?: boolean;
}

// LLM plumbing — keeps agent/loop.ts from importing llm/client.ts directly.
export type LLMCallFn = (params: {
  messages: Array<{ role: "user" | "assistant"; content: any }>;
  system: Array<{ type: "text"; text: string }>;
  tools: Array<{ name: string; description: string; input_schema: Record<string, any> }>;
  model?: string;
  maxTokens?: number;
  signal?: AbortSignal;
}) => Promise<{
  content: Array<any>;
  stop_reason: string;
  usage: { input_tokens: number; output_tokens: number };
}>;
