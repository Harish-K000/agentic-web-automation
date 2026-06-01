import { describe, it, expect } from "vitest";
import { RecipeStore } from "../recipes/store.js";
/**
 * Acceptance: two DIFFERENT Workday job URLs (different company/job) that
 * present the SAME field shape must resolve to and reuse the SAME recipe.
 * Recipes are keyed by platform + flow + field/widget fingerprint — never the
 * exact URL, refs, coordinates, or one-time DOM ids.
 */
describe("recipe reuse across different job URLs", () => {
    // Simulate the "My Information" Workday step field shape.
    const intents = ["firstName", "lastName", "phoneCountryCode", "phoneNumber", "city", "howDidYouHear"];
    const widgets = ["text", "text", "workday_multiselect", "text", "text", "workday_multiselect"];
    function fingerprintForUrl(_url) {
        // The fingerprint is derived ONLY from field intents + widget types — the
        // URL is intentionally ignored.
        return RecipeStore.computeStepFingerprint(intents, widgets);
    }
    it("nvidia and salesforce Workday steps with the same field shape share one recipe", () => {
        const store = new RecipeStore(); // memory-only
        const urlA = "https://nvidia.wd5.myworkdayjobs.com/en-US/NVIDIA/job/JR-1/apply/applyManually";
        const urlB = "https://salesforce.wd1.myworkdayjobs.com/en-US/External/job/JR-99/apply/applyManually";
        const fpA = fingerprintForUrl(urlA);
        const fpB = fingerprintForUrl(urlB);
        expect(fpA).toBe(fpB); // same field shape → same fingerprint
        // Learn the recipe on company A.
        store.saveRecipe("workday", "application", fpA, [
            { type: "FillField", fieldIntent: "firstName" },
            { type: "FillField", fieldIntent: "lastName" },
            { type: "SelectOption", fieldIntent: "phoneCountryCode" },
            { type: "FillField", fieldIntent: "phoneNumber" },
            { type: "FillField", fieldIntent: "city" },
            { type: "SelectOption", fieldIntent: "howDidYouHear" },
        ]);
        // Second success → verified.
        store.saveRecipe("workday", "application", fpA, store.getRecipe("workday", "application", fpA).actions);
        // Company B (different URL) resolves the SAME verified recipe.
        const reused = store.getVerifiedRecipe("workday", "application", fpB);
        expect(reused).not.toBeNull();
        expect(reused.actions.map((a) => a.fieldIntent)).toEqual([
            "firstName", "lastName", "phoneCountryCode", "phoneNumber", "city", "howDidYouHear",
        ]);
        // Recipe stores intents only — never URLs/refs/coordinates.
        const serialized = JSON.stringify(reused);
        expect(serialized).not.toContain("myworkdayjobs.com");
        expect(serialized).not.toContain("data-hanzi-id");
        expect(serialized).not.toMatch(/coordinate|\bref\b/);
    });
});
