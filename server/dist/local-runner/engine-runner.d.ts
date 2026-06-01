/**
 * Engine Runner
 *
 * Drives the SHARED BrowserAgentRuntime/orchestrator with a selectable local
 * engine:
 *   --engine cdp         → raw-CDP LocalBrowser (default)
 *   --engine playwright  → PlaywrightBrowser (Playwright over CDP, locators +
 *                          actionability)
 *
 * The engine choice is INTERNAL — it is never exposed to the LLM as a tool.
 * Both engines implement the same `executeTool(tool, input)` surface the
 * orchestrator calls, so behaviour can be compared 1:1.
 *
 * Also provides `compareEngines()` for a concise side-by-side run (no secrets
 * in the output).
 */
import { CdpSession } from "./cdp.js";
import { WidgetSchemaStore } from "./widget-schema-store.js";
import { NegativeMemory } from "./negative-memory.js";
import type { ExecuteToolFn, EmailVerifier, StepEvent, ActiveLayer, WidgetResolver } from "../browser-agent/types.js";
import type { TaskOutcome } from "../browser-agent/runtime.js";
export type EngineName = "cdp" | "playwright";
export interface EngineHandle {
    engine: EngineName;
    executeTool: ExecuteToolFn;
    close: () => Promise<void>;
}
export interface CreateEngineOptions {
    debugPort: number;
    /** Starting URL to open/attach. */
    url?: string;
    screenshotSink?: (base64: string) => Promise<void> | void;
    /** Per-run path for the widget selection log. Falls back to global default. */
    selectionLogPath?: string;
    /** Sink for explicit widget events (e.g. NO_NETWORK_CANDIDATES). */
    onWidgetEvent?: (event: Record<string, any>) => void;
    /** Stealth mode (CDP engine): skip Runtime.enable + human-like mouse/timing. */
    stealth?: boolean;
}
/** Construct an engine bound to a live Chrome (remote-debugging) instance. */
export declare function createEngine(engine: EngineName, opts: CreateEngineOptions): Promise<EngineHandle & {
    snapshotFn?: (rootSel?: string) => Promise<ActiveLayer>;
    widgetResolver?: WidgetResolver;
    schemaStore?: WidgetSchemaStore;
    negativeMemory?: NegativeMemory;
    /** Live Playwright Page — only present for the Playwright engine (SoM repair). */
    page?: import("playwright-core").Page;
    /** Raw CDP session — only present for the CDP engine (stealth / screenshots). */
    cdp?: CdpSession;
}>;
export interface RunMetrics {
    engine: EngineName;
    finalStatus: TaskOutcome["status"];
    stepCount: number;
    loopGuardTriggers: number;
    overlayBlocks: number;
    virtualListScans: number;
    emailVerificationUsed: boolean;
    blockerCode?: string;
}
export interface RunWithEngineResult {
    outcome: TaskOutcome;
    metrics: RunMetrics;
}
export interface RunTaskParams {
    engine: EngineName;
    task: string;
    url?: string;
    context?: string;
    profile?: Record<string, any>;
    maxSteps?: number;
    emailVerifier?: EmailVerifier;
    debugPort: number;
    screenshotSink?: (base64: string) => Promise<void> | void;
    onStep?: (event: StepEvent) => void;
    onPayload?: (event: Record<string, any>) => void;
    onIssue?: (event: Record<string, any>) => void;
    onUsage?: (usage: {
        inputTokens: number;
        outputTokens: number;
        apiCalls: number;
        toolCalls?: number;
    }) => void;
    /** Explicit final-submit permission (default false via safety policy). */
    allowFinalSubmit?: boolean;
    /** Per-run path for the widget selection log (defaults to global .local-agent). */
    selectionLogPath?: string;
}
/** Run one task with one engine, driving the shared BrowserAgentRuntime. */
export declare function runTaskWithEngine(params: RunTaskParams): Promise<RunWithEngineResult>;
/** Compute concise comparison metrics from the orchestrator's step trace. */
export declare function computeMetrics(engine: EngineName, outcome: TaskOutcome, steps: StepEvent[]): RunMetrics;
/** Run the same task with both engines (sequentially) and return a comparison. */
export declare function compareEngines(params: Omit<RunTaskParams, "engine">): Promise<{
    cdp: RunWithEngineResult;
    playwright: RunWithEngineResult;
    table: string;
}>;
/** Render a concise, secret-free comparison table. */
export declare function renderComparison(a: RunMetrics, b: RunMetrics): string;
