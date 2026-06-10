/**
 * agent/loop.ts — the ONE agentic loop.
 *
 * Snapshot → LLM decides (one tool call per step) → dispatch → verify → loop.
 * The LLM never touches a CSS selector; it addresses elements by the numeric
 * backendNodeId the snapshot emits. Domain tools (resolve_profile_value, etc.)
 * are deterministic — no LLM call inside them.
 *
 * Safety gates run BEFORE dispatch:
 *   - checkSensitiveField on fill targets
 *   - classifyPrimaryAction on click targets (blocks final-submit unless permitted)
 * Loop-guard runs AFTER dispatch on failures.
 * Cache: per-page-fingerprint replay that skips LLM on known pages.
 *
 * Derived from browser-use's single-LLM-call step loop pattern and
 * crawl4ai's explicit `done` signal. No code copied.
 */

import { callLLM as defaultCallLLM, getActiveCapabilities } from "../llm/client.js";
import { getModelConfig } from "../llm/config.js";
import { captureSnapshot } from "../perception/snapshot.js";
import { withMarks } from "../perception/set-of-marks.js";
import {
  fillField,
  clickElement,
  selectOption,
  scrollElement,
  pressKey,
  uploadFile,
} from "../action/act.js";
import { LoopGuard } from "./loop-guard.js";
import { verifyFill, verifyNavigation } from "./verify.js";
import { ActCache, makeCacheKey } from "./cache.js";
import { resolveValue } from "../domain/value-resolver.js";
import {
  classifyPrimaryAction,
  checkSensitiveField,
  finalSubmitBlocker,
} from "../domain/safety-policy.js";
import {
  buildSystemPrompt,
  formatSnapshot,
  buildPrevState,
  buildInitialMessages,
  appendAssistantTurn,
  appendToolResult,
  requiredFieldSummary,
  visionEnabled,
  buildPerceptionContent,
  compactImages,
  compactHistory,
  type PrevState,
} from "./prompts.js";
import { AGENT_TOOLS } from "./tools.js";
import type { EmailVerifier } from "../domain/gmail/types.js";
import type {
  AgentOptions,
  AgentResult,
  BlockerInfo,
  LoopAction,
  LLMCallFn,
  StepEvent,
} from "./types.js";
import { waitForReadyState, waitForDomSettle, type CdpLike } from "../browser/cdp.js";

const DEFAULT_MAX_STEPS = 60;

// ---------------------------------------------------------------------------
// Public entry-point
// ---------------------------------------------------------------------------

export async function runAgentLoop(
  cdp: CdpLike,
  opts: AgentOptions,
): Promise<AgentResult> {
  const {
    task,
    url,
    profile = {},
    maxSteps = DEFAULT_MAX_STEPS,
    allowFinalSubmit = false,
    noCacheRead = false,
    noCacheWrite = false,
    signal,
    onStep,
    cacheDir,
    emailVerifier,
  } = opts;
  const sessionStart = new Date();

  const callLLM: LLMCallFn = opts.callLLM ?? defaultCallLLM;
  // Model resolution: explicit opts.model wins, else the active provider's
  // configured model from models.properties.
  const cfg = getModelConfig();
  const defaultModel =
    cfg.provider === "ollama" ? cfg.ollama.model
    : cfg.provider === "nvidia" ? cfg.nvidia.model
    : cfg.bedrock.model;
  // Vision: attach a set-of-marks screenshot each step when enabled and supported.
  const visionActive = visionEnabled(opts.useVision, getActiveCapabilities().vision);
  const cache = opts.cache ?? (cacheDir ? new ActCache(cacheDir) : ActCache.inMemory());
  const guard = new LoopGuard();
  let step = 0;
  let llmCalls = 0;
  let cacheHits = 0;

  // Navigate to starting URL
  if (url) {
    try {
      await cdp.send("Page.navigate", { url });
      await waitForReadyState(cdp);
      // Extra settle for SPAs (Workday React hydrates after readyState=complete)
      await waitForSpaSettle(cdp);
      // Many careers SPAs render the chrome/nav first, then async-load the job
      // content + Apply button. waitForSpaSettle's "any interactive node" bar is
      // met by nav links alone, so also wait for DOM mutations to go quiet before
      // the first snapshot — otherwise step 1 sees only the header/footer.
      await waitForDomSettle(cdp, 4000, 600);
    } catch (e: any) {
      return blocked({ errorCode: "AUTH_REQUIRED", message: `Navigate failed: ${e?.message}` }, 0, llmCalls, cacheHits);
    }
  }

  // Message history — grows across steps (the LLM sees the conversation)
  let messages = buildInitialMessages(task, "");
  let successfulActions: LoopAction[] = [];
  // Previous-step element state, for change markers in the snapshot text.
  let prevState: PrevState | undefined;
  // The model sometimes returns an assistant turn with NO tool call (often empty)
  // when the page is mid-load or it is "thinking". That is NOT completion — re-prompt
  // it to act via a tool. Bounded so a model with nothing to say can't spin forever.
  let noToolStreak = 0;
  let pendingNudge = "";
  const MAX_NO_TOOL_RETRIES = 3;
  // Replay each cache key at most ONCE per run. If replaying a cached action set
  // lands back on the same page fingerprint (e.g. a click that doesn't navigate),
  // the same key would hit forever — replaying once then falling to the LLM breaks
  // that loop while still skipping the LLM on genuinely-known pages.
  const replayedKeys = new Set<string>();

  while (step < maxSteps) {
    if (signal?.aborted) {
      return { status: "cancelled", answer: "Task cancelled.", steps: step, llmCalls, cacheHits };
    }
    step++;

    // ── Perception ──────────────────────────────────────────────────────────
    const snap = await captureSnapshot(cdp).catch(() => null);
    if (!snap) {
      return blocked(
        { errorCode: "USER_INPUT_REQUIRED", message: "Failed to take a snapshot — page may be loading." },
        step, llmCalls, cacheHits,
      );
    }

    const snapshotText = formatSnapshot(snap, prevState);
    prevState = buildPrevState(snap);
    emit(onStep, { step, type: "perception", detail: `${snap.elements.length} elements, url=${snap.url}` });

    // ── Cache check ─────────────────────────────────────────────────────────
    const cacheKey = makeCacheKey(snap.url, fingerprint(snap.elements.map((e) => `${e.label}:${e.role}`).join("|")));
    if (!noCacheRead && !replayedKeys.has(cacheKey)) {
      const cached = cache.get(cacheKey);
      if (cached && cached.actions.length > 0) {
        replayedKeys.add(cacheKey);
        cacheHits++;
        emit(onStep, { step, type: "cache_hit", detail: `${cached.actions.length} actions` });
        const replayOk = await replayCache(cdp, cached.actions, snap.elements);
        if (replayOk) {
          successfulActions.push(...cached.actions);
          step += cached.actions.length;
          // After replay: re-snapshot and check if all required filled — if so,
          // let the loop continue naturally to the advance / done decision.
          continue;
        }
        // Replay failed — fall through to LLM for fresh decisions
      }
    }

    // ── LLM decision ────────────────────────────────────────────────────────
    // Set-of-marks screenshot (best-effort; null when disabled or capture fails).
    const screenshot = visionActive ? await withMarks(cdp, snap.elements) : null;
    const isFirstTurn = messages.length <= 1;
    const baseText = isFirstTurn ? `Task: ${task}\n\n${snapshotText}` : snapshotText;
    // A pending nudge (set when the previous turn produced no tool call) rides in
    // front of the fresh snapshot so the re-prompt keeps the user/assistant turns valid.
    const turnText = pendingNudge ? `${pendingNudge}\n\n${baseText}` : baseText;
    pendingNudge = "";
    const perceptionContent = buildPerceptionContent(turnText, screenshot);

    // Rebuild messages with the fresh snapshot as the last user turn.
    //
    // Bedrock Converse has two strict rules:
    //   1. Messages must strictly alternate user / assistant.
    //   2. A user message that contains a tool_result block MUST contain ONLY
    //      tool_result blocks (no mixing with text/image).
    //
    // After appendToolResult, the last message is always user([tool_result]).
    // Adding a fresh snapshot as a new user turn violates rule 1.
    // Adding it as a sibling text block in the same message violates rule 2.
    //
    // Solution: embed the snapshot TEXT inside the tool_result's content string
    // so the user message stays pure tool_result-only.  Semantically this means
    // "here is the result of your action, and here is the current page state."
    if (isFirstTurn) {
      messages = [{ role: "user", content: perceptionContent }];
    } else {
      const last = messages[messages.length - 1];
      const pcBlocks = Array.isArray(perceptionContent) ? (perceptionContent as any[]) : [];
      const snapText =
        pcBlocks.find((b: any) => b.type === "text")?.text ??
        (typeof perceptionContent === "string" ? perceptionContent : "");
      // The live set-of-marks screenshot for THIS step (null when vision is off).
      const snapImage = pcBlocks.find((b: any) => b.type === "image") ?? null;
      if (
        last?.role === "user" &&
        Array.isArray(last.content) &&
        (last.content as any[]).length >= 1 &&
        (last.content as any[]).every((b: any) => b.type === "tool_result")
      ) {
        // Fold the fresh snapshot INTO the last tool_result. Bedrock rule 2 says a
        // user message containing a tool_result must contain ONLY tool_result
        // blocks — but a tool_result's OWN content may be an array of text+image
        // blocks. So the live screenshot rides inside the tool_result: the model
        // gets fresh vision every step without breaking the user/assistant
        // alternation (rule 1) or the pure-tool_result rule (rule 2). Multiple
        // tool_results (deferred extras) are preserved.
        const blocks = last.content as any[];
        const lastTr = blocks[blocks.length - 1];
        const existing =
          typeof lastTr.content === "string"
            ? lastTr.content
            : Array.isArray(lastTr.content)
              ? lastTr.content.filter((c: any) => c.type === "text").map((c: any) => c.text).join("\n")
              : "";
        const combinedText = existing + (snapText ? `\n\n${snapText}` : "");
        const newContent = snapImage
          ? [{ type: "text", text: combinedText || "(empty)" }, snapImage]
          : combinedText;
        messages = [
          ...messages.slice(0, -1),
          {
            role: "user" as const,
            content: [
              ...blocks.slice(0, -1),
              { ...lastTr, content: newContent },
            ],
          },
        ];
      } else {
        // Not a tool_result turn (e.g. first step after a plain text assistant reply).
        messages = [...messages, { role: "user", content: perceptionContent }];
      }
    }
    // Bound image-token growth: keep only the 2 most recent screenshots.
    if (visionActive) messages = compactImages(messages, 2);
    // Bound text growth: strip stale page snapshots from old tool_result turns
    // (only the current page matters). Keeps token use roughly flat across a long
    // run instead of climbing to ~90k+ by step 80.
    messages = compactHistory(messages, 8);

    // Single generic tool set everywhere — no domain-specific branching.
    const activeTools = AGENT_TOOLS;

    let llmResponse: Awaited<ReturnType<LLMCallFn>>;
    try {
      llmCalls++;
      llmResponse = await callLLMWithRetry(callLLM, {
        messages,
        system: buildSystemPrompt(),
        tools: activeTools,
        model: opts.model ?? defaultModel,
        signal,
      });
    } catch (e: any) {
      return blocked(
        { errorCode: "USER_INPUT_REQUIRED", message: `LLM call failed: ${e?.message}` },
        step, llmCalls, cacheHits,
      );
    }

    // Append assistant turn to history
    messages = appendAssistantTurn(messages, llmResponse.content);

    // ── Extract tool call(s) ────────────────────────────────────────────────
    // Bedrock may return multiple tool_use blocks in one assistant turn.
    // We dispatch the FIRST only; extras get deferred tool_results so the
    // conversation structure stays valid (each tool_use must have a tool_result).
    const allToolUses = llmResponse.content.filter(
      (b: any) => b.type === "tool_use",
    ) as Array<{ type: "tool_use"; id: string; name: string; input: Record<string, any> }>;
    const toolCall = allToolUses[0];
    const extraToolUseIds = allToolUses.slice(1).map((t) => t.id);

    if (!toolCall) {
      // A no-tool turn is NOT completion — this model emits empty/text turns when
      // the page is mid-load or it is reasoning. Re-prompt it to act via a tool
      // (done()/stop() are the only legitimate ways to finish). Bounded retries so
      // a genuinely stuck model can't loop forever.
      noToolStreak++;
      if (noToolStreak <= MAX_NO_TOOL_RETRIES) {
        emit(onStep, { step, type: "action", tool: `no-tool — re-prompting (${noToolStreak}/${MAX_NO_TOOL_RETRIES})` });
        pendingNudge =
          "You did not call a tool. Respond with EXACTLY ONE tool call. " +
          "If the page is still loading or shows no actionable fields yet, call read_state " +
          "(optionally with wait_ms ~2000). Use done() only when the entire application is " +
          "finished, or stop() if you are blocked.";
        continue;
      }
      // No tool call after repeated nudges — give up gracefully.
      if (!noCacheWrite && successfulActions.length > 0) {
        saveCache(cache, cacheKey, snap.url, successfulActions);
      }
      return { status: "complete", answer: textOf(llmResponse.content) || "No further action.", steps: step, llmCalls, cacheHits };
    }

    noToolStreak = 0; // a real tool call clears the empty-turn counter
    emit(onStep, { step, type: "action", tool: toolCall.name });

    // ── Safety pre-check ────────────────────────────────────────────────────
    // NOTE: all early returns here MUST append a tool_result first so the
    // message history never has a dangling tool_use with no tool_result
    // (Bedrock's Converse API rejects such conversations).
    if (toolCall.name === "fill") {
      const id = Number(toolCall.input.id);
      const el = snap.elements.find((e) => e.id === id);
      if (el) {
        const sensitive = checkSensitiveField(el.label);
        if (sensitive) {
          messages = appendToolResult(messages, toolCall.id, `Blocked: ${sensitive.message}`, extraToolUseIds);
          if (!noCacheWrite && successfulActions.length > 0) saveCache(cache, cacheKey, snap.url, successfulActions);
          emit(onStep, { step, type: "blocker", detail: sensitive.errorCode });
          return blocked(sensitive, step, llmCalls, cacheHits);
        }
      }
    }

    if (toolCall.name === "click") {
      const id = Number(toolCall.input.id);
      const el = snap.elements.find((e) => e.id === id);
      if (el) {
        const kind = classifyPrimaryAction(el.label);
        if (kind === "final_submit" && !allowFinalSubmit) {
          if (!noCacheWrite && successfulActions.length > 0) saveCache(cache, cacheKey, snap.url, successfulActions);
          const b = finalSubmitBlocker(requiredFieldSummary(snap));
          messages = appendToolResult(messages, toolCall.id, `Blocked: ${b.message}`, extraToolUseIds);
          emit(onStep, { step, type: "blocker", detail: b.errorCode });
          return blocked(b, step, llmCalls, cacheHits);
        }
      }
    }

    // ── Dispatch ────────────────────────────────────────────────────────────
    const { toolResultText, ok, blocker } = await dispatch(cdp, toolCall, snap, profile, allowFinalSubmit, emailVerifier, sessionStart);

    // Append tool result(s) — one for the dispatched call, deferred entries for
    // any extra tool_use blocks the LLM returned (Bedrock needs all accounted for).
    // On a (non-blocking) failure, attach a recovery hint so the model self-corrects
    // instead of repeating the same failing call and tripping the loop guard.
    const resultText = ok || blocker ? toolResultText : appendActionHint(toolResultText);
    // Log exactly what this tool did and what the LLM will see next — one record
    // per tool call, persisted by the CLI's onStep handler for offline debugging.
    emit(onStep, { step, type: "tool_result", tool: toolCall.name, input: toolCall.input, output: resultText, ok });
    messages = appendToolResult(messages, toolCall.id, resultText, extraToolUseIds);

    if (blocker) {
      if (!noCacheWrite && successfulActions.length > 0) saveCache(cache, cacheKey, snap.url, successfulActions);
      emit(onStep, { step, type: "blocker", detail: blocker.errorCode });
      return blocked(blocker, step, llmCalls, cacheHits);
    }

    if (toolCall.name === "stop") {
      if (!noCacheWrite && successfulActions.length > 0) saveCache(cache, cacheKey, snap.url, successfulActions);
      const b: BlockerInfo = {
        errorCode: toolCall.input.error_code ?? "USER_INPUT_REQUIRED",
        message: toolCall.input.reason ?? "Agent stopped.",
        field: toolCall.input.field,
      };
      emit(onStep, { step, type: "blocker", detail: b.errorCode });
      return blocked(b, step, llmCalls, cacheHits);
    }

    if (toolCall.name === "done") {
      if (!noCacheWrite && successfulActions.length > 0) saveCache(cache, cacheKey, snap.url, successfulActions);
      emit(onStep, { step, type: "complete" });
      return { status: "complete", answer: toolCall.input.reason ?? "Page complete.", steps: step, llmCalls, cacheHits };
    }

    // Record to loop-guard and cache
    const guardKey = `${toolCall.name}:${toolCall.input.id ?? ""}:${(toolCall.input.value ?? "").slice(0, 60)}`;
    if (ok) {
      guard.record(cacheKey, { tool: toolCall.name, label: guardKey }, true);
      successfulActions.push({ tool: toolCall.name, params: toolCall.input });
    } else {
      guard.record(cacheKey, { tool: toolCall.name, label: guardKey }, false);
      const guardBlock = guard.check(cacheKey, { tool: toolCall.name, label: guardKey });
      if (guardBlock) {
        if (!noCacheWrite && successfulActions.length > 0) saveCache(cache, cacheKey, snap.url, successfulActions);
        emit(onStep, { step, type: "blocker", detail: guardBlock.errorCode });
        return blocked(guardBlock, step, llmCalls, cacheHits);
      }
    }
  }

  if (!noCacheWrite && successfulActions.length > 0) {
    const snap2 = await captureSnapshot(cdp).catch(() => null);
    if (snap2) {
      const key2 = makeCacheKey(snap2.url, fingerprint(snap2.elements.map((e) => `${e.label}:${e.role}`).join("|")));
      saveCache(cache, key2, snap2.url, successfulActions);
    }
  }

  return { status: "max_steps", answer: `Reached step limit (${maxSteps}).`, steps: maxSteps, llmCalls, cacheHits };
}

// ---------------------------------------------------------------------------
// Tool dispatch
// ---------------------------------------------------------------------------

interface DispatchResult {
  toolResultText: string;
  ok: boolean;
  blocker?: BlockerInfo;
}

async function dispatch(
  cdp: CdpLike,
  toolCall: { name: string; input: Record<string, any> },
  snap: Awaited<ReturnType<typeof captureSnapshot>>,
  profile: Record<string, unknown>,
  allowFinalSubmit: boolean,
  emailVerifier?: EmailVerifier,
  sessionStart?: Date,
): Promise<DispatchResult> {
  const { name, input } = toolCall;
  const id = typeof input.id === "number" ? input.id : undefined;
  const el = id !== undefined ? snap.elements.find((e) => e.id === id) : undefined;
  const hints = el ? { role: el.role, label: el.label, tag: el.tag } : undefined;

  switch (name) {
    case "read_state": {
      // Optionally wait for the DOM to settle first (async typeahead results).
      const waitMs = typeof input.wait_ms === "number" ? input.wait_ms : 0;
      if (waitMs > 0) await waitForDomSettle(cdp, waitMs);
      const fresh = await captureSnapshot(cdp).catch(() => null);
      return {
        toolResultText: fresh ? formatSnapshot(fresh) : "Snapshot failed.",
        ok: !!fresh,
      };
    }

    case "fill": {
      if (id === undefined) return { toolResultText: "fill: missing id", ok: false };
      const value = String(input.value ?? "");
      const result = await fillField(cdp, id, value, hints);
      if (result.ok) {
        // Quick verify
        const vr = await verifyFill(cdp, id, value);
        return { toolResultText: vr.evidence, ok: vr.ok };
      }
      return { toolResultText: result.output, ok: false };
    }

    case "click": {
      if (id === undefined) return { toolResultText: "click: missing id", ok: false };
      const beforeUrl = snap.url;
      const result = await clickElement(cdp, id, hints);
      if (result.ok) {
        // Check if URL changed (navigation). Most clicks open modals / expand
        // sections / toggle controls and never navigate, so cap the wait low:
        // verifyNavigation returns the instant the URL changes, and only burns
        // the full timeout on the (common) non-navigating case.
        await sleep(250);
        const navResult = await verifyNavigation(cdp, beforeUrl, 800);
        return { toolResultText: navResult.evidence, ok: true };
      }
      return { toolResultText: result.output, ok: false };
    }

    case "select_option": {
      if (id === undefined) return { toolResultText: "select_option: missing id", ok: false };
      const value = String(input.value ?? "");
      const result = await selectOption(cdp, id, value, hints);
      return { toolResultText: result.output, ok: result.ok };
    }

    case "navigate": {
      const navUrl = String(input.url ?? "");
      try {
        await cdp.send("Page.navigate", { url: navUrl });
        await waitForReadyState(cdp);
        await waitForDomSettle(cdp, 4000, 600);
        return { toolResultText: `Navigated to ${navUrl}`, ok: true };
      } catch (e: any) {
        return { toolResultText: `Navigate failed: ${e?.message}`, ok: false };
      }
    }

    case "scroll": {
      const scrollId = typeof input.id === "number" ? input.id : undefined;
      const dir = (input.direction ?? "down") as "down" | "up";
      const result = await scrollElement(cdp, scrollId, dir);
      return { toolResultText: result.output, ok: result.ok };
    }

    case "press_key": {
      if (id === undefined) return { toolResultText: "press_key: missing id", ok: false };
      const key = String(input.key ?? "");
      const result = await pressKey(cdp, id, key, hints);
      return { toolResultText: result.output, ok: result.ok };
    }

    case "upload_file": {
      if (id === undefined) return { toolResultText: "upload_file: missing id", ok: false };
      const docIntent = String(input.document ?? "resume");
      const filePath = resolveValue(docIntent, profile);
      if (!filePath) {
        return {
          toolResultText: `No ${docIntent} path configured in profile`,
          ok: false,
          blocker: { errorCode: "USER_INPUT_REQUIRED", message: `No ${docIntent} file configured in the profile.` },
        };
      }
      const result = await uploadFile(cdp, id, String(filePath));
      return { toolResultText: result.output, ok: result.ok };
    }

    case "resolve_profile_value": {
      const intent = String(input.intent ?? "");
      const index = Number.isInteger(input.index) && Number(input.index) > 0 ? Number(input.index) : 0;
      const value = resolveValue(intent, profile, index);
      const label = index > 0 ? `${intent}[${index}]` : intent;
      return {
        toolResultText: value ? `Value for ${label}: "${value}"` : `No profile value for intent "${label}"`,
        ok: true,
      };
    }

    case "verify_email": {
      if (!emailVerifier) {
        return {
          toolResultText: "No email verifier configured. Set GMAIL_IMAP_USER and GMAIL_IMAP_APP_PASSWORD.",
          ok: false,
          blocker: { errorCode: "EMAIL_CREDENTIALS_REQUIRED", message: "Gmail IMAP credentials required." },
        };
      }
      const start = sessionStart ?? new Date(Date.now() - 10 * 60 * 1000);
      const result = await emailVerifier({
        sessionStart: start,
        company: input.company ? String(input.company) : undefined,
        jobTitle: input.job_title ? String(input.job_title) : undefined,
        platform: undefined,
        applicationUrl: snap.url,
      });
      if (result.status === "blocked") {
        return {
          toolResultText: result.blocker?.message ?? "Email verification failed",
          ok: false,
          blocker: { errorCode: result.blocker?.errorCode ?? "EMAIL_NOT_FOUND", message: result.blocker?.message ?? "" },
        };
      }
      if (result.kind === "link" && result.link) {
        return { toolResultText: `Magic link: ${result.link}`, ok: true };
      }
      if (result.code) {
        return { toolResultText: `OTP code: ${result.code}`, ok: true };
      }
      return { toolResultText: "Verification email found but no code or link extracted", ok: false };
    }

    case "done":
    case "stop":
      // handled in the main loop before dispatch; if we get here something is off
      return { toolResultText: `${name} acknowledged`, ok: true };

    default:
      return { toolResultText: `Unknown tool: ${name}`, ok: false };
  }
}

// ---------------------------------------------------------------------------
// Cache replay
// ---------------------------------------------------------------------------

async function replayCache(
  cdp: CdpLike,
  actions: LoopAction[],
  elements: Array<{ id: number; role: string; label: string; tag: string }>,
): Promise<boolean> {
  for (const action of actions) {
    const id = typeof action.params.id === "number" ? action.params.id : undefined;
    const el = id !== undefined ? elements.find((e) => e.id === id) : undefined;
    const hints = el ? { role: el.role, label: el.label, tag: el.tag } : undefined;

    switch (action.tool) {
      case "fill": {
        if (id === undefined) return false;
        const r = await fillField(cdp, id, String(action.params.value ?? ""), hints);
        if (!r.ok) return false;
        break;
      }
      case "click": {
        if (id === undefined) return false;
        const r = await clickElement(cdp, id, hints);
        if (!r.ok) return false;
        break;
      }
      case "select_option": {
        if (id === undefined) return false;
        const r = await selectOption(cdp, id, String(action.params.value ?? ""), hints);
        if (!r.ok) return false;
        break;
      }
      default:
        // Non-element actions (navigate, scroll) — skip
    }
    await sleep(150);
  }
  return true;
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function blocked(b: BlockerInfo, steps: number, llmCalls: number, cacheHits: number): AgentResult {
  return { status: "blocked", answer: `[${b.errorCode}] ${b.message}`, steps, blocker: b, llmCalls, cacheHits };
}

/**
 * Append a short, actionable recovery hint to a FAILED tool result (chrome-agent's
 * hint convention: every error tells the agent what to do next). The result text is
 * folded into the next perception turn, so a one-liner lets the model self-correct
 * rather than repeat the same failing call until the loop guard trips.
 */
export function appendActionHint(text: string): string {
  if (/\bHint:/.test(text)) return text; // don't double-up
  const t = text.toLowerCase();
  let hint: string;
  if (/cannot resolve|stale|missing id|\bnot in\b/.test(t)) {
    hint = "Hint: the element id is likely stale after a DOM change — call read_state to get fresh ids, then retry.";
  } else if (/not found/.test(t)) {
    hint = "Hint: open the control, then read_state to see the actual options before select_option (use an exact visible label).";
  } else {
    hint = "Hint: call read_state to refresh the page state, then retry.";
  }
  return `${text}\n${hint}`;
}

function textOf(content: any[]): string {
  return content.filter((b: any) => b.type === "text").map((b: any) => b.text).join(" ").trim();
}

function fingerprint(s: string): string {
  let h = 5381;
  for (let i = 0; i < s.length; i++) h = ((h << 5) + h) ^ s.charCodeAt(i);
  return `${s.length}:${(h >>> 0).toString(16)}`;
}

function saveCache(cache: ActCache, key: string, url: string, actions: LoopAction[]): void {
  if (actions.length === 0) return;
  cache.set(key, { key, actions: [...actions], url, updatedAt: new Date().toISOString() });
}

function emit(onStep: StepEvent["type"] extends string ? ((e: StepEvent) => void) | undefined : never, evt: StepEvent): void {
  try { (onStep as any)?.(evt); } catch { /* non-fatal */ }
}

/**
 * For SPAs (Workday React), readyState fires before the React tree renders.
 * Poll for at least 1 accessible node or 5 DOM elements before proceeding.
 * Gives up after 8s and proceeds anyway.
 */
async function waitForSpaSettle(cdp: CdpLike, timeoutMs = 8000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const ax = await cdp.send<any>("Accessibility.getFullAXTree", {});
      const nodes = ax?.nodes ?? [];
      const interactive = nodes.filter((n: any) => !n.ignored && n.role?.value);
      if (interactive.length > 2) return;
    } catch { /* ignore */ }
    await sleep(300);
  }
}

function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}

/** Retry LLM calls on 429 rate-limit with exponential back-off (max 3 retries). */
async function callLLMWithRetry(
  fn: LLMCallFn,
  params: Parameters<LLMCallFn>[0],
): Promise<Awaited<ReturnType<LLMCallFn>>> {
  const DELAYS = [15000, 30000, 60000]; // 15s, 30s, 60s
  let lastErr: unknown;
  for (let attempt = 0; attempt <= DELAYS.length; attempt++) {
    try {
      return await fn(params);
    } catch (e: any) {
      const msg = String(e?.message ?? e ?? "");
      const is429 = e?.status === 429 || msg.includes("429") || msg.includes("rate_limit") || msg.includes("rate limit");
      if (is429 && attempt < DELAYS.length) {
        const wait = DELAYS[attempt]!;
        console.error(`[loop] rate-limited — waiting ${wait / 1000}s before retry ${attempt + 1}/${DELAYS.length}…`);
        await sleep(wait);
        lastErr = e;
        continue;
      }
      throw e;
    }
  }
  throw lastErr;
}
