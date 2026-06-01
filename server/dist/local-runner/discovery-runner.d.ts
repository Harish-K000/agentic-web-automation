/**
 * Discovery Runner
 *
 * LLM-as-developer flow for an unknown page:
 *   1. Gather structured, redacted evidence (injected).
 *   2. Ask the DeveloperBrain to GENERATE a recipe (not click-by-click).
 *   3. Write generated-recipe.json + plan.md to the workspace.
 *   4. Run the generated recipe deterministically.
 *   5. Verify the run.
 *   6. Save to the RecipeStore ONLY if verification passes.
 *   7. Return a DiscoveryResult.
 *
 * Browser + LLM are injected seams so this is testable with fakes.
 */
import type { Recipe } from "../browser-agent/types.js";
import { RecipeStore } from "../browser-agent/recipes/store.js";
import type { DeveloperBrain, DiscoveryEvidence, DiscoveryResult, RecipeRunResult } from "./recipe-types.js";
import type { Workspace } from "./workspace.js";
export interface DiscoveryRunnerDeps {
    brain: DeveloperBrain;
    /** Build redacted evidence from the live page (injected). */
    gatherEvidence: () => Promise<DiscoveryEvidence>;
    /** Replay the generated recipe deterministically (returns outcome + metrics). */
    replayRecipe: (recipe: Recipe) => Promise<RecipeRunResult>;
    recipeStore?: RecipeStore;
    workspace?: Workspace;
    finalSubmitAllowed?: boolean;
    /** Model name to stamp on the saved recipe (createdByModel). */
    model?: string;
    /** Sink for payload logging (LLM request/response, recipe, verification). */
    onPayload?: (event: Record<string, any>) => void;
    onIssue?: (event: Record<string, any>) => void;
}
export declare function makeDiscoveryRunner(deps: DiscoveryRunnerDeps): () => Promise<DiscoveryResult>;
