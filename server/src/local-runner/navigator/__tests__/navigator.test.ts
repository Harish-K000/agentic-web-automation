import { describe, it, expect } from "vitest";
import { runNavigator, type NavigatorDeps, type HandlerResult, type AggregatorResult } from "../navigator.js";
import type { PageType, PageClassification } from "../page-classifier.js";
import type { ActiveLayer, Platform, Recipe } from "../../../browser-agent/types.js";
import type { TaskOutcome } from "../../../browser-agent/runtime.js";
import type { RecipeRunResult } from "../../recipe-types.js";

function layer(over: Partial<ActiveLayer> = {}): ActiveLayer {
  return {
    url: "https://example.com",
    title: "",
    fingerprint: "fp-" + Math.random().toString(36).slice(2, 8),
    platform: "generic" as Platform,
    hasOverlay: false,
    fields: [],
    buttons: [],
    requiredMissing: 0,
    requiredFilled: 0,
    ...over,
  };
}

const COMPLETE: TaskOutcome = { status: "complete", answer: "submitted", steps: 3 };
const SAFETY_BLOCK: TaskOutcome = {
  status: "blocked", answer: "", steps: 2,
  blocker: { errorCode: "FINAL_SUBMIT_CONFIRMATION_REQUIRED", message: "approve?" },
};

/**
 * Build NavigatorDeps that walk a scripted sequence of (layer, type) pairs.
 * Each planner iteration consumes the next entry.
 */
function makeDeps(
  script: Array<{ layer?: Partial<ActiveLayer>; type: PageType; confidence?: number }>,
  over: Partial<NavigatorDeps> = {}
): NavigatorDeps & { calls: Record<string, number>; events: string[] } {
  let i = 0;
  const layers: ActiveLayer[] = [];
  const calls: Record<string, number> = { runRecipe: 0, runActor: 0, loadRecipe: 0, signIn: 0, signUp: 0, captcha: 0, aggregator: 0, takeStep: 0 };
  const events: string[] = [];

  const classifications: PageClassification[] = script.map((s) => ({
    type: s.type, confidence: s.confidence ?? 0.9, reason: "scripted", usedVision: false,
  }));

  const base: NavigatorDeps = {
    task: "apply",
    profile: {},
    snapshot: async () => {
      const idx = Math.min(i, script.length - 1);
      const entry = script[idx];
      let over = entry?.layer ?? {};
      // ats-form fixtures represent a real (fillable) form unless the test
      // explicitly sets field info — so they exercise the fill path, not the
      // no-fields gateway branch.
      if (
        entry?.type === "ats-form" &&
        over.fields === undefined &&
        over.requiredMissing === undefined &&
        over.requiredFilled === undefined
      ) {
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
    runRecipe: async () => { calls.runRecipe++; return { ok: true, outcome: COMPLETE } as RecipeRunResult; },
    runActorForForm: async () => { calls.runActor++; return COMPLETE; },
    handleSignIn: async () => { calls.signIn++; return { ok: true }; },
    handleSignUp: async () => { calls.signUp++; return { ok: true }; },
    handleCaptcha: async () => { calls.captcha++; return { ok: true }; },
    followAggregator: async () => { calls.aggregator++; return { ok: true, navigatedTo: "https://ats.example.com" } as AggregatorResult; },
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
      loadTrustedRecipe: async () => ({ id: "r", platform: "workday", flow: "application", stepFingerprint: "fp", actions: [], successCount: 2, failCount: 0, lastUsed: 0 } as Recipe),
    });
    const r = await runNavigator(deps);
    expect(r.status).toBe("complete");
    expect(deps.calls.runRecipe).toBe(1);
    expect(deps.calls.runActor).toBe(0);
  });

  it("starts the application on a no-fields landing page (own move), then discovers the form", async () => {
    let started = 0, discovered = 0;
    const deps = makeDeps(
      [
        { type: "ats-form", layer: { fields: [], requiredMissing: 0, requiredFilled: 0 } }, // landing → start
        { type: "ats-form", layer: { requiredMissing: 2 } }, // now on the form → discover
      ],
      {
        startApplication: async () => { started++; return { ok: true }; },
        discover: async () => { discovered++; return { ok: true, outcome: COMPLETE }; },
      }
    );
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
    const deps = makeDeps(
      [{ type: "login", layer: fixed }, { type: "login", layer: fixed }, { type: "login", layer: fixed }],
      { handleSignIn: async () => ({ ok: true }) }
    );
    const r = await runNavigator(deps);
    expect(r.status).toBe("blocked");
    expect(r.blocker?.errorCode).toBe("NAVIGATOR_STUCK");
  });

  it("uses the step-brain on unknown pages and gives up after too many", async () => {
    const script = Array.from({ length: 7 }, (_, k) => ({ type: "unknown" as PageType, layer: { fingerprint: "u" + k } }));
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

  it("returns max_moves when the budget is exhausted without resolution", async () => {
    // Every page is a distinct unknown that the step-brain 'advances' but never resolves.
    const deps = makeDeps(
      [{ type: "unknown" }],
      {
        maxMoves: 3,
        maxConsecutiveUnknown: 99,
        snapshot: async () => layer({ fingerprint: "f" + Math.random() }),
        classify: async () => ({ type: "unknown", confidence: 0.3, reason: "x", usedVision: false }),
        takeStep: async () => ({ status: "complete", answer: "advanced" }),
      }
    );
    const r = await runNavigator(deps);
    expect(r.status).toBe("max_moves");
    expect(r.movesUsed).toBe(3);
  });
});
