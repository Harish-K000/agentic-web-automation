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
import { fillField, clickElement, selectOption, scrollElement, } from "../action/act.js";
import { LoopGuard } from "./loop-guard.js";
import { verifyFill, verifyNavigation } from "./verify.js";
import { ActCache, makeCacheKey } from "./cache.js";
import { resolveValue } from "../domain/value-resolver.js";
import { classifyPrimaryAction, checkSensitiveField, finalSubmitBlocker, } from "../domain/safety-policy.js";
import { buildSystemPrompt, formatSnapshot, buildPrevState, buildInitialMessages, appendAssistantTurn, appendToolResult, requiredFieldSummary, visionEnabled, buildPerceptionContent, compactImages, } from "./prompts.js";
import { AGENT_TOOLS, WORKDAY_TOOLS } from "./tools.js";
import { workdayStartApplication, workdayFillText, workdaySearchPrompt, workdaySelectPhoneCode, workdaySaveAndContinue, workdaySelectRadio, } from "../domain/workday.js";
const DEFAULT_MAX_STEPS = 60;
// ---------------------------------------------------------------------------
// Public entry-point
// ---------------------------------------------------------------------------
export async function runAgentLoop(cdp, opts) {
    const { task, url, profile = {}, maxSteps = DEFAULT_MAX_STEPS, allowFinalSubmit = false, noCacheRead = false, noCacheWrite = false, signal, onStep, cacheDir, emailVerifier, } = opts;
    const sessionStart = new Date();
    const callLLM = opts.callLLM ?? defaultCallLLM;
    // Model resolution: explicit opts.model wins, else the active provider's
    // configured model from models.properties.
    const cfg = getModelConfig();
    const defaultModel = cfg.provider === "ollama" ? cfg.ollama.model : cfg.bedrock.model;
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
            await waitForLoad(cdp);
            // Extra settle for SPAs (Workday React hydrates after readyState=complete)
            await waitForSpaSettle(cdp);
        }
        catch (e) {
            return blocked({ errorCode: "AUTH_REQUIRED", message: `Navigate failed: ${e?.message}` }, 0, llmCalls, cacheHits);
        }
    }
    // Message history — grows across steps (the LLM sees the conversation)
    let messages = buildInitialMessages(task, "");
    let successfulActions = [];
    // Previous-step element state, for change markers in the snapshot text.
    let prevState;
    while (step < maxSteps) {
        if (signal?.aborted) {
            return { status: "cancelled", answer: "Task cancelled.", steps: step, llmCalls, cacheHits };
        }
        step++;
        // ── Perception ──────────────────────────────────────────────────────────
        const snap = await captureSnapshot(cdp).catch(() => null);
        if (!snap) {
            return blocked({ errorCode: "USER_INPUT_REQUIRED", message: "Failed to take a snapshot — page may be loading." }, step, llmCalls, cacheHits);
        }
        const snapshotText = formatSnapshot(snap, prevState);
        prevState = buildPrevState(snap);
        emit(onStep, { step, type: "perception", detail: `${snap.elements.length} elements, url=${snap.url}` });
        // ── Cache check ─────────────────────────────────────────────────────────
        const cacheKey = makeCacheKey(snap.url, fingerprint(snap.elements.map((e) => `${e.label}:${e.role}`).join("|")));
        if (!noCacheRead) {
            const cached = cache.get(cacheKey);
            if (cached && cached.actions.length > 0) {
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
        const turnText = isFirstTurn ? `Task: ${task}\n\n${snapshotText}` : snapshotText;
        const perceptionContent = buildPerceptionContent(turnText, screenshot);
        // Rebuild messages with the fresh snapshot (+ optional image) as the last user turn
        if (isFirstTurn) {
            messages = [{ role: "user", content: perceptionContent }];
        }
        else {
            messages = [...messages, { role: "user", content: perceptionContent }];
        }
        // Bound image-token growth: keep only the 2 most recent screenshots.
        if (visionActive)
            messages = compactImages(messages, 2);
        // Use Workday-specific tools when on a Workday page
        const isWorkday = snap.url.includes("myworkday") || snap.url.includes("myworkdayjobs");
        const activeTools = isWorkday ? [...AGENT_TOOLS, ...WORKDAY_TOOLS] : AGENT_TOOLS;
        let llmResponse;
        try {
            llmCalls++;
            llmResponse = await callLLMWithRetry(callLLM, {
                messages,
                system: buildSystemPrompt(),
                tools: activeTools,
                model: opts.model ?? defaultModel,
                signal,
            });
        }
        catch (e) {
            return blocked({ errorCode: "USER_INPUT_REQUIRED", message: `LLM call failed: ${e?.message}` }, step, llmCalls, cacheHits);
        }
        // Append assistant turn to history
        messages = appendAssistantTurn(messages, llmResponse.content);
        // ── Extract tool call ───────────────────────────────────────────────────
        const toolCall = llmResponse.content.find((b) => b.type === "tool_use");
        if (!toolCall) {
            // No tool call — model thinks it's done or gave a text answer
            if (!noCacheWrite && successfulActions.length > 0) {
                saveCache(cache, cacheKey, snap.url, successfulActions);
            }
            return { status: "complete", answer: textOf(llmResponse.content) || "Done.", steps: step, llmCalls, cacheHits };
        }
        emit(onStep, { step, type: "action", tool: toolCall.name });
        // ── Safety pre-check ────────────────────────────────────────────────────
        if (toolCall.name === "fill") {
            const id = Number(toolCall.input.id);
            const el = snap.elements.find((e) => e.id === id);
            if (el) {
                const sensitive = checkSensitiveField(el.label);
                if (sensitive) {
                    if (!noCacheWrite && successfulActions.length > 0)
                        saveCache(cache, cacheKey, snap.url, successfulActions);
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
                    if (!noCacheWrite && successfulActions.length > 0)
                        saveCache(cache, cacheKey, snap.url, successfulActions);
                    const b = finalSubmitBlocker(requiredFieldSummary(snap));
                    emit(onStep, { step, type: "blocker", detail: b.errorCode });
                    return blocked(b, step, llmCalls, cacheHits);
                }
            }
        }
        // ── Dispatch ────────────────────────────────────────────────────────────
        const { toolResultText, ok, blocker } = await dispatch(cdp, toolCall, snap, profile, allowFinalSubmit, emailVerifier, sessionStart);
        // Append tool result to history
        messages = appendToolResult(messages, toolCall.id, toolResultText);
        if (blocker) {
            if (!noCacheWrite && successfulActions.length > 0)
                saveCache(cache, cacheKey, snap.url, successfulActions);
            emit(onStep, { step, type: "blocker", detail: blocker.errorCode });
            return blocked(blocker, step, llmCalls, cacheHits);
        }
        if (toolCall.name === "stop") {
            if (!noCacheWrite && successfulActions.length > 0)
                saveCache(cache, cacheKey, snap.url, successfulActions);
            const b = {
                errorCode: toolCall.input.error_code ?? "USER_INPUT_REQUIRED",
                message: toolCall.input.reason ?? "Agent stopped.",
                field: toolCall.input.field,
            };
            emit(onStep, { step, type: "blocker", detail: b.errorCode });
            return blocked(b, step, llmCalls, cacheHits);
        }
        if (toolCall.name === "done") {
            if (!noCacheWrite && successfulActions.length > 0)
                saveCache(cache, cacheKey, snap.url, successfulActions);
            emit(onStep, { step, type: "complete" });
            return { status: "complete", answer: toolCall.input.reason ?? "Page complete.", steps: step, llmCalls, cacheHits };
        }
        // Record to loop-guard and cache
        const guardKey = `${toolCall.name}:${toolCall.input.id ?? ""}:${(toolCall.input.value ?? "").slice(0, 60)}`;
        if (ok) {
            guard.record(cacheKey, { tool: toolCall.name, label: guardKey }, true);
            successfulActions.push({ tool: toolCall.name, params: toolCall.input });
        }
        else {
            guard.record(cacheKey, { tool: toolCall.name, label: guardKey }, false);
            const guardBlock = guard.check(cacheKey, { tool: toolCall.name, label: guardKey });
            if (guardBlock) {
                if (!noCacheWrite && successfulActions.length > 0)
                    saveCache(cache, cacheKey, snap.url, successfulActions);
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
async function dispatch(cdp, toolCall, snap, profile, allowFinalSubmit, emailVerifier, sessionStart) {
    const { name, input } = toolCall;
    const id = typeof input.id === "number" ? input.id : undefined;
    const el = id !== undefined ? snap.elements.find((e) => e.id === id) : undefined;
    const hints = el ? { role: el.role, label: el.label, tag: el.tag } : undefined;
    switch (name) {
        case "read_state": {
            // Take a fresh snapshot and return as text
            const fresh = await captureSnapshot(cdp).catch(() => null);
            return {
                toolResultText: fresh ? formatSnapshot(fresh) : "Snapshot failed.",
                ok: !!fresh,
            };
        }
        case "fill": {
            if (id === undefined)
                return { toolResultText: "fill: missing id", ok: false };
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
            if (id === undefined)
                return { toolResultText: "click: missing id", ok: false };
            const beforeUrl = snap.url;
            const result = await clickElement(cdp, id, hints);
            if (result.ok) {
                // Check if URL changed (navigation)
                await sleep(400);
                const navResult = await verifyNavigation(cdp, beforeUrl, 1500);
                return { toolResultText: navResult.evidence, ok: true };
            }
            return { toolResultText: result.output, ok: false };
        }
        case "select_option": {
            if (id === undefined)
                return { toolResultText: "select_option: missing id", ok: false };
            const value = String(input.value ?? "");
            const result = await selectOption(cdp, id, value, hints);
            return { toolResultText: result.output, ok: result.ok };
        }
        case "navigate": {
            const navUrl = String(input.url ?? "");
            try {
                await cdp.send("Page.navigate", { url: navUrl });
                await waitForLoad(cdp);
                return { toolResultText: `Navigated to ${navUrl}`, ok: true };
            }
            catch (e) {
                return { toolResultText: `Navigate failed: ${e?.message}`, ok: false };
            }
        }
        case "scroll": {
            const scrollId = typeof input.id === "number" ? input.id : undefined;
            const dir = (input.direction ?? "down");
            const result = await scrollElement(cdp, scrollId, dir);
            return { toolResultText: result.output, ok: result.ok };
        }
        case "resolve_profile_value": {
            const intent = String(input.intent ?? "");
            const value = resolveValue(intent, profile);
            return {
                toolResultText: value ? `Value for ${intent}: "${value}"` : `No profile value for intent "${intent}"`,
                ok: true,
            };
        }
        case "workday_start_application": {
            const wUrl = String(input.url ?? snap.url);
            const r = await workdayStartApplication(cdp, wUrl);
            return { toolResultText: r.ok ? "Started application" : r.message ?? "Start application failed", ok: r.ok };
        }
        case "workday_fill": {
            if (id === undefined)
                return { toolResultText: "workday_fill: missing id", ok: false };
            const value = String(input.value ?? "");
            const r = await workdayFillText(cdp, id, value);
            return { toolResultText: r.ok ? `Filled "${value}"` : r.message ?? "Fill failed", ok: r.ok };
        }
        case "workday_search_prompt": {
            if (id === undefined)
                return { toolResultText: "workday_search_prompt: missing id", ok: false };
            const searchText = String(input.search_text ?? "");
            const targetValue = String(input.target_value ?? "");
            const r = await workdaySearchPrompt(cdp, id, searchText, targetValue);
            if (!r.ok && r.errorCode === "AMBIGUOUS_MATCH") {
                return {
                    toolResultText: r.message ?? "Ambiguous match",
                    ok: false,
                    blocker: { errorCode: "AMBIGUOUS_MATCH", message: r.message ?? "Ambiguous match" },
                };
            }
            return { toolResultText: r.ok ? `Selected "${targetValue}"` : r.message ?? "Search prompt failed", ok: r.ok };
        }
        case "workday_select_phone_code": {
            const value = String(input.value ?? "");
            const r = await workdaySelectPhoneCode(cdp, value);
            return { toolResultText: r.ok ? `Phone code set to "${value}"` : r.message ?? "Phone code failed", ok: r.ok };
        }
        case "workday_save_continue": {
            const saveId = typeof input.id === "number" ? input.id : undefined;
            const beforeUrl = snap.url;
            const r = await workdaySaveAndContinue(cdp, saveId);
            if (r.ok) {
                await sleep(400);
                const navResult = await verifyNavigation(cdp, beforeUrl, 3000);
                return { toolResultText: navResult.evidence, ok: true };
            }
            return { toolResultText: r.message ?? "Save and Continue failed", ok: false };
        }
        case "workday_select_radio": {
            const fieldLabel = String(input.field_label ?? "");
            const answer = String(input.answer ?? "yes");
            const r = await workdaySelectRadio(cdp, fieldLabel, answer);
            return { toolResultText: r.ok ? `Radio "${fieldLabel}" set to ${answer}` : r.message ?? "Radio failed", ok: r.ok };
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
                platform: snap.url.includes("myworkday") ? "workday" : undefined,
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
async function replayCache(cdp, actions, elements) {
    for (const action of actions) {
        const id = typeof action.params.id === "number" ? action.params.id : undefined;
        const el = id !== undefined ? elements.find((e) => e.id === id) : undefined;
        const hints = el ? { role: el.role, label: el.label, tag: el.tag } : undefined;
        switch (action.tool) {
            case "fill": {
                if (id === undefined)
                    return false;
                const r = await fillField(cdp, id, String(action.params.value ?? ""), hints);
                if (!r.ok)
                    return false;
                break;
            }
            case "click": {
                if (id === undefined)
                    return false;
                const r = await clickElement(cdp, id, hints);
                if (!r.ok)
                    return false;
                break;
            }
            case "select_option": {
                if (id === undefined)
                    return false;
                const r = await selectOption(cdp, id, String(action.params.value ?? ""), hints);
                if (!r.ok)
                    return false;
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
function blocked(b, steps, llmCalls, cacheHits) {
    return { status: "blocked", answer: `[${b.errorCode}] ${b.message}`, steps, blocker: b, llmCalls, cacheHits };
}
function textOf(content) {
    return content.filter((b) => b.type === "text").map((b) => b.text).join(" ").trim();
}
function fingerprint(s) {
    let h = 5381;
    for (let i = 0; i < s.length; i++)
        h = ((h << 5) + h) ^ s.charCodeAt(i);
    return `${s.length}:${(h >>> 0).toString(16)}`;
}
function saveCache(cache, key, url, actions) {
    if (actions.length === 0)
        return;
    cache.set(key, { key, actions: [...actions], url, updatedAt: new Date().toISOString() });
}
function emit(onStep, evt) {
    try {
        onStep?.(evt);
    }
    catch { /* non-fatal */ }
}
async function waitForLoad(cdp, timeoutMs = 15000) {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
        try {
            const res = await cdp.send("Runtime.evaluate", {
                expression: "document.readyState",
                returnByValue: true,
            });
            const state = res?.result?.value;
            if (state === "complete" || state === "interactive")
                return;
        }
        catch { /* ignore */ }
        await sleep(150);
    }
}
/**
 * For SPAs (Workday React), readyState fires before the React tree renders.
 * Poll for at least 1 accessible node or 5 DOM elements before proceeding.
 * Gives up after 8s and proceeds anyway.
 */
async function waitForSpaSettle(cdp, timeoutMs = 8000) {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
        try {
            const ax = await cdp.send("Accessibility.getFullAXTree", {});
            const nodes = ax?.nodes ?? [];
            const interactive = nodes.filter((n) => !n.ignored && n.role?.value);
            if (interactive.length > 2)
                return;
        }
        catch { /* ignore */ }
        await sleep(300);
    }
}
function sleep(ms) {
    return new Promise((r) => setTimeout(r, ms));
}
/** Retry LLM calls on 429 rate-limit with exponential back-off (max 3 retries). */
async function callLLMWithRetry(fn, params) {
    const DELAYS = [15000, 30000, 60000]; // 15s, 30s, 60s
    let lastErr;
    for (let attempt = 0; attempt <= DELAYS.length; attempt++) {
        try {
            return await fn(params);
        }
        catch (e) {
            const msg = String(e?.message ?? e ?? "");
            const is429 = e?.status === 429 || msg.includes("429") || msg.includes("rate_limit") || msg.includes("rate limit");
            if (is429 && attempt < DELAYS.length) {
                const wait = DELAYS[attempt];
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
