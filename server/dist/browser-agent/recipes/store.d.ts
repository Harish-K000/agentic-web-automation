/**
 * Recipe Store (Webwright-style reusable scripts)
 *
 * A recipe is a reusable, parameterized sequence of SEMANTIC actions keyed by
 * (platform, flow, stepFingerprint) — NOT by exact URL or DOM refs.  The
 * orchestrator:
 *
 *   1. On entering a page, computes a stepFingerprint from the normalized set
 *      of required-field intents + widget types.
 *   2. Looks up a recipe. If a verified recipe (successCount ≥ 2) exists, it
 *      replays the recipe's semantic actions deterministically.
 *   3. If the recipe fails mid-way, it repairs using fresh perception +
 *      semantic planning, then saves the updated recipe.
 *   4. On a fully-successful fresh run, it saves the action sequence as a new
 *      recipe.
 *
 * Recipes store fieldIntent (e.g. "phoneCountryCode") + value-source, never
 * refs/coordinates/URLs. Good recipes: phone-code selector, education search
 * prompt, start-application modal, save-and-continue. Bad recipes: exact URL
 * scripts, ref scripts, coordinate scripts.
 *
 * Persistence is filesystem-backed (one JSON file per platform) with graceful
 * degradation when no directory is available (in-memory only).
 */
import type { Recipe, RecipeAction, Platform, SemanticAction } from "../types.js";
export declare class RecipeStore {
    private memory;
    private dir;
    constructor(dir?: string);
    /**
     * Compute a stable step fingerprint from the normalized required-field
     * intents + widget types.  Order-independent so DOM reordering doesn't churn
     * the key.
     */
    static computeStepFingerprint(intents: string[], widgetTypes: string[]): string;
    getRecipe(platform: Platform, flow: string, stepFingerprint: string): Recipe | null;
    /** All recipes currently known (in-memory + loaded). For the tool catalog. */
    allRecipes(): Recipe[];
    /**
     * Returns a recipe trusted for local reuse. A recipe is trusted when EITHER:
     *   - it was explicitly marked trustedForLocalUse by a passing verification
     *     run AND failures have not started to dominate (failCount <= successCount), OR
     *   - it has accumulated successCount >= 2 with successCount > failCount.
     *
     * The explicit-trust branch lets a freshly DISCOVERED + verified recipe be
     * reused on the very next run (successCount 1) instead of re-running discovery.
     */
    getVerifiedRecipe(platform: Platform, flow: string, stepFingerprint: string): Recipe | null;
    /** Save (or update) a recipe after a successful run. */
    saveRecipe(platform: Platform, flow: string, stepFingerprint: string, actions: RecipeAction[]): void;
    /**
     * Save (or update) a recipe that PASSED a verification run, marking it
     * trusted for local reuse. Verified saves clear the failure count and stamp
     * verification metadata so the next run can replay without an LLM call.
     */
    saveVerifiedRecipe(platform: Platform, flow: string, stepFingerprint: string, actions: RecipeAction[], meta?: {
        verificationSummary?: string;
        confidence?: number;
        model?: string;
        /** True when this is a repair (sets updatedByModel instead of createdByModel). */
        isRepair?: boolean;
    }): Recipe;
    /**
     * Record a recipe failure (de-prioritizes it for future replay). When
     * failures begin to dominate (failCount > successCount), the recipe is
     * de-trusted so getVerifiedRecipe stops returning it and the next run
     * re-discovers/repairs.
     */
    recordFailure(platform: Platform, flow: string, stepFingerprint: string): void;
    /** Convert a sequence of semantic actions into recipe actions (strip refs). */
    static toRecipeActions(actions: Array<{
        action: SemanticAction;
        fieldIntent?: string;
    }>): RecipeAction[];
    private load;
    private persist;
}
