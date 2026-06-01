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

import { CdpSession, createOrAttachTarget, preflightChrome, createNewTab, pickPageTarget } from "./cdp.js";
import { LocalBrowser } from "./browser.js";
import { PlaywrightBrowser } from "./playwright-browser.js";
import { buildPlaywrightSnapshot } from "./playwright-snapshot.js";
import { createPlaywrightWidgetResolver } from "./widget-resolver.js";
import { WidgetSchemaStore } from "./widget-schema-store.js";
import { NegativeMemory } from "./negative-memory.js";
import { SelectionLog } from "./selection-log.js";
import { BrowserAgentRuntime } from "../browser-agent/runtime.js";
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
export async function createEngine(
  engine: EngineName,
  opts: CreateEngineOptions
): Promise<EngineHandle & {
  snapshotFn?: (rootSel?: string) => Promise<ActiveLayer>;
  widgetResolver?: WidgetResolver;
  schemaStore?: WidgetSchemaStore;
  negativeMemory?: NegativeMemory;
  /** Live Playwright Page — only present for the Playwright engine (SoM repair). */
  page?: import("playwright-core").Page;
  /** Raw CDP session — only present for the CDP engine (stealth / screenshots). */
  cdp?: CdpSession;
}> {
  if (engine === "playwright") {
    // Preflight: confirm we can attach to a visible Chrome before doing anything.
    const targets = await preflightChrome(opts.debugPort);

    // When a URL is provided, open a NEW visible tab for it; otherwise attach to
    // an existing page target. Never silently attach to a hidden/background one.
    let attached;
    if (opts.url) {
      attached = await createNewTab(opts.debugPort, opts.url);
    } else {
      attached = pickPageTarget(targets);
    }
    console.error(`[local-runner] Attached browser target: ${attached?.title || "(untitled)"} ${attached?.url || ""}`);

    const pw = new PlaywrightBrowser({
      cdpEndpoint: `http://127.0.0.1:${opts.debugPort}`,
      screenshotSink: opts.screenshotSink,
      preferUrl: opts.url ?? attached?.url,
    });
    await pw.init();
    // The new tab is already navigating to opts.url; only navigate if page
    // selection did not land on the intended URL (no extra browser launcher).
    if (opts.url) {
      let host = "";
      try { host = new URL(opts.url).host; } catch { /* ignore */ }
      if (host && !pw.getPage().url().includes(host)) {
        await pw.executeTool("navigate", { url: opts.url });
      }
    }

    // Playwright-native snapshot (role-locators + ARIA instead of JS extraction).
    const snapshotFn = (rootSel?: string) => buildPlaywrightSnapshot(pw.getPage(), rootSel);

    // Click+Catch+Learn widget resolver — bound to the live page and schema store.
    // NegativeMemory is per-run (fresh per engine); SelectionLog appends to the
    // shared .local-agent/selection-log.jsonl for candidate-ranking observability.
    const schemaStore = new WidgetSchemaStore(WidgetSchemaStore.defaultPath(process.cwd()));
    await schemaStore.load();
    const negativeMemory = new NegativeMemory();
    // Per-run selection log when a workspace path is supplied; else global.
    const selectionLog = new SelectionLog(
      opts.selectionLogPath ?? SelectionLog.defaultPath(process.cwd())
    );
    const widgetResolver: WidgetResolver = createPlaywrightWidgetResolver(
      pw.getPage(),
      schemaStore,
      { negativeMemory, selectionLog, onEvent: opts.onWidgetEvent }
    );

    return {
      engine,
      executeTool: (t, i) => pw.executeTool(t, i),
      close: () => pw.close(),
      snapshotFn,
      widgetResolver,
      schemaStore,
      negativeMemory,
      page: pw.getPage(),
    };
  }

  // Default: raw CDP engine. createOrAttachTarget runs the preflight and opens
  // a new visible tab for opts.url (or attaches to an existing page target).
  const target = await createOrAttachTarget(opts.debugPort, opts.url);
  if (!target.webSocketDebuggerUrl) {
    throw new Error("Selected Chrome target has no debugger URL.");
  }
  console.error(`[local-runner] Attached browser target: ${target.title || "(untitled)"} ${target.url || ""}`);
  const cdp = new CdpSession(target.webSocketDebuggerUrl);
  const browser = new LocalBrowser(cdp, opts.screenshotSink, { stealth: opts.stealth });
  await browser.init();
  if (opts.stealth) console.error("[local-runner] Stealth ON (CDP Runtime.enable skipped + human-like mouse/timing)");
  return {
    engine,
    executeTool: (t, i) => browser.executeTool(t, i),
    close: async () => cdp.close(),
    cdp,
  };
}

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
  onUsage?: (usage: { inputTokens: number; outputTokens: number; apiCalls: number; toolCalls?: number }) => void;
  /** Explicit final-submit permission (default false via safety policy). */
  allowFinalSubmit?: boolean;
  /** Per-run path for the widget selection log (defaults to global .local-agent). */
  selectionLogPath?: string;
}

/** Run one task with one engine, driving the shared BrowserAgentRuntime. */
export async function runTaskWithEngine(params: RunTaskParams): Promise<RunWithEngineResult> {
  const handle = await createEngine(params.engine, {
    debugPort: params.debugPort,
    url: params.url,
    screenshotSink: params.screenshotSink,
    selectionLogPath: params.selectionLogPath,
    onWidgetEvent: (event) => {
      // NO_NETWORK_CANDIDATES and other widget events surface as explicit issues.
      try { params.onIssue?.({ type: "widget_event", engine: params.engine, ...event }); } catch { /* logging must not affect automation */ }
    },
  });

  const runtime = new BrowserAgentRuntime();
  const sessionId = `${params.engine}-${Date.now().toString(36)}`;
  let toolCalls = 0;
  const emitPayload = (event: Record<string, any>) => {
    try { params.onPayload?.(event); } catch { /* logging must not affect automation */ }
  };
  const emitIssue = (event: Record<string, any>) => {
    try { params.onIssue?.(event); } catch { /* logging must not affect automation */ }
  };
  const executeTool: ExecuteToolFn = async (toolName, input) => {
    const toolCallId = `${params.engine}-${Date.now().toString(36)}-${++toolCalls}`;
    const started = Date.now();
    emitPayload({ type: "tool_call", engine: params.engine, sessionId, toolCallId, toolName, input });
    params.onUsage?.({ inputTokens: 0, outputTokens: 0, apiCalls: 0, toolCalls });
    try {
      const result = await handle.executeTool(toolName, input);
      emitPayload({
        type: "tool_result",
        engine: params.engine,
        sessionId,
        toolCallId,
        toolName,
        durationMs: Date.now() - started,
        success: result.success,
        error: result.error,
        output: result.output,
        screenshot: result.screenshot,
      });
      if (result.error) {
        emitIssue({ type: "tool_result_error", engine: params.engine, sessionId, toolName, input, error: result.error });
      }
      return result;
    } catch (err: any) {
      emitIssue({ type: "tool_exception", engine: params.engine, sessionId, toolName, input, message: err.message, stack: err.stack });
      throw err;
    }
  };
  runtime.createSession({
    sessionId,
    executeTool,
    profile: params.profile ?? {},
    emailVerifier: params.emailVerifier,
    snapshotFn: (handle as any).snapshotFn,
    widgetResolver: (handle as any).widgetResolver,
    onStep: params.onStep,
    allowFinalSubmit: params.allowFinalSubmit,
  });

  let outcome: TaskOutcome;
  try {
    outcome = await runtime.runTask(sessionId, {
      task: params.task,
      url: params.url,
      context: params.context,
    });
  } finally {
    await handle.close().catch(() => {});
  }

  const debug = runtime.debugState(sessionId) as { steps?: StepEvent[] };
  const metrics = computeMetrics(params.engine, outcome, debug.steps ?? []);
  return { outcome, metrics };
}

/** Compute concise comparison metrics from the orchestrator's step trace. */
export function computeMetrics(
  engine: EngineName,
  outcome: TaskOutcome,
  steps: StepEvent[]
): RunMetrics {
  let overlayBlocks = 0;
  let virtualListScans = 0;
  let emailVerificationUsed = false;

  for (const ev of steps) {
    const a = ev.action;
    if (!a) continue;
    if (a.type === "DismissOverlay" || a.type === "StartApplication") overlayBlocks++;
    if (a.type === "SelectOption" || a.type === "SearchPromptAndSelect") virtualListScans++;
    if (a.type === "WaitForEmailVerification") emailVerificationUsed = true;
  }

  return {
    engine,
    finalStatus: outcome.status,
    stepCount: outcome.steps,
    loopGuardTriggers: outcome.blocker?.errorCode === "LOOP_GUARD_STOPPED" ? 1 : 0,
    overlayBlocks,
    virtualListScans,
    emailVerificationUsed,
    blockerCode: outcome.blocker?.errorCode,
  };
}

/** Run the same task with both engines (sequentially) and return a comparison. */
export async function compareEngines(
  params: Omit<RunTaskParams, "engine">
): Promise<{ cdp: RunWithEngineResult; playwright: RunWithEngineResult; table: string }> {
  const cdp = await runTaskWithEngine({ ...params, engine: "cdp" });
  const playwright = await runTaskWithEngine({ ...params, engine: "playwright" });
  return { cdp, playwright, table: renderComparison(cdp.metrics, playwright.metrics) };
}

/** Render a concise, secret-free comparison table. */
export function renderComparison(a: RunMetrics, b: RunMetrics): string {
  const rows: Array<[string, string, string]> = [
    ["final status", a.finalStatus, b.finalStatus],
    ["steps", String(a.stepCount), String(b.stepCount)],
    ["loop-guard triggers", String(a.loopGuardTriggers), String(b.loopGuardTriggers)],
    ["overlay resolutions", String(a.overlayBlocks), String(b.overlayBlocks)],
    ["dropdown/virtual scans", String(a.virtualListScans), String(b.virtualListScans)],
    ["email verification", a.emailVerificationUsed ? "yes" : "no", b.emailVerificationUsed ? "yes" : "no"],
    ["blocker", a.blockerCode ?? "-", b.blockerCode ?? "-"],
  ];
  const pad = (s: string, n: number) => s.padEnd(n);
  const lines = [
    `${pad("metric", 24)} ${pad("cdp", 16)} ${pad("playwright", 16)}`,
    `${"-".repeat(24)} ${"-".repeat(16)} ${"-".repeat(16)}`,
    ...rows.map(([m, x, y]) => `${pad(m, 24)} ${pad(x, 16)} ${pad(y, 16)}`),
  ];
  return lines.join("\n");
}
