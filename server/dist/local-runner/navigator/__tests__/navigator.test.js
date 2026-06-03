import { describe, it, expect } from "vitest";
import { runNavigator } from "../navigator.js";
function layer(over = {}) {
    return {
        url: "https://example.com",
        title: "",
        fingerprint: "fp-" + Math.random().toString(36).slice(2, 8),
        platform: "generic",
        hasOverlay: false,
        fields: [],
        buttons: [],
        requiredMissing: 0,
        requiredFilled: 0,
        ...over,
    };
}
const COMPLETE = { status: "complete", answer: "submitted", steps: 3 };
const SAFETY_BLOCK = {
    status: "blocked", answer: "", steps: 2,
    blocker: { errorCode: "FINAL_SUBMIT_CONFIRMATION_REQUIRED", message: "approve?" },
};
const DET_MISS = {
    status: "blocked", answer: "", steps: 1,
    blocker: { errorCode: "DETERMINISTIC_MISS", message: "Save and Continue button not found." },
};
/**
 * Build NavigatorDeps that walk a scripted sequence of (layer, type) pairs.
 * Each planner iteration consumes the next entry.
 */
function makeDeps(script, over = {}) {
    let i = 0;
    const layers = [];
    const calls = { runRecipe: 0, runActor: 0, loadRecipe: 0, signIn: 0, signUp: 0, captcha: 0, aggregator: 0, takeStep: 0 };
    const events = [];
    const classifications = script.map((s) => ({
        type: s.type, confidence: s.confidence ?? 0.9, reason: "scripted", usedVision: false,
    }));
    const base = {
        task: "apply",
        profile: {},
        snapshot: async () => {
            const idx = Math.min(i, script.length - 1);
            const entry = script[idx];
            let over = entry?.layer ?? {};
            // ats-form fixtures represent a real (fillable) form unless the test
            // explicitly sets field info — so they exercise the fill path, not the
            // no-fields gateway branch.
            if (entry?.type === "ats-form" &&
                over.fields === undefined &&
                over.requiredMissing === undefined &&
                over.requiredFilled === undefined) {
                over = { ...over, requiredMissing: 1 };
            }
            const l = layer(over);
            layers.push(l);
            return l;
        },
        classify: async () => {
            const idx = Math.min(i, classifications.length - 1);
            const c = classifications[idx];
            i++;
            return c;
        },
        loadTrustedRecipe: async () => { calls.loadRecipe++; return null; },
        runRecipe: async () => { calls.runRecipe++; return { ok: true, outcome: COMPLETE }; },
        runActorForForm: async () => { calls.runActor++; return COMPLETE; },
        handleSignIn: async () => { calls.signIn++; return { ok: true }; },
        handleSignUp: async () => { calls.signUp++; return { ok: true }; },
        handleCaptcha: async () => { calls.captcha++; return { ok: true }; },
        followAggregator: async () => { calls.aggregator++; return { ok: true, navigatedTo: "https://ats.example.com" }; },
        takeStep: async () => { calls.takeStep++; return { status: "complete", answer: "clicked" }; },
        emit: (e) => { events.push(e.phase); },
        maxMoves: 25,
    };
    return Object.assign({ ...base, ...over }, { calls, events });
}
describe("runNavigator", () => {
    it("returns complete immediately on a confirmation page", async () => {
        const deps = makeDeps([{ type: "confirmation" }]);
        const r = await runNavigator(deps);
        expect(r.status).toBe("complete");
        expect(deps.events).toContain("autopilot:complete");
    });
    it("ats-form with a trusted recipe replays it and completes", async () => {
        const deps = makeDeps([{ type: "ats-form" }], {
            loadTrustedRecipe: async () => ({ id: "r", platform: "workday", flow: "application", stepFingerprint: "fp", actions: [], successCount: 2, failCount: 0, lastUsed: 0 }),
        });
        const r = await runNavigator(deps);
        expect(r.status).toBe("complete");
        expect(deps.calls.runRecipe).toBe(1);
        expect(deps.calls.runActor).toBe(0);
    });
    it("starts the application on a no-fields landing page (own move), then discovers the form", async () => {
        let started = 0, discovered = 0;
        const deps = makeDeps([
            { type: "ats-form", layer: { fields: [], requiredMissing: 0, requiredFilled: 0 } }, // landing → start
            { type: "ats-form", layer: { requiredMissing: 2 } }, // now on the form → discover
        ], {
            startApplication: async () => { started++; return { ok: true }; },
            discover: async () => { discovered++; return { ok: true, outcome: COMPLETE }; },
        });
        const r = await runNavigator(deps);
        expect(r.status).toBe("complete");
        expect(started).toBe(1);
        expect(discovered).toBe(1);
    });
    it("skips start-application when the page already has form fields", async () => {
        let started = 0;
        const deps = makeDeps([{ type: "ats-form", layer: { requiredMissing: 2 } }], {
            startApplication: async () => { started++; return { ok: true }; },
            discover: async () => ({ ok: true, outcome: COMPLETE }),
        });
        await runNavigator(deps);
        expect(started).toBe(0); // already on the form → no apply click
    });
    it("ats-form without a recipe prefers discover over the bare orchestrator", async () => {
        let discovered = 0;
        const deps = makeDeps([{ type: "ats-form" }], {
            discover: async () => { discovered++; return { ok: true, outcome: COMPLETE }; },
        });
        const r = await runNavigator(deps);
        expect(r.status).toBe("complete");
        expect(discovered).toBe(1);
        expect(deps.calls.runActor).toBe(0); // discover handled it; orchestrator not needed
    });
    it("ats-form falls back to the orchestrator when discovery fails (non-safety)", async () => {
        const deps = makeDeps([{ type: "ats-form" }], {
            discover: async () => ({ ok: false, blocker: { errorCode: "DISCOVERY_FAILED", message: "no recipe" } }),
        });
        const r = await runNavigator(deps);
        expect(r.status).toBe("complete");
        expect(deps.calls.runActor).toBe(1);
    });
    it("ats-form without recipe or discover falls back to the orchestrator Actor", async () => {
        const deps = makeDeps([{ type: "ats-form" }]);
        const r = await runNavigator(deps);
        expect(r.status).toBe("complete");
        expect(deps.calls.runActor).toBe(1);
    });
    it("bubbles up a safety blocker from the Actor unchanged", async () => {
        const deps = makeDeps([{ type: "ats-form" }], { runActorForForm: async () => SAFETY_BLOCK });
        const r = await runNavigator(deps);
        expect(r.status).toBe("blocked");
        expect(r.blocker?.errorCode).toBe("FINAL_SUBMIT_CONFIRMATION_REQUIRED");
    });
    it("hands a non-safety DETERMINISTIC_MISS from the Actor to the LLM fill-fallback, which completes", async () => {
        let filled = 0;
        const deps = makeDeps([{ type: "ats-form" }], {
            runActorForForm: async () => DET_MISS,
            fillForm: async () => { filled++; return { status: "complete", answer: "filled by LLM" }; },
        });
        const r = await runNavigator(deps);
        expect(r.status).toBe("complete");
        expect(filled).toBe(1);
        expect(deps.events).toContain("autopilot:fill_fallback");
    });
    it("bubbles the original deterministic blocker when the fill-fallback also fails", async () => {
        const deps = makeDeps([{ type: "ats-form" }], {
            runActorForForm: async () => DET_MISS,
            fillForm: async () => ({ status: "error", answer: "could not complete" }),
        });
        const r = await runNavigator(deps);
        expect(r.status).toBe("blocked");
        expect(r.blocker?.errorCode).toBe("DETERMINISTIC_MISS");
    });
    it("NEVER hands a safety blocker to the fill-fallback even when one is wired", async () => {
        let filled = 0;
        const deps = makeDeps([{ type: "ats-form" }], {
            runActorForForm: async () => SAFETY_BLOCK,
            fillForm: async () => { filled++; return { status: "complete", answer: "x" }; },
        });
        const r = await runNavigator(deps);
        expect(r.status).toBe("blocked");
        expect(r.blocker?.errorCode).toBe("FINAL_SUBMIT_CONFIRMATION_REQUIRED");
        expect(filled).toBe(0);
    });
    it("signs in, then proceeds to the form and completes", async () => {
        const deps = makeDeps([
            { type: "login" },
            { type: "ats-form" },
        ]);
        const r = await runNavigator(deps);
        expect(r.status).toBe("complete");
        expect(deps.calls.signIn).toBe(1);
        expect(deps.calls.runActor).toBe(1);
    });
    it("creates an account, then proceeds to the form", async () => {
        const deps = makeDeps([
            { type: "signup" },
            { type: "ats-form" },
        ]);
        const r = await runNavigator(deps);
        expect(r.status).toBe("complete");
        expect(deps.calls.signUp).toBe(1);
    });
    it("pauses for captcha then continues", async () => {
        const deps = makeDeps([
            { type: "captcha" },
            { type: "confirmation" },
        ]);
        const r = await runNavigator(deps);
        expect(r.status).toBe("complete");
        expect(deps.calls.captcha).toBe(1);
    });
    it("follows an aggregator link, then applies on the ATS", async () => {
        const deps = makeDeps([
            { type: "aggregator-listing" },
            { type: "ats-form" },
        ]);
        const r = await runNavigator(deps);
        expect(r.status).toBe("complete");
        expect(deps.calls.aggregator).toBe(1);
    });
    it("blocks with NAVIGATOR_STUCK when the same page repeats 3×", async () => {
        // Same fingerprint + same login type, but sign-in 'succeeds' without advancing.
        const fixed = { fingerprint: "stuck-fp", url: "https://x.com/login" };
        const deps = makeDeps([{ type: "login", layer: fixed }, { type: "login", layer: fixed }, { type: "login", layer: fixed }], { handleSignIn: async () => ({ ok: true }) });
        const r = await runNavigator(deps);
        expect(r.status).toBe("blocked");
        expect(r.blocker?.errorCode).toBe("NAVIGATOR_STUCK");
    });
    it("uses the step-brain on unknown pages and gives up after too many", async () => {
        const script = Array.from({ length: 7 }, (_, k) => ({ type: "unknown", layer: { fingerprint: "u" + k } }));
        const deps = makeDeps(script, { maxConsecutiveUnknown: 5 });
        const r = await runNavigator(deps);
        expect(r.status).toBe("blocked");
        expect(r.blocker?.errorCode).toBe("NAVIGATOR_STUCK");
        expect(deps.calls.takeStep).toBeGreaterThanOrEqual(5);
    });
    it("blocks AUTH_REQUIRED when no sign-in handler is wired", async () => {
        const deps = makeDeps([{ type: "login" }], { handleSignIn: undefined });
        const r = await runNavigator(deps);
        expect(r.status).toBe("blocked");
        expect(r.blocker?.errorCode).toBe("AUTH_REQUIRED");
    });
    it("hands a repeatedly-stuck page to the step-brain ONCE before blocking NAVIGATOR_STUCK", async () => {
        const fixed = { fingerprint: "stuck-rescue-fp", url: "https://x.com/login" };
        const deps = makeDeps([{ type: "login", layer: fixed }, { type: "login", layer: fixed }, { type: "login", layer: fixed }], { handleSignIn: async () => ({ ok: true }) } // succeeds but never advances
        );
        const r = await runNavigator(deps);
        expect(r.status).toBe("blocked");
        expect(r.blocker?.errorCode).toBe("NAVIGATOR_STUCK");
        expect(deps.events).toContain("autopilot:stuck_rescue");
        expect(deps.calls.takeStep).toBe(1); // exactly one rescue per key
    });
    it("lets the step-brain follow the apply link when aggregator extraction misses", async () => {
        const deps = makeDeps([{ type: "aggregator-listing" }, { type: "ats-form" }], { followAggregator: async () => ({ ok: false, blocker: { errorCode: "NAVIGATOR_STUCK", message: "no link found" } }) });
        const r = await runNavigator(deps);
        expect(deps.events).toContain("autopilot:aggregator_rescue");
        expect(deps.calls.takeStep).toBe(1);
        expect(r.status).toBe("complete"); // re-classified to the ats-form, which completes
    });
    it("returns max_moves when the budget is exhausted without resolution", async () => {
        // Every page is a distinct unknown that the step-brain 'advances' but never resolves.
        const deps = makeDeps([{ type: "unknown" }], {
            maxMoves: 3,
            maxConsecutiveUnknown: 99,
            snapshot: async () => layer({ fingerprint: "f" + Math.random() }),
            classify: async () => ({ type: "unknown", confidence: 0.3, reason: "x", usedVision: false }),
            takeStep: async () => ({ status: "complete", answer: "advanced" }),
        });
        const r = await runNavigator(deps);
        expect(r.status).toBe("max_moves");
        expect(r.movesUsed).toBe(3);
    });
});
