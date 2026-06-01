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
import type {
  DeveloperBrain,
  DiscoveryEvidence,
  DiscoveryResult,
  RecipeRunResult,
} from "./recipe-types.js";
import { verifyRecipeRun } from "./recipe-verifier.js";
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

export function makeDiscoveryRunner(deps: DiscoveryRunnerDeps) {
  return async function discover(): Promise<DiscoveryResult> {
    const evidence = await deps.gatherEvidence();
    await deps.workspace?.appendObservation({ phase: "discovery_evidence", url: evidence.url, fields: evidence.visibleFields.length });

    let output;
    try {
      output = await deps.brain.discover(evidence);
    } catch (err: any) {
      deps.onIssue?.({ type: "discovery_brain_error", message: err?.message });
      return { ok: false, blocker: { errorCode: "DISCOVERY_FAILED", message: `Developer brain failed: ${err?.message}` } };
    }

    deps.onPayload?.({ type: "discovery_recipe_generated", recipeId: output.recipe.id, confidence: output.confidence, notes: output.notes });
    await deps.workspace?.writeGeneratedRecipe(output.recipe);
    if (output.generatedAdapter) {
      // Generated adapter is ADVISORY ONLY — we execute the JSON recipe, never
      // the model-generated TypeScript. Saved purely as a debug artifact.
      await deps.workspace?.writeGeneratedAdapter(output.generatedAdapter);
      deps.onPayload?.({ type: "discovery_adapter", adapterExecution: "disabled_json_recipe_only" });
    }
    await deps.workspace?.writePlan(buildPlanMd(output.recipe, output));

    // Confidence gate — too-low confidence is a structured blocker, not a guess.
    if (output.confidence < 0.4) {
      const blocker = { errorCode: "DISCOVERY_FAILED" as const, message: `Discovery confidence too low (${output.confidence}).` };
      deps.onIssue?.({ type: "discovery_low_confidence", confidence: output.confidence });
      return { ok: false, recipe: output.recipe, blocker };
    }

    // Replay the generated recipe deterministically (outcome + metrics).
    const replay = await deps.replayRecipe(output.recipe);
    const outcome = replay.outcome;
    const verification = verifyRecipeRun({
      outcome,
      recipe: output.recipe,
      finalSubmitAllowed: deps.finalSubmitAllowed,
      metrics: replay.metrics,
    });
    await deps.workspace?.writeVerification(verification);
    deps.onPayload?.({ type: "discovery_verification", pass: verification.pass, summary: verification.summary });

    if (!verification.pass) {
      deps.onIssue?.({ type: "discovery_verification_failed", summary: verification.summary, blocker: verification.unresolvedBlocker?.errorCode });
      return {
        ok: false,
        recipe: output.recipe,
        outcome,
        verification,
        blocker: verification.unresolvedBlocker ?? { errorCode: "DISCOVERY_FAILED", message: verification.summary },
      };
    }

    // Save as TRUSTED only when verification passes. trustedForLocalUse lets
    // the very next --mode auto run replay this recipe (successCount 1) without
    // another discovery LLM call.
    const saved = deps.recipeStore?.saveVerifiedRecipe(
      output.recipe.platform,
      output.recipe.flow,
      output.recipe.stepFingerprint,
      output.recipe.actions,
      {
        verificationSummary: verification.summary,
        confidence: output.confidence,
        model: deps.model,
      }
    );
    deps.onPayload?.({ type: "discovery_recipe_saved", recipeId: output.recipe.id, trusted: true });

    return { ok: true, recipe: saved ?? output.recipe, outcome, verification };
  };
}

function buildPlanMd(recipe: Recipe, output: { confidence: number; notes?: string; fieldIntents?: any[] }): string {
  const lines = [
    `# Discovery Plan — ${recipe.platform} / ${recipe.flow}`,
    "",
    `- Recipe id: \`${recipe.id}\``,
    `- Step fingerprint: \`${recipe.stepFingerprint}\``,
    `- Confidence: ${output.confidence}`,
    output.notes ? `- Notes: ${output.notes}` : "",
    "",
    "## Field intents",
    ...(output.fieldIntents ?? []).map((fi: any) => `- ${fi.label} → ${fi.intent} (${fi.widgetType})`),
    "",
    "## Actions",
    ...recipe.actions.map((a, i) => `${i + 1}. ${a.type}${a.fieldIntent ? ` [${a.fieldIntent}]` : ""}${a.searchText ? ` search="${a.searchText}"` : ""}`),
  ];
  return lines.filter(Boolean).join("\n");
}
