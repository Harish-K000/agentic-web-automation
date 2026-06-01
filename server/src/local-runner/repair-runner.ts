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
import type {
  DeveloperBrain,
  RepairEvidence,
  RepairResult,
  RecipeFailure,
  RecipeRunResult,
} from "./recipe-types.js";
import { verifyRecipeRun } from "./recipe-verifier.js";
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

export function makeRepairRunner(deps: RepairRunnerDeps) {
  return async function repair(failure: RecipeFailure, recipe: Recipe): Promise<RepairResult> {
    const evidence = await deps.gatherEvidence(recipe, failure);

    let output;
    try {
      output = await deps.brain.repair(evidence);
    } catch (err: any) {
      deps.onIssue?.({ type: "repair_brain_error", message: err?.message, field: failure.fieldLabel });
      return { ok: false, blocker: { errorCode: "REPAIR_FAILED", message: `Developer brain failed: ${err?.message}` } };
    }

    deps.onPayload?.({
      type: "repair_recipe_patched",
      recipeId: output.recipe.id,
      patchedField: output.patchedField,
      explanation: output.explanation,
      confidence: output.confidence,
    });
    await deps.workspace?.writeGeneratedRecipe(output.recipe);
    if (output.generatedAdapter) {
      // Advisory only — JSON recipe is what executes.
      await deps.workspace?.writeGeneratedAdapter(output.generatedAdapter);
      deps.onPayload?.({ type: "repair_adapter", adapterExecution: "disabled_json_recipe_only" });
    }

    // Re-run the patched recipe (outcome + metrics).
    const replay = await deps.replayRecipe(output.recipe);
    const outcome = replay.outcome;
    const verification = verifyRecipeRun({
      outcome,
      recipe: output.recipe,
      finalSubmitAllowed: deps.finalSubmitAllowed,
      metrics: replay.metrics,
    });
    await deps.workspace?.writeVerification(verification);
    deps.onPayload?.({ type: "repair_verification", pass: verification.pass, summary: verification.summary });

    if (!verification.pass) {
      deps.onIssue?.({ type: "repair_verification_failed", summary: verification.summary });
      return {
        ok: false,
        recipe: output.recipe,
        outcome,
        verification,
        explanation: output.explanation,
        blocker: verification.unresolvedBlocker ?? { errorCode: "REPAIR_FAILED", message: verification.summary },
      };
    }

    // A verified patch is saved as TRUSTED, stamping updatedByModel and
    // clearing the accumulated failure count.
    const saved = deps.recipeStore?.saveVerifiedRecipe(
      output.recipe.platform,
      output.recipe.flow,
      output.recipe.stepFingerprint,
      output.recipe.actions,
      {
        verificationSummary: verification.summary,
        confidence: output.confidence,
        model: deps.model,
        isRepair: true,
      }
    );
    deps.onPayload?.({ type: "repair_recipe_saved", recipeId: output.recipe.id, trusted: true });

    return { ok: true, recipe: saved ?? output.recipe, outcome, verification, explanation: output.explanation };
  };
}
