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
    const maxUnknown = deps.maxConsecutiveUnknown ?? 5;
    const visitedUrls = [];
    const repeatCounter = new Map();
    const startedApplication = new Set(); // fingerprints we've already tried to "start" on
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
                const res = await runHandler("login", deps.handleSignIn, before, deps);
                if (res.done)
                    return { status: "complete", movesUsed: moves, visitedUrls };
                if (!res.ok)
                    return { status: "blocked", blocker: res.blocker, movesUsed: moves, visitedUrls };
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
                if (!res.ok)
                    return { status: "blocked", blocker: res.blocker, movesUsed: moves, visitedUrls };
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
 * deterministic orchestrator, in that order.
 */
async function handleAtsForm(deps, _layer) {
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
