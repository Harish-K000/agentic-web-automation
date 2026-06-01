/**
 * Repair Runner
 *
 * LLM-as-developer flow to patch a recipe that failed on ONE widget/field:
 *   1. Build repair evidence (failed recipe + failed field + before/after +
 *      issues + selection-log + negative memory), all redacted.
 *   2. Ask the DeveloperBrain to PATCH only the failed widget's strategy.
 *   3. Write the patched recipe to the workspace.
 *   4. Rerun deterministically.
 *   5. Verify.
 *   6. Save the patched recipe ONLY if verification passes.
 *
 * Browser + LLM are injected seams so this is testable with fakes.
 */
import type { Recipe } from "../browser-agent/types.js";
import { RecipeStore } from "../browser-agent/recipes/store.js";
import type { DeveloperBrain, RepairEvidence, RepairResult, RecipeFailure, RecipeRunResult } from "./recipe-types.js";
import type { Workspace } from "./workspace.js";
export interface RepairRunnerDeps {
    brain: DeveloperBrain;
    /** Build redacted repair evidence for a given failed recipe + failure. */
    gatherEvidence: (recipe: Recipe, failure: RecipeFailure) => Promise<RepairEvidence>;
    /** Replay the patched recipe deterministically (outcome + metrics). */
    replayRecipe: (recipe: Recipe) => Promise<RecipeRunResult>;
    recipeStore?: RecipeStore;
    workspace?: Workspace;
    finalSubmitAllowed?: boolean;
    /** Model name to stamp on the patched recipe (updatedByModel). */
    model?: string;
    onPayload?: (event: Record<string, any>) => void;
    onIssue?: (event: Record<string, any>) => void;
}
export declare function makeRepairRunner(deps: RepairRunnerDeps): (failure: RecipeFailure, recipe: Recipe) => Promise<RepairResult>;
