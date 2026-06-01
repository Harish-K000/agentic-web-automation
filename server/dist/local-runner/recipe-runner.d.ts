/**
 * Recipe Runner
 *
 * Thin wrapper that REPLAYS a recipe via the recipe executor (NO LLM, NO full
 * orchestrator re-plan) and records the outcome in the RecipeStore.
 *
 * The actual deterministic replay of Recipe.actions lives in recipe-executor.ts;
 * this module owns the store bookkeeping (success bump / failure de-trust) and
 * surfaces the precise RecipeFailure when a single widget/field fails.
 *
 * `executeRecipe` is injected so this is testable with a fake; production binds
 * it to the recipe-executor bound to the live engine handle.
 */
import type { Recipe } from "../browser-agent/types.js";
import { RecipeStore } from "../browser-agent/recipes/store.js";
import type { RecipeRunResult } from "./recipe-types.js";
export interface RecipeRunnerDeps {
    /** Replay the recipe's semantic actions deterministically. */
    executeRecipe: (recipe: Recipe) => Promise<RecipeRunResult>;
    /** Recipe store for recording success/failure. Optional. */
    recipeStore?: RecipeStore;
    /** Workspace event sink (optional). */
    onEvent?: (event: Record<string, any>) => void;
}
/** Build a runRecipe function bound to the given deps. */
export declare function makeRecipeRunner(deps: RecipeRunnerDeps): (recipe: Recipe) => Promise<RecipeRunResult>;
