#!/usr/bin/env node
/**
 * Local runner CLI — runs the agent loop against a Chrome instance with
 * remote debugging enabled.
 *
 * Usage:
 *   node dist/local-runner/cli.js --task "apply to job" --url "https://..."
 *
 * Chrome must be running with:
 *   chrome.exe --remote-debugging-port=9222 --user-data-dir="D:\\Code\\Git\\job_apply\\chrome-local-agent"
 *
 * Profile separation:
 *   --profile <path>   Path to profile.json (default: ./profile/profile.json)
 *                      Different users only change this file; patterns are shared.
 *
 * Pattern store:
 *   --patterns <dir>   Directory for filesystem patterns (default: ./patterns)
 *                      Patterns accumulate across runs; committed alongside code.
 */
import { join, resolve } from "path";
import { readFile, writeFile, mkdir } from "fs/promises";
import { runAgentLoop } from "../agent/loop.js";
import { LOCAL_AGENT_TOOLS } from "../agent/tools.js";
import { LocalBrowser } from "./browser.js";
import { CdpSession, createOrAttachTarget } from "./cdp.js";
import { LearningStore } from "./learning-store.js";
import { PagePatternStore } from "./page-pattern-store.js";
import { analyzeTurns, formatMetricsSummary, RunLogger } from "./run-logger.js";
import { runTaskWithEngine, compareEngines, } from "./engine-runner.js";
import { createGmailVerifier } from "./gmail/email-verifier.js";
import { parseMode } from "./recipe-types.js";
import { runModeRouter } from "./mode-router.js";
import { buildModeDeps } from "./mode-deps.js";
import { Workspace } from "./workspace.js";
import { resolveRouting, formatRouting } from "./model-router.js";
import { RecipeStore } from "../browser-agent/recipes/store.js";
import { isFinalSubmitAllowed } from "./safety-policy.js";
function arg(name, fallback = "") {
    const idx = process.argv.indexOf(name);
    return idx >= 0 ? process.argv[idx + 1] || fallback : fallback;
}
function has(name) {
    return process.argv.includes(name);
}
const pendingLogWrites = new Set();
function backgroundLog(promise) {
    const tracked = promise.catch((err) => {
        console.error(`[local-runner] log write failed: ${err.message}`);
    }).finally(() => {
        pendingLogWrites.delete(tracked);
    });
    pendingLogWrites.add(tracked);
}
async function flushBackgroundLogs() {
    await Promise.allSettled([...pendingLogWrites]);
}
function printLiveUsage(usage) {
    const total = usage.inputTokens + usage.outputTokens;
    const parts = [
        `api=${usage.apiCalls}`,
        `in=${usage.inputTokens.toLocaleString()}`,
        `out=${usage.outputTokens.toLocaleString()}`,
        `total=${total.toLocaleString()}`,
    ];
    if (usage.toolCalls !== undefined)
        parts.push(`tools=${usage.toolCalls}`);
    if (usage.step !== undefined)
        parts.push(`step=${usage.step}`);
    if (usage.model)
        parts.push(`model=${usage.model}`);
    console.error(`[local-runner] usage ${parts.join(" ")}`);
}
/** Load profile.json — returns empty object if not found (graceful degradation). */
async function loadProfile(profilePath) {
    try {
        const raw = await readFile(profilePath, "utf8");
        const profile = JSON.parse(raw);
        console.error(`[local-runner] Profile loaded: ${profilePath} (${Object.keys(profile).length} top-level keys)`);
        return profile;
    }
    catch {
        console.error(`[local-runner] Profile not found at ${profilePath} — running without profile context`);
        return {};
    }
}
/**
 * After a successful task, export patterns from the result's completedPages
 * into the filesystem pattern store.  The server-side loop doesn't have IDB
 * access, so we persist what we know from completedPages + turn analysis.
 */
async function exportPatternsFromResult(result, patternStore, targetUrl) {
    if (!result.completedPages || result.completedPages.length === 0)
        return;
    let domain = "";
    try {
        domain = new URL(targetUrl).hostname.toLowerCase();
    }
    catch {
        return;
    }
    for (const page of result.completedPages) {
        if (!page.fingerprint)
            continue;
        // Build lightweight pattern steps from turn logs
        const steps = [];
        for (const turn of result.turns || []) {
            if (turn.patternReplay)
                continue; // already in store
            for (const tool of turn.tools) {
                if (tool.name === "form_input" && tool.input?.ref != null && tool.input?.value != null) {
                    // Extract label from DOM result context (best-effort)
                    steps.push({ tool: "form_input", value: tool.input.value });
                }
                if (tool.name === "computer" && tool.input?.action === "left_click" && tool.input?.ref != null) {
                    steps.push({ tool: "computer", action: "left_click" });
                }
            }
        }
        if (steps.length >= 2) {
            await patternStore.savePattern(domain, {
                fingerprint: page.fingerprint,
                formLabel: page.pageLabel || page.fingerprint,
                domain,
                pageUrl: page.url,
                steps,
            });
        }
    }
}
/** Save completed-pages state to a checkpoint file for restart recovery. */
async function saveRestartState(checkpointPath, task, url, completedPages) {
    try {
        const dir = join(checkpointPath, "..");
        await mkdir(dir, { recursive: true });
        await writeFile(checkpointPath, JSON.stringify({ task, url, completedPages, savedAt: new Date().toISOString() }, null, 2), "utf8");
    }
    catch {
        // best-effort
    }
}
/** Load previously completed pages for restart recovery. */
async function loadRestartState(checkpointPath, task) {
    try {
        const raw = await readFile(checkpointPath, "utf8");
        const state = JSON.parse(raw);
        // Only use if task matches and saved within 24h
        const age = Date.now() - new Date(state.savedAt || 0).getTime();
        if (state.task === task && age < 24 * 60 * 60 * 1000) {
            return state.completedPages || [];
        }
        return [];
    }
    catch {
        return [];
    }
}
async function main() {
    const task = arg("--task") || process.argv.slice(2).filter((x) => !x.startsWith("--"))[0] || "";
    const wantsHelp = has("--help") || has("-h");
    const url = arg("--url") || undefined;
    const context = arg("--context") || undefined;
    const debugPort = Number(arg("--debug-port", "9222"));
    const maxSteps = Number(arg("--max-steps", "80"));
    const modelOverride = arg("--model") || undefined;
    const engine = arg("--engine", "cdp").toLowerCase();
    const compare = has("--compare");
    const mode = parseMode(arg("--mode"));
    // Stealth defaults ON for autopilot (fully autonomous), OFF otherwise. Override
    // with explicit --stealth / --no-stealth. Only affects the CDP engine.
    const stealth = has("--no-stealth") ? false : has("--stealth") ? true : mode === "autopilot";
    const recipesDir = resolve(arg("--recipes", join(process.cwd(), ".local-agent", "recipes")));
    // --legacy-llm-runner opts back into the old LLM agent-loop path. The
    // deterministic BrowserAgentRuntime orchestrator is the default.
    const legacyLlmRunner = has("--legacy-llm-runner");
    const useOrchestrator = !legacyLlmRunner;
    const runsDir = resolve(arg("--runs-dir", join(process.cwd(), "runs", "local-agent")));
    const learningPath = resolve(arg("--learning", LearningStore.defaultPath(process.cwd())));
    const profilePath = resolve(arg("--profile", join(process.cwd(), "profile", "profile.json")));
    const patternsDir = resolve(arg("--patterns", PagePatternStore.defaultPath(process.cwd())));
    const checkpointPath = resolve(join(process.cwd(), ".local-agent", "restart-state.json"));
    if (wantsHelp || !task.trim()) {
        console.log(`Usage:
  node dist/local-runner/cli.js --task "apply to jobs" --url "https://..."

Chrome setup (run once):
  chrome.exe --remote-debugging-port=9222 --user-data-dir="D:\\Code\\Git\\job_apply\\chrome-local-agent"

Options:
  --debug-port 9222          Chrome remote debugging port
  --max-steps 80             Max agent loop iterations
  --context "..."            Extra form/profile context (appended to task)
  --profile ./profile/profile.json   Path to applicant profile JSON
  --patterns ./patterns      Directory for page pattern files
  --runs-dir ./runs/local-agent
  --learning ./.local-agent/learning.json
  --mode auto|discover|recipe|repair|explore|orchestrator|autopilot
                             Run mode (default: auto). auto = recipe if a trusted
                             recipe exists, else discover; recipe failure → repair;
                             repair/discover failure → structured blocker.
                             explore = Webwright-style sandboxed scratch discovery
                             for unknown sites (synthesize → replay → save if verified).
                             autopilot = fully autonomous navigator: reads ANY page
                             (job listing, aggregator, GitHub repo, ATS form, login/
                             signup), classifies it, and drives the whole journey to a
                             completed application, delegating form pages to the Actor.
  --model <id>               Global model fallback. Role-specific env vars override
                             it: LOCAL_RUNNER_ROUTER_MODEL, LOCAL_RUNNER_DISCOVERY_MODEL,
                             LOCAL_RUNNER_REPAIR_MODEL, LOCAL_RUNNER_SOM_TEXT_MODEL,
                             LOCAL_RUNNER_SOM_VISION_MODEL, LOCAL_RUNNER_FINAL_VISION_MODEL.
  --stealth / --no-stealth   Stealth for the CDP engine: skip the detectable
                             Runtime.enable CDP call + add human-like mouse/timing.
                             Defaults ON for --mode autopilot, OFF otherwise.
  --recipes ./.local-agent/recipes   Directory for the recipe store
  --engine cdp|playwright    Orchestrator engine (default: cdp). The model
                             never sees this choice — it is purely internal.
  --compare                  Run the SAME task with BOTH engines and print a
                             concise side-by-side comparison (no secrets)
  --legacy-llm-runner        Opt back into the old LLM agent-loop path. Not
                             recommended; kept for regression comparison only.

Gmail verification (OTP / magic-link):
  Set GMAIL_IMAP_USER and GMAIL_IMAP_APP_PASSWORD env vars (Gmail App Password).
  Credentials are read only from env, never stored or logged.

Amazon Bedrock (provider) — pick ONE auth mode:
  Bedrock API key (bearer token; region-scoped — region must match the key):
    $env:AWS_BEARER_TOKEN_BEDROCK="..."
    $env:AWS_REGION="us-east-1"
    $env:BEDROCK_MODEL="us.anthropic.claude-sonnet-4-6"
  Temporary IAM credentials (STS):
    $env:AWS_ACCESS_KEY_ID="..."
    $env:AWS_SECRET_ACCESS_KEY="..."
    $env:AWS_SESSION_TOKEN="..."
  Long-term IAM credentials:
    $env:AWS_ACCESS_KEY_ID="..."
    $env:AWS_SECRET_ACCESS_KEY="..."
  Tokens/secrets are read only from env, never stored or logged.`);
        process.exit(wantsHelp ? 0 : 1);
    }
    // ── Orchestrator engine path (default, deterministic BrowserAgentRuntime) ──
    // Active unless --legacy-llm-runner is passed. The engine choice (cdp or
    // playwright) is internal — the LLM never sees it. Gmail verification is
    // enabled only when IMAP env credentials are present.
    if (useOrchestrator) {
        const profile = await loadProfile(profilePath);
        const logger = new RunLogger(runsDir, task, url);
        await logger.init();
        console.error(`[local-runner] Run dir: ${logger.dir}`);
        console.error(`[local-runner] Live status: ${join(logger.dir, "live.json")}`);
        console.error(`[local-runner] Payload log: ${join(logger.dir, "payloads.jsonl")}`);
        const emailVerifier = createGmailVerifier({
            log: (line) => console.error(line), // already redacted by the client
        });
        if (emailVerifier)
            console.error("[local-runner] Gmail IMAP verification enabled (creds from env)");
        let orchestratorToolCalls = 0;
        const zeroUsage = { inputTokens: 0, outputTokens: 0, apiCalls: 0 };
        const liveHooks = {
            onPayload: (event) => {
                if (event.type === "tool_call")
                    orchestratorToolCalls++;
                backgroundLog(logger.recordPayload(event));
            },
            onIssue: (event) => backgroundLog(logger.recordIssue(event)),
            onUsage: (usage) => {
                backgroundLog(logger.updateLive({ usage, toolCalls: usage.toolCalls ?? orchestratorToolCalls }));
                printLiveUsage(usage);
            },
            onStep: (step) => {
                const phase = step.action?.type ? `${step.type}:${step.action.type}` : step.type;
                backgroundLog(logger.updateLive({
                    step: step.step,
                    phase,
                    engine,
                    usage: zeroUsage,
                    toolCalls: orchestratorToolCalls,
                }));
                backgroundLog(logger.recordEvent({ type: "step", engine, ...step }));
                console.error(`[local-runner] step ${step.step}: ${phase}`);
            },
        };
        if (compare) {
            console.error(`[local-runner] Comparison mode: cdp vs playwright on the SAME task`);
            const { table } = await compareEngines({
                task,
                url,
                context,
                profile,
                maxSteps,
                emailVerifier,
                debugPort,
                screenshotSink: (b64) => logger.saveScreenshot(b64),
                ...liveHooks,
            });
            console.error("\n=== ENGINE COMPARISON ===\n" + table + "\n");
            await flushBackgroundLogs();
            await logger.complete({ status: "complete", usage: zeroUsage, turns: [], analysis: { comparison: table, toolCalls: orchestratorToolCalls } });
            console.log(table);
            return;
        }
        // ── Mode router (auto / discover / recipe / repair) ──────────────────────
        // "orchestrator" mode keeps the direct deterministic path below (comparison
        // only). Every other mode runs the Webwright-style state machine with a
        // per-run workspace and the recipe store.
        if (mode !== "orchestrator") {
            const workspace = new Workspace(logger.dir);
            await workspace.init();
            const recipeStore = new RecipeStore(recipesDir);
            const allowFinalSubmit = isFinalSubmitAllowed(profile, context);
            await workspace.updateLive({ mode, phase: "start", status: "running" });
            console.error(`[local-runner] Mode: ${mode} (workspace: ${workspace.dir})`);
            console.error(formatRouting(resolveRouting(modelOverride)));
            if (allowFinalSubmit)
                console.error("[local-runner] Final submit ALLOWED (explicit permission)");
            // Webwright-style final-run artifacts (execution log + critical-point
            // screenshots + final_verification.json). Skipped for orchestrator mode.
            const finalRun = await workspace.startFinalRun();
            console.error(`[local-runner] Final run: ${finalRun.dir}`);
            const { deps, close, finalize } = await buildModeDeps({
                engine, task, url, context, profile, debugPort, maxSteps,
                emailVerifier, allowFinalSubmit, model: modelOverride,
                recipeStore, workspace, finalRun, stealth,
                screenshotSink: (b64) => { void logger.saveScreenshot(b64); void workspace.saveScreenshot(b64); },
            });
            let modeResult;
            try {
                modeResult = await runModeRouter(mode, deps);
                await finalize(); // DOM-first critical-point verification → final_verification.json
            }
            finally {
                await close();
            }
            await workspace.updateLive({ mode, phase: "done", status: modeResult.status, recipeId: modeResult.recipeId });
            await flushBackgroundLogs();
            await logger.complete({
                status: modeResult.status,
                usage: zeroUsage,
                turns: [],
                analysis: { mode, recipeId: modeResult.recipeId, blocker: modeResult.blocker, events: modeResult.events },
            });
            console.error(`[local-runner] mode ${mode} → ${modeResult.status}`);
            console.log(JSON.stringify({ ...modeResult, runDir: logger.dir, workspace: workspace.dir }, null, 2));
            return;
        }
        console.error(`[local-runner] Engine: ${engine} (orchestrator — comparison path)`);
        const { outcome, metrics } = await runTaskWithEngine({
            engine,
            task,
            url,
            context,
            profile,
            maxSteps,
            emailVerifier,
            debugPort,
            screenshotSink: (b64) => logger.saveScreenshot(b64),
            ...liveHooks,
        });
        console.error(`[local-runner] ${engine} → ${outcome.status} in ${outcome.steps} steps`);
        await flushBackgroundLogs();
        await logger.complete({ status: outcome.status, usage: zeroUsage, turns: [], analysis: { metrics, toolCalls: orchestratorToolCalls } });
        console.log(JSON.stringify({ engine, ...outcome, metrics, runDir: logger.dir }, null, 2));
        return;
    }
    // Load profile + learning state + pattern store
    const [profile, learning] = await Promise.all([
        loadProfile(profilePath),
        (async () => {
            const ls = new LearningStore(learningPath);
            await ls.load();
            return ls;
        })(),
    ]);
    const patternStore = new PagePatternStore(patternsDir);
    // Print known patterns for the target domain
    if (url) {
        try {
            const domain = new URL(url).hostname.toLowerCase();
            const patternCount = (await patternStore.listPatterns(domain)).length;
            if (patternCount > 0) {
                console.error(`[local-runner] Patterns for ${domain}: ${patternCount} (${(await patternStore.listPatterns(domain)).filter(p => p.successCount >= 2).length} verified)`);
            }
        }
        catch { /* ignore */ }
    }
    // Load restart state (previously completed pages for this task)
    const previouslyCompleted = await loadRestartState(checkpointPath, task);
    if (previouslyCompleted.length > 0) {
        console.error(`[local-runner] Restart recovery: ${previouslyCompleted.length} page(s) already completed from prior session`);
        for (const p of previouslyCompleted) {
            console.error(`  ✓ ${p.pageLabel || p.fingerprint} (${p.url})`);
        }
    }
    // Inject domain pattern hint into context
    let patternHint = "";
    if (url) {
        try {
            const domain = new URL(url).hostname.toLowerCase();
            patternHint = await patternStore.buildDomainHint(domain);
        }
        catch { /* ignore */ }
    }
    const learningHint = learning.buildPromptHint();
    const fullContext = [patternHint, learningHint, context].filter(Boolean).join("\n\n");
    const logger = new RunLogger(runsDir, task, url);
    await logger.init();
    console.error(`[local-runner] Run dir: ${logger.dir}`);
    console.error(`[local-runner] Live status: ${join(logger.dir, "live.json")}`);
    console.error(`[local-runner] Payload log: ${join(logger.dir, "payloads.jsonl")}`);
    console.error(`[local-runner] Profile: ${profilePath}`);
    console.error(`[local-runner] Patterns: ${patternsDir}`);
    const target = await createOrAttachTarget(debugPort, url);
    if (!target.webSocketDebuggerUrl)
        throw new Error("Selected Chrome target has no debugger URL.");
    const cdp = new CdpSession(target.webSocketDebuggerUrl);
    const browser = new LocalBrowser(cdp, (base64) => logger.saveScreenshot(base64));
    await browser.init();
    // Track completed pages during this run (for restart recovery)
    const completedThisRun = [];
    const result = await runAgentLoop({
        task,
        url,
        context: fullContext || undefined,
        executeTool: (tool, input) => browser.executeTool(tool, input),
        maxSteps,
        patternStore,
        profile,
        previouslyCompleted,
        model: modelOverride,
        tools: LOCAL_AGENT_TOOLS,
        onPayload: (event) => backgroundLog(logger.recordPayload(event)),
        onIssue: (event) => backgroundLog(logger.recordIssue(event)),
        onUsage: (usage) => {
            backgroundLog(logger.updateLive({ step: usage.step, usage, model: usage.model }));
            printLiveUsage(usage);
        },
        onPageComplete: (info) => {
            completedThisRun.push(info);
            console.error(`[local-runner] ✓ Page complete: "${info.pageLabel}" fingerprint=${info.fingerprint}`);
            // Persist immediately so restarts see it
            void saveRestartState(checkpointPath, task, url || "", [...previouslyCompleted, ...completedThisRun]);
        },
        onStep: (step) => {
            if (step.status === "thinking")
                return;
            const extra = step.patternInfo
                ? ` [pattern: ${step.patternInfo.matched}/${step.patternInfo.steps} steps matched]`
                : "";
            backgroundLog(logger.updateLive({ step: step.step, phase: step.status }));
            backgroundLog(logger.recordEvent({ type: "legacy_step", ...step }));
            console.error(`[local-runner] step ${step.step}: ${step.status}${step.toolName ? ` ${step.toolName}` : ""}${extra}`);
        },
    });
    const analysis = analyzeTurns(result.turns || []);
    await flushBackgroundLogs();
    await logger.complete({ status: result.status, model: result.model, usage: result.usage, turns: result.turns || [], analysis });
    await learning.recordRun({ runDir: logger.dir, status: result.status, task, url, turns: result.turns || [], analysis });
    // Export patterns from successful run
    if (result.status === "complete" && url) {
        await exportPatternsFromResult(result, patternStore, url);
        const summary = await patternStore.summary();
        if (summary.trim() !== "(no patterns yet)") {
            console.error(`[local-runner] Saved patterns:\n${summary}`);
        }
    }
    // Update restart state on completion — clear if fully done
    if (result.status === "complete") {
        await saveRestartState(checkpointPath, task, url || "", []);
    }
    else if (result.completedPages && result.completedPages.length > 0) {
        // Persist progress for restart recovery
        await saveRestartState(checkpointPath, task, url || "", result.completedPages);
        console.error(`[local-runner] Progress saved: ${result.completedPages.length} page(s) completed`);
    }
    cdp.close();
    // Phase 7.7 — print the metrics summary to stderr so the JSON on stdout
    // stays machine-parseable for callers piping the result.
    console.error("\n" + formatMetricsSummary(result.usage, analysis));
    console.log(JSON.stringify({
        status: result.status,
        answer: result.answer,
        steps: result.steps,
        usage: result.usage,
        model: result.model,
        runDir: logger.dir,
        completedPages: result.completedPages?.length || 0,
        analysis,
    }, null, 2));
}
main().catch((err) => {
    console.error(`[local-runner] Fatal: ${err.message}`);
    process.exit(1);
});
