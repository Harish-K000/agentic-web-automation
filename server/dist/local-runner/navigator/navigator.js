/**
 * Autopilot Navigator — the top-level Planner loop.
 *
 * Skyvern-v2-style perceive → classify → delegate → validate over the FULL
 * multi-page journey from an arbitrary URL to a completed application. It never
 * fills fields itself: it classifies each page and delegates to the existing
 * deterministic Actor (trusted recipe replay → orchestrator), auth-flow,
 * aggregator follower, captcha gate, or a bounded reasoning step (step-brain).
 *
 * All delegation targets are injected so the loop is unit-testable with fakes.
 * Safety blockers from the Actor bubble up unchanged.
 */
import { isSafetyBlocker } from "../recipe-types.js";
import { isAuthGate } from "../../browser-agent/orchestrator.js";
import { BrowserAgent } from "../agent-loop/browser-agent.js";
function ev(phase, detail) {
    return { ts: new Date().toISOString(), phase, detail };
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
function isBlankUrl(url) {
    return !url || url === "about:blank" || url.startsWith("chrome://") || url === "data:,";
}
function outcomeToResult(outcome, movesUsed, visitedUrls) {
    const status = outcome.status === "complete" ? "complete"
        : outcome.status === "blocked" ? "blocked"
            : outcome.status === "max_steps" ? "max_moves"
                : "error";
    return { status, blocker: outcome.blocker, movesUsed, visitedUrls };
}
export async function runNavigator(deps) {
    const maxMoves = deps.maxMoves ?? 25;
    const visitedUrls = [];
    // ── ReAct BrowserAgent path (default) ──────────────────────────────────────
    if (deps.useAgentLoop !== false && deps.model) {
        deps.emit(ev("autopilot:start", { task: deps.task, maxMoves, mode: "agent-loop" }));
        const agent = new BrowserAgent({
            task: deps.task,
            profile: deps.profile,
            model: deps.model,
            snapshot: deps.snapshot,
            classify: deps.classify,
            loadTrustedRecipe: deps.loadTrustedRecipe,
            runRecipe: deps.runRecipe,
            runActorForForm: deps.runActorForForm,
            discover: deps.discover,
            handleSignIn: deps.handleSignIn
                ? (layer) => (deps.handleSignIn(layer))
                : undefined,
            handleSignUp: deps.handleSignUp
                ? (layer) => (deps.handleSignUp(layer))
                : undefined,
            handleAuth: deps.handleAuth
                ? (ctx) => deps.handleAuth(ctx).then((r) => ({ ok: r.status === "complete", done: r.status === "complete", blocker: undefined }))
                : undefined,
            handleCaptcha: deps.handleCaptcha
                ? () => deps.handleCaptcha({})
                : undefined,
            fillForm: deps.fillForm
                ? (ctx) => deps.fillForm(ctx).then((r) => ({ ok: r.status === "complete", done: r.status === "complete", blocker: undefined }))
                : undefined,
            navigate: async (url) => { if (deps.page)
                await deps.page.goto(url);
            else
                await deps.snapshot(); },
            wait: (ms) => sleep(ms),
            page: deps.page ?? {}, // safe cast — page is required when useAgentLoop=true
            signal: deps.signal,
            onEvent: (e) => { deps.emit(ev("agent_loop:event", e)); deps.onPayload?.(e); },
            maxSteps: maxMoves,
        });
        const result = await agent.run();
        const agentState = agent.currentState;
        deps.emit(ev("autopilot:complete", { ok: result.ok, done: result.done, steps: result.steps }));
        if (result.done)
            return { status: "complete", movesUsed: agentState.stepCount, visitedUrls };
        if (!result.ok)
            return { status: "blocked", blocker: result.blocker, movesUsed: agentState.stepCount, visitedUrls };
        return { status: "max_moves", movesUsed: agentState.stepCount, visitedUrls };
    }
    // ── Legacy switch path (fallback when model not set or useAgentLoop=false) ──
    const maxUnknown = deps.maxConsecutiveUnknown ?? 5;
    const repeatCounter = new Map();
    const startedApplication = new Set(); // fingerprints we've already tried to "start" on
    const rescued = new Set(); // keys we've already handed to the LLM step-brain once
    let consecutiveUnknown = 0;
    let moves = 0;
    deps.emit(ev("autopilot:start", { task: deps.task, maxMoves }));
    while (moves < maxMoves) {
        if (deps.signal?.aborted) {
            return { status: "error", blocker: { errorCode: "NAVIGATOR_STUCK", message: "aborted" }, movesUsed: moves, visitedUrls };
        }
        let before = await deps.snapshot();
        // Settle transient blank pages (a freshly-opened tab snapshots as about:blank
        // before the target URL finishes loading). Wait + re-snapshot a few times.
        for (let s = 0; s < 5 && isBlankUrl(before.url); s++) {
            await sleep(800);
            before = await deps.snapshot();
        }
        visitedUrls.push(before.url);
        const cls = await deps.classify(before);
        moves++;
        deps.emit(ev("autopilot:classify", { move: moves, type: cls.type, confidence: cls.confidence, reason: cls.reason, usedVision: cls.usedVision, url: before.url }));
        // Stuck guard: same (page-type @ structural fingerprint) seen repeatedly.
        const key = `${cls.type}@${before.fingerprint}`;
        const seen = (repeatCounter.get(key) ?? 0) + 1;
        repeatCounter.set(key, seen);
        if (seen >= 3) {
            // Before declaring a dead-end, hand the page to the LLM step-brain ONCE
            // per key. The deterministic delegates couldn't make progress; let the
            // reference-style agent loop read the DOM and try a single move.
            if (!rescued.has(key)) {
                rescued.add(key);
                deps.emit(ev("autopilot:stuck_rescue", { key, seen }));
                const sb = await deps.takeStep(`Current URL: ${before.url}\nTitle: ${before.title}\nThe automated planner made no progress after ${seen} attempts on a "${cls.type}" page. Take the single next step toward completing the job application.`);
                deps.emit(ev("autopilot:step_brain", { status: sb.status, from: "stuck_rescue" }));
                if (sb.status === "error") {
                    return { status: "error", blocker: { errorCode: "NAVIGATOR_STUCK", message: sb.answer, field: before.url }, movesUsed: moves, visitedUrls };
                }
                continue; // re-snapshot + re-classify
            }
            deps.emit(ev("autopilot:stuck", { key, seen }));
            return { status: "blocked", blocker: { errorCode: "NAVIGATOR_STUCK", message: `No progress after ${seen} attempts on ${cls.type}`, field: before.url }, movesUsed: moves, visitedUrls };
        }
        if (cls.type !== "unknown")
            consecutiveUnknown = 0;
        switch (cls.type) {
            case "confirmation":
                deps.emit(ev("autopilot:complete", { url: before.url }));
                return { status: "complete", movesUsed: moves, visitedUrls };
            case "ats-form": {
                const onForm = before.fields.length > 0 || before.requiredMissing + before.requiredFilled > 0;
                // No fillable fields → this is a landing / chooser / sign-in gateway, NOT
                // a form. Never run the fill-paths here (a "complete" with nothing to fill
                // is a vacuous false-positive). Instead: try the deterministic start-
                // application click ONCE per page, otherwise let the step-brain (LLM +
                // live tools) advance the gateway.
                if (!onForm) {
                    // If the page is actually an auth gate (sign-in / create-account) that
                    // the classifier missed (common on Workday /apply URLs), route to the
                    // LLM auth handler before trying anything else.
                    if (deps.handleAuth && isAuthGate(before) && !rescued.has(`auth@${before.fingerprint}`)) {
                        rescued.add(`auth@${before.fingerprint}`);
                        deps.emit(ev("autopilot:auth_llm", { url: before.url, source: "ats_gateway" }));
                        const ar = await deps.handleAuth(`URL: ${before.url}\nTitle: ${before.title}\nThis page is an auth gate embedded in a Workday apply flow. Complete the full sign-in or account-creation flow so the application form becomes visible.`);
                        deps.emit(ev("autopilot:auth_llm_done", { status: ar.status }));
                        break; // re-snapshot regardless of outcome
                    }
                    if (deps.startApplication && !startedApplication.has(before.fingerprint)) {
                        startedApplication.add(before.fingerprint);
                        const started = await deps.startApplication(before);
                        deps.emit(ev("autopilot:start_application", { ok: started.ok, blocker: started.blocker?.errorCode }));
                        if (!started.ok && started.blocker) {
                            return { status: "blocked", blocker: started.blocker, movesUsed: moves, visitedUrls };
                        }
                        break; // re-classify the page we landed on
                    }
                    // start-application already tried for this page → let the step-brain
                    // (LLM + live tools) advance the gateway. Bounded by the stuck guard
                    // (same fingerprint 3×) and the overall move budget.
                    const sb = await deps.takeStep(`You are on ${before.url}. This is an application gateway / sign-in page, not a fillable form. Take the single next step toward the application form (click "Apply Manually" / "Apply", sign in, or continue).`);
                    deps.emit(ev("autopilot:step_brain", { status: sb.status, from: "ats_form_gateway" }));
                    if (sb.status === "error")
                        return { status: "error", blocker: { errorCode: "NAVIGATOR_STUCK", message: sb.answer }, movesUsed: moves, visitedUrls };
                    break;
                }
                // Real form page (has fillable fields) → recipe / discover / orchestrator.
                const res = await handleAtsForm(deps, before);
                deps.emit(ev("autopilot:ats_form", { status: res.status, blocker: res.blocker?.errorCode }));
                if (res.status === "complete")
                    return { status: "complete", movesUsed: moves, visitedUrls };
                return outcomeToResult(res, moves, visitedUrls); // bubble up blockers (incl. safety/final-submit)
            }
            case "login": {
                // If an LLM auth handler is wired, prefer it over the deterministic handlers —
                // it handles multi-step flows (Workday email→password or email→create-account)
                // more reliably. The deterministic handleSignIn is the fallback for simpler flows.
                if (deps.handleAuth && !rescued.has(`auth@${before.fingerprint}`)) {
                    rescued.add(`auth@${before.fingerprint}`);
                    deps.emit(ev("autopilot:auth_llm", { url: before.url }));
                    const ar = await deps.handleAuth(`URL: ${before.url}\nTitle: ${before.title}\nThis is a sign-in or create-account gate for a job application. Complete the full auth flow.`);
                    deps.emit(ev("autopilot:auth_llm_done", { status: ar.status }));
                    if (ar.status === "complete")
                        break; // re-snapshot + re-classify
                    // LLM auth didn't complete — fall through to deterministic handler below.
                }
                const res = await runHandler("login", deps.handleSignIn, before, deps);
                if (res.done)
                    return { status: "complete", movesUsed: moves, visitedUrls };
                if (!res.ok) {
                    // Sign-in failed because the account may not exist — try creating one.
                    if (res.blocker?.errorCode === "AUTH_REQUIRED" &&
                        res.blocker.message.includes("account may not exist") &&
                        deps.handleSignUp) {
                        deps.emit(ev("autopilot:login_to_signup", { reason: res.blocker.message }));
                        const su = await runHandler("signup", deps.handleSignUp, before, deps);
                        if (su.done)
                            return { status: "complete", movesUsed: moves, visitedUrls };
                        if (!su.ok)
                            return { status: "blocked", blocker: su.blocker, movesUsed: moves, visitedUrls };
                        break;
                    }
                    return { status: "blocked", blocker: res.blocker, movesUsed: moves, visitedUrls };
                }
                break; // re-loop: re-snapshot + re-classify
            }
            case "signup": {
                const res = await runHandler("signup", deps.handleSignUp, before, deps);
                if (res.done)
                    return { status: "complete", movesUsed: moves, visitedUrls };
                if (!res.ok)
                    return { status: "blocked", blocker: res.blocker, movesUsed: moves, visitedUrls };
                break;
            }
            case "captcha": {
                const res = await runHandler("captcha", deps.handleCaptcha, before, deps);
                if (!res.ok)
                    return { status: "blocked", blocker: res.blocker, movesUsed: moves, visitedUrls };
                break;
            }
            case "aggregator-listing":
            case "github-job-repo": {
                if (!deps.followAggregator) {
                    deps.emit(ev("autopilot:unhandled", { type: cls.type }));
                    return { status: "blocked", blocker: { errorCode: "NAVIGATOR_STUCK", message: `No aggregator handler for ${cls.type}` }, movesUsed: moves, visitedUrls };
                }
                const res = await deps.followAggregator(before);
                deps.emit(ev("autopilot:aggregator", { ok: res.ok, navigatedTo: res.navigatedTo }));
                if (!res.ok) {
                    // Deterministic apply-link extraction failed — let the LLM step-brain
                    // find and follow the apply link itself, once per page.
                    if (!rescued.has(key)) {
                        rescued.add(key);
                        deps.emit(ev("autopilot:aggregator_rescue", { key }));
                        const sb = await deps.takeStep(`Current URL: ${before.url}\nTitle: ${before.title}\nThis is a job aggregator / listing page. The automated link extractor found no applyable job link (${res.blocker?.message ?? "no link"}). Find the job that matches the task and click through to its application page.`);
                        deps.emit(ev("autopilot:step_brain", { status: sb.status, from: "aggregator_rescue" }));
                        if (sb.status === "error")
                            return { status: "error", blocker: { errorCode: "NAVIGATOR_STUCK", message: sb.answer, field: before.url }, movesUsed: moves, visitedUrls };
                        break; // re-snapshot + re-classify the page we landed on
                    }
                    return { status: "blocked", blocker: res.blocker, movesUsed: moves, visitedUrls };
                }
                break;
            }
            case "unknown":
            default: {
                consecutiveUnknown++;
                if (consecutiveUnknown > maxUnknown) {
                    deps.emit(ev("autopilot:stuck", { reason: "too_many_unknown", consecutiveUnknown }));
                    return { status: "blocked", blocker: { errorCode: "NAVIGATOR_STUCK", message: `Could not interpret ${consecutiveUnknown} consecutive pages`, field: before.url }, movesUsed: moves, visitedUrls };
                }
                const context = `Current URL: ${before.url}\nTitle: ${before.title}\nClassifier could not determine the page type (${cls.reason}). Advance toward the job application form.`;
                const res = await deps.takeStep(context);
                deps.emit(ev("autopilot:step_brain", { status: res.status }));
                if (res.status === "error")
                    return { status: "error", blocker: { errorCode: "NAVIGATOR_STUCK", message: res.answer }, movesUsed: moves, visitedUrls };
                break;
            }
        }
    }
    deps.emit(ev("autopilot:max_moves", { moves }));
    return { status: "max_moves", movesUsed: moves, visitedUrls };
}
/**
 * ATS form Actor: trusted recipe → discover (handles listing→form nav) →
 * deterministic orchestrator, in that order. When the whole deterministic chain
 * ends on a NON-safety blocker, hand the live page to the LLM fill-fallback
 * (deps.fillForm) before bubbling the blocker up — this is what stops the
 * "deterministic finder missed → block, never ask the LLM" stalls.
 */
async function handleAtsForm(deps, layer) {
    const outcome = await runActorChain(deps, layer);
    if (deps.fillForm &&
        outcome.status === "blocked" &&
        !isSafetyBlocker(outcome.blocker)) {
        const why = outcome.blocker?.message ?? outcome.blocker?.errorCode ?? "no progress";
        const context = `URL: ${layer.url}\nTitle: ${layer.title}\n` +
            `The deterministic runtime could not finish this application page: ${why}\n` +
            `Read the page and complete this step (fill required fields, click Save/Continue). Stop before final Submit.`;
        deps.emit(ev("autopilot:fill_fallback", { from: outcome.blocker?.errorCode }));
        const fb = await deps.fillForm(context);
        deps.emit(ev("autopilot:fill_fallback_done", { status: fb.status }));
        if (fb.status === "complete") {
            return { status: "complete", answer: fb.answer || "Completed via LLM fill-fallback", steps: 0 };
        }
        // LLM fallback also couldn't finish — bubble the original deterministic blocker.
    }
    return outcome;
}
/** The deterministic chain: trusted recipe → discover → orchestrator. */
async function runActorChain(deps, _layer) {
    const recipe = await deps.loadTrustedRecipe();
    if (recipe) {
        const rr = await deps.runRecipe(recipe);
        if (rr.ok && rr.outcome)
            return rr.outcome;
        if (rr.outcome && isSafetyBlocker(rr.outcome.blocker))
            return rr.outcome; // don't retry safety stops
        // Recipe missed (non-safety) — fall through to discover / orchestrator.
    }
    // No trusted recipe: discover generates a recipe for THIS page (including any
    // Apply / sign-in / Apply-Manually nav steps) and replays it. This is what
    // drives the job-listing → application-form transition that the bare
    // orchestrator can't do on its own.
    if (deps.discover) {
        const d = await deps.discover();
        if (d.outcome)
            return d.outcome;
        if (d.ok)
            return { status: "complete", answer: `Discovered + ran recipe ${d.recipe?.id ?? ""}`.trim(), steps: 0 };
        if (d.blocker && isSafetyBlocker(d.blocker)) {
            return { status: "blocked", answer: d.blocker.message, steps: 0, blocker: d.blocker };
        }
        // Discovery failed (non-safety) — last-resort orchestrator.
    }
    return deps.runActorForForm();
}
async function runHandler(name, handler, layer, deps) {
    if (!handler) {
        deps.emit(ev("autopilot:unhandled", { type: name }));
        const code = name === "captcha" ? "USER_INPUT_REQUIRED" : "AUTH_REQUIRED";
        return { ok: false, blocker: { errorCode: code, message: `No handler wired for ${name}`, field: layer.url } };
    }
    const res = await handler(layer);
    deps.emit(ev(`autopilot:${name}`, { ok: res.ok, done: res.done, blocker: res.blocker?.errorCode }));
    return res;
}
