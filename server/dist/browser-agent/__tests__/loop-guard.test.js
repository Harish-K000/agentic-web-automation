import { describe, it, expect } from "vitest";
import { LoopGuard } from "../loop-guard.js";
const layerA = "https://x.com/apply#fpA";
const action = {
    type: "SelectOption",
    fieldLabel: "Country / Territory Phone Code",
    value: "United States of America (+1)",
};
describe("loop guard", () => {
    it("allows the first two attempts then stops the third", () => {
        const g = new LoopGuard();
        expect(g.check(layerA, action)).toBeNull();
        g.record(layerA, action, false, "VIRTUAL_OPTION_NOT_FOUND");
        expect(g.check(layerA, action)).toBeNull();
        g.record(layerA, action, false, "VIRTUAL_OPTION_NOT_FOUND");
        const blocker = g.check(layerA, action);
        expect(blocker).not.toBeNull();
        expect(blocker.errorCode).toBe("LOOP_GUARD_STOPPED");
    });
    it("resets the counter after a success", () => {
        const g = new LoopGuard();
        g.record(layerA, action, false);
        g.record(layerA, action, false);
        g.record(layerA, action, true); // success resets
        expect(g.check(layerA, action)).toBeNull();
        expect(g.getFailCount(layerA, action)).toBe(0);
    });
    it("does not block a different action in the same layer", () => {
        const g = new LoopGuard();
        g.record(layerA, action, false);
        g.record(layerA, action, false);
        const other = { type: "FillField", fieldLabel: "First Name", value: "Akash" };
        expect(g.check(layerA, other)).toBeNull();
    });
    it("resets when the page state (layer) changes", () => {
        const g = new LoopGuard();
        g.record(layerA, action, false);
        g.record(layerA, action, false);
        // Navigate to a new layer — prior loop state cleared
        const layerB = "https://x.com/apply2#fpB";
        expect(g.check(layerB, action)).toBeNull();
        // Returning to A: counter for A was cleared on layer switch
        expect(g.check(layerA, action)).toBeNull();
    });
});
