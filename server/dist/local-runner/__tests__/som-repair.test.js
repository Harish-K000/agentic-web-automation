/**
 * Tests for Set-of-Mark vision repair (local Playwright runner only).
 *
 * The page-side overlay generation is exercised by a browser-gated test where
 * available; the pure rule (isMarkable), decision parsing/validation, the loop
 * guard + negative memory, and the repair orchestration are tested with fakes
 * (no browser, no LLM).
 */
import { describe, it, expect } from "vitest";
import { readFileSync } from "fs";
import { join } from "path";
import { isMarkable } from "../som-overlay.js";
import { parseSomDecision, validateDecision, attemptSomRepair, SomGuard, isSomTriggerBlocker, } from "../som-repair.js";
// ---------------------------------------------------------------------------
// isMarkable
// ---------------------------------------------------------------------------
function meta(over = {}) {
    return { interactive: true, visible: true, disabled: false, width: 100, height: 30, inViewport: true, covered: false, ...over };
}
describe("isMarkable", () => {
    it("marks a visible, enabled, in-viewport, uncovered interactive element", () => {
        expect(isMarkable(meta())).toBe(true);
    });
    it("excludes hidden elements", () => {
        expect(isMarkable(meta({ visible: false }))).toBe(false);
    });
    it("excludes disabled elements", () => {
        expect(isMarkable(meta({ disabled: true }))).toBe(false);
    });
    it("excludes zero-size elements", () => {
        expect(isMarkable(meta({ width: 0, height: 0 }))).toBe(false);
    });
    it("excludes offscreen elements", () => {
        expect(isMarkable(meta({ inViewport: false }))).toBe(false);
    });
    it("excludes covered elements", () => {
        expect(isMarkable(meta({ covered: true }))).toBe(false);
    });
    it("excludes non-interactive elements", () => {
        expect(isMarkable(meta({ interactive: false }))).toBe(false);
    });
});
// ---------------------------------------------------------------------------
// Trigger policy
// ---------------------------------------------------------------------------
describe("isSomTriggerBlocker", () => {
    it("triggers on ambiguous / not-clickable / not-committed / overlay / user-input", () => {
        for (const c of ["WIDGET_NOT_CLICKABLE", "AMBIGUOUS_CHOICE", "AMBIGUOUS_MATCH", "VALUE_NOT_COMMITTED", "OVERLAY_BLOCKING", "USER_INPUT_REQUIRED"]) {
            expect(isSomTriggerBlocker(c)).toBe(true);
        }
    });
    it("does not trigger on unrelated/normal codes", () => {
        expect(isSomTriggerBlocker("FINAL_SUBMIT_CONFIRMATION_REQUIRED")).toBe(false);
        expect(isSomTriggerBlocker(undefined)).toBe(false);
    });
});
// ---------------------------------------------------------------------------
// Decision parsing + validation
// ---------------------------------------------------------------------------
describe("parseSomDecision", () => {
    it("parses strict JSON", () => {
        const d = parseSomDecision('{"decision":"click_mark","mark":3,"text":null,"key":null,"reason":"the apply button"}');
        expect(d.decision).toBe("click_mark");
        expect(d.mark).toBe(3);
    });
    it("parses fenced JSON", () => {
        const d = parseSomDecision('```json\n{"decision":"press_key","mark":null,"key":"Escape","text":null,"reason":"close"}\n```');
        expect(d.decision).toBe("press_key");
        expect(d.key).toBe("Escape");
    });
    it("coerces an unknown decision to cannot_decide", () => {
        const d = parseSomDecision('{"decision":"do_magic","mark":1,"reason":"x"}');
        expect(d.decision).toBe("cannot_decide");
    });
});
const MARKS = [
    { id: 1, tag: "button", role: "button", text: "Apply", ref: '[data-ai-mark="1"]', box: { x: 0, y: 0, width: 10, height: 10 } },
    { id: 2, tag: "input", role: "textbox", text: "", ref: '[data-ai-mark="2"]', box: { x: 0, y: 0, width: 10, height: 10 } },
];
describe("validateDecision", () => {
    it("accepts click_mark for a real mark id", () => {
        expect(validateDecision({ decision: "click_mark", mark: 1, text: null, key: null, reason: "" }, MARKS).ok).toBe(true);
    });
    it("rejects a mark id that does not exist", () => {
        const v = validateDecision({ decision: "click_mark", mark: 99, text: null, key: null, reason: "" }, MARKS);
        expect(v.ok).toBe(false);
        expect(v.error).toContain("99");
    });
    it("requires text for type_mark", () => {
        expect(validateDecision({ decision: "type_mark", mark: 2, text: null, key: null, reason: "" }, MARKS).ok).toBe(false);
    });
    it("requires a key for press_key", () => {
        expect(validateDecision({ decision: "press_key", mark: null, text: null, key: null, reason: "" }, MARKS).ok).toBe(false);
    });
    it("allows dismiss_overlay without a mark", () => {
        expect(validateDecision({ decision: "dismiss_overlay", mark: null, text: null, key: null, reason: "" }, MARKS).ok).toBe(true);
    });
});
// ---------------------------------------------------------------------------
// SomGuard
// ---------------------------------------------------------------------------
describe("SomGuard", () => {
    it("allows one attempt per action key", () => {
        const g = new SomGuard(3);
        expect(g.canAttempt("a")).toBe(true);
        g.recordAttempt("a");
        expect(g.canAttempt("a")).toBe(false);
    });
    it("caps at three repairs per page", () => {
        const g = new SomGuard(3);
        g.recordAttempt("a");
        g.recordAttempt("b");
        g.recordAttempt("c");
        expect(g.canAttempt("d")).toBe(false);
        expect(g.attempts).toBe(3);
    });
    it("records and recalls a failed mark for a blocker", () => {
        const g = new SomGuard(3);
        g.markFailed("VALUE_NOT_COMMITTED", 2);
        expect(g.hasMarkFailed("VALUE_NOT_COMMITTED", 2)).toBe(true);
        expect(g.hasMarkFailed("VALUE_NOT_COMMITTED", 1)).toBe(false);
    });
});
// ---------------------------------------------------------------------------
// attemptSomRepair orchestration (fakes)
// ---------------------------------------------------------------------------
const BLOCKER = { errorCode: "AMBIGUOUS_CHOICE", message: "two Apply buttons", field: "Apply" };
function makeInput(over) {
    const spies = { cleanup: 0, exec: 0, brainVision: null };
    const decision = over.decision ?? { decision: "click_mark", mark: 1, text: null, key: null, reason: "pick apply" };
    const brain = { async decide(i) { spies.brainVision = !!i.screenshotBase64; return decision; } };
    const executor = { async run() { spies.exec++; return { ok: over.execOk ?? true }; } };
    const input = {
        task: "apply",
        failedAction: "click Apply",
        blocker: BLOCKER,
        actionKey: "field:Apply:AMBIGUOUS_CHOICE",
        snapshotSummary: { url: "https://x" },
        guard: over.guard ?? new SomGuard(3),
        visionSupported: over.visionSupported ?? true,
        generateMarks: async () => ({ marks: MARKS, screenshotBase64: over.screenshot, cleanup: async () => { spies.cleanup++; } }),
        brain,
        executor,
        verifyChanged: async () => over.changed ?? true,
        ...over,
    };
    return { input, spies };
}
describe("attemptSomRepair", () => {
    it("succeeds when the model picks a real mark, execution runs, and state changes", async () => {
        const { input, spies } = makeInput({ changed: true });
        const r = await attemptSomRepair(input);
        expect(r.ok).toBe(true);
        expect(r.changed).toBe(true);
        expect(spies.exec).toBe(1);
        expect(spies.cleanup).toBe(1); // cleanup always runs
    });
    it("returns structured failure (and skips execution) for an invalid mark id", async () => {
        const { input, spies } = makeInput({ decision: { decision: "click_mark", mark: 99, text: null, key: null, reason: "x" } });
        const r = await attemptSomRepair(input);
        expect(r.ok).toBe(false);
        expect(r.blocker?.errorCode).toBe("USER_INPUT_REQUIRED");
        expect(spies.exec).toBe(0); // never executed an invalid mark
        expect(spies.cleanup).toBe(1); // still cleaned up
    });
    it("fails (no change) and records negative memory when state does not change", async () => {
        const guard = new SomGuard(3);
        const { input } = makeInput({ guard, changed: false });
        const r = await attemptSomRepair(input);
        expect(r.ok).toBe(false);
        expect(r.changed).toBe(false);
        expect(guard.hasMarkFailed("AMBIGUOUS_CHOICE", 1)).toBe(true);
    });
    it("does not retry a mark already failed for the same blocker", async () => {
        const guard = new SomGuard(3);
        guard.markFailed("AMBIGUOUS_CHOICE", 1);
        const { input, spies } = makeInput({ guard });
        const r = await attemptSomRepair(input);
        expect(r.ok).toBe(false);
        expect(r.blocker?.errorCode).toBe("LOOP_GUARD_STOPPED");
        expect(spies.exec).toBe(0);
    });
    it("is attempted at most once per failed action", async () => {
        const guard = new SomGuard(3);
        const first = makeInput({ guard });
        await attemptSomRepair(first.input);
        const second = makeInput({ guard }); // same actionKey
        const r = await attemptSomRepair(second.input);
        expect(r.blocker?.errorCode).toBe("LOOP_GUARD_STOPPED");
    });
    it("enforces the three-repairs-per-page cap", async () => {
        const guard = new SomGuard(3);
        for (const key of ["a", "b", "c"]) {
            const { input } = makeInput({ guard, actionKey: key });
            await attemptSomRepair(input);
        }
        const { input } = makeInput({ guard, actionKey: "d" });
        const r = await attemptSomRepair(input);
        expect(r.blocker?.errorCode).toBe("LOOP_GUARD_STOPPED");
    });
    it("text-only model path works without a screenshot (mark metadata only)", async () => {
        const { input, spies } = makeInput({ visionSupported: false, screenshot: undefined, changed: true });
        const r = await attemptSomRepair(input);
        expect(r.ok).toBe(true);
        expect(spies.brainVision).toBe(false); // brain received no screenshot
    });
    it("always cleans up overlays even when the model decision is unusable", async () => {
        const { input, spies } = makeInput({ decision: { decision: "cannot_decide", mark: null, text: null, key: null, reason: "unsure" } });
        const r = await attemptSomRepair(input);
        expect(r.ok).toBe(false);
        expect(spies.cleanup).toBe(1);
    });
});
// ---------------------------------------------------------------------------
// Verification runs AFTER cleanup (overlay removed before verifyChanged)
// ---------------------------------------------------------------------------
describe("attemptSomRepair verification order", () => {
    function base(over = {}) {
        return {
            task: "apply",
            failedAction: "click Apply",
            blocker: BLOCKER,
            actionKey: "field:Apply:AMBIGUOUS_CHOICE",
            snapshotSummary: {},
            guard: new SomGuard(3),
            visionSupported: false,
            generateMarks: async () => ({ marks: MARKS, cleanup: async () => { } }),
            brain: { async decide() { return { decision: "click_mark", mark: 1, text: null, key: null, reason: "x" }; } },
            executor: { async run() { return { ok: true }; } },
            verifyChanged: async () => true,
            ...over,
        };
    }
    it("runs verifyChanged AFTER the overlay cleanup", async () => {
        let cleaned = false;
        let verifiedAfterCleanup = false;
        const r = await attemptSomRepair(base({
            generateMarks: async () => ({ marks: MARKS, cleanup: async () => { cleaned = true; } }),
            verifyChanged: async () => { verifiedAfterCleanup = cleaned; return true; },
        }));
        expect(r.ok).toBe(true);
        expect(verifiedAfterCleanup).toBe(true); // cleanup had already run before verification
    });
    it("cleans up exactly once on the success path", async () => {
        let cleanupCount = 0;
        await attemptSomRepair(base({
            generateMarks: async () => ({ marks: MARKS, cleanup: async () => { cleanupCount++; } }),
            verifyChanged: async () => true,
        }));
        expect(cleanupCount).toBe(1); // pre-verify cleanup ran; finally is a no-op
    });
    it("returns a STRUCTURED failure (not a rejected promise) when verifyChanged throws", async () => {
        let cleanupCount = 0;
        const payloads = [];
        const guard = new SomGuard(3);
        const r = await attemptSomRepair(base({
            guard,
            generateMarks: async () => ({ marks: MARKS, cleanup: async () => { cleanupCount++; } }),
            verifyChanged: async () => { throw new Error("verify boom"); },
            onPayload: (e) => payloads.push(e),
        }));
        // Did not throw — structured result instead.
        expect(r.ok).toBe(false);
        expect(r.blocker?.errorCode).toBe("VALUE_NOT_COMMITTED");
        expect(r.blocker?.message).toContain("verify boom");
        // Logged the verification detail.
        expect(payloads.some((p) => p.type === "som_repair_verify_failed" && p.detail === "verify boom")).toBe(true);
        // Cleanup ran before verifyChanged threw, and exactly once overall.
        expect(cleanupCount).toBe(1);
        // Negative memory recorded so the mark is not retried for this blocker.
        expect(guard.hasMarkFailed("AMBIGUOUS_CHOICE", 1)).toBe(true);
    });
    it("still cleans up when the executor fails (no pre-verify cleanup needed)", async () => {
        let cleanupCount = 0;
        const r = await attemptSomRepair(base({
            generateMarks: async () => ({ marks: MARKS, cleanup: async () => { cleanupCount++; } }),
            executor: { async run() { return { ok: false, detail: "covered" }; } },
        }));
        expect(r.ok).toBe(false);
        expect(cleanupCount).toBe(1);
    });
    it("still cleans up when the decision is invalid", async () => {
        let cleanupCount = 0;
        const r = await attemptSomRepair(base({
            generateMarks: async () => ({ marks: MARKS, cleanup: async () => { cleanupCount++; } }),
            brain: { async decide() { return { decision: "click_mark", mark: 99, text: null, key: null, reason: "x" }; } },
        }));
        expect(r.ok).toBe(false);
        expect(cleanupCount).toBe(1);
    });
});
// ---------------------------------------------------------------------------
// No read_page fallback
// ---------------------------------------------------------------------------
describe("no read_page fallback", () => {
    it("the SoM modules never reference read_page", () => {
        const overlay = readFileSync(join(__dirname, "../som-overlay.ts"), "utf8");
        const repair = readFileSync(join(__dirname, "../som-repair.ts"), "utf8");
        expect(overlay).not.toContain("read_page");
        expect(repair).not.toContain("read_page");
    });
});
