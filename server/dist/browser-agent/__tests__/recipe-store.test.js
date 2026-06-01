import { describe, it, expect } from "vitest";
import { RecipeStore } from "../recipes/store.js";
describe("recipe store (Webwright-style, platform/fingerprint-keyed)", () => {
    it("computes an order-independent step fingerprint", () => {
        const a = RecipeStore.computeStepFingerprint(["firstName", "lastName", "city"], ["text", "text", "text"]);
        const b = RecipeStore.computeStepFingerprint(["city", "firstName", "lastName"], ["text", "text", "text"]);
        expect(a).toBe(b); // reordering fields must not change the key
    });
    it("does not key on URL or refs — different jobs share a recipe", () => {
        const store = new RecipeStore(); // memory-only
        const fp = RecipeStore.computeStepFingerprint(["firstName", "lastName", "phoneCountryCode", "phoneNumber", "city"], ["text", "text", "workday_multiselect", "text", "text"]);
        store.saveRecipe("workday", "application", fp, [
            { type: "FillField", fieldIntent: "firstName" },
            { type: "FillField", fieldIntent: "lastName" },
            { type: "SelectOption", fieldIntent: "phoneCountryCode" },
        ]);
        // A different company/job with the SAME field shape resolves to the recipe
        const r = store.getRecipe("workday", "application", fp);
        expect(r).not.toBeNull();
        expect(r.actions.length).toBe(3);
        // recipe stores intents, never refs/URLs
        expect(r.actions[0]).not.toHaveProperty("ref");
        expect(r.actions[0].fieldIntent).toBe("firstName");
    });
    it("requires successCount >= 2 before a recipe is verified for replay", () => {
        const store = new RecipeStore();
        const fp = "fp1";
        store.saveRecipe("workday", "application", fp, [{ type: "FillField", fieldIntent: "city" }]);
        expect(store.getVerifiedRecipe("workday", "application", fp)).toBeNull(); // only 1 success
        store.saveRecipe("workday", "application", fp, [{ type: "FillField", fieldIntent: "city" }]);
        expect(store.getVerifiedRecipe("workday", "application", fp)).not.toBeNull(); // 2 successes
    });
    it("de-prioritizes recipes with more failures than successes", () => {
        const store = new RecipeStore();
        const fp = "fp2";
        store.saveRecipe("workday", "application", fp, []);
        store.saveRecipe("workday", "application", fp, []); // 2 successes
        store.recordFailure("workday", "application", fp);
        store.recordFailure("workday", "application", fp);
        store.recordFailure("workday", "application", fp); // 3 failures > 2 successes
        expect(store.getVerifiedRecipe("workday", "application", fp)).toBeNull();
    });
});
