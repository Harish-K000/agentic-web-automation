/**
 * Explore Runner (Webwright-style scratch exploration, safely bounded)
 *
 * Used ONLY when no trusted recipe/tool matches. It writes scratch probe
 * findings (selectors, network shapes, overlay/shadow/virtual-scroll notes)
 * INSIDE the workspace, asks the developer brain to synthesize a SEMANTIC
 * recipe, replays that recipe deterministically, and saves it only if
 * verification passes.
 *
 * Hard rules (enforced here + by workspace-sandbox):
 *   - Scratch is written only inside the workspace.
 *   - Scratch that tries to read secrets or escape the fs is blocked.
 *   - Model-generated CODE is NEVER executed as the trusted runtime — the
 *     trusted runtime is deterministic recipe replay (replayRecipe).
 *   - Low discovery confidence → structured blocker (no guessing, no loop).
 */

import { join } from "path";
import type { Recipe } from "../browser-agent/types.js";
import type { DeveloperBrain, DiscoveryEvidence, DiscoveryResult, RecipeRunResult } from "./recipe-types.js";
import { RecipeStore } from "../browser-agent/recipes/store.js";
import { verifyRecipeRun } from "./recipe-verifier.js";
import { isPathInsideWorkspace, scanScratchForViolations } from "./workspace-sandbox.js";

export interface ScratchProbe {
  /** File name (relative to workspace/scratch). */
  name: string;
  content: string;
}

export interface ExploreRunnerDeps {
  /** Build redacted page evidence for the brain. */
  gatherEvidence: () => Promise<DiscoveryEvidence>;
  /** Optional probe step producing scratch findings to persist (sandboxed). */
  probe?: () => Promise<ScratchProbe[]>;
  /** Developer brain — generates a SEMANTIC recipe (never executable code). */
  brain: DeveloperBrain;
  /** Deterministic recipe replay (the only trusted runtime). */
  replayRecipe: (recipe: Recipe) => Promise<RecipeRunResult>;
  recipeStore?: RecipeStore;
  /** Absolute workspace dir for sandbox path checks. */
  workspaceDir: string;
  /** Workspace-scoped scratch writer (relative path under workspace). */
  writeScratch?: (relPath: string, content: string) => Promise<void>;
  finalSubmitAllowed?: boolean;
  model?: string;
  /** Minimum discovery confidence to proceed (default 0.4). */
  minConfidence?: number;
  onPayload?: (event: Record<string, any>) => void;
  onIssue?: (event: Record<string, any>) => void;
}

export function makeExploreRunner(deps: ExploreRunnerDeps) {
  const minConfidence = deps.minConfidence ?? 0.4;

  return async function explore(): Promise<DiscoveryResult> {
    // 1. Persist scratch probes — only inside the workspace, only if safe.
    const probes = deps.probe ? await deps.probe() : [];
    for (const p of probes) {
      const rel = join("scratch", p.name);
      const abs = join(deps.workspaceDir, rel);
      if (!isPathInsideWorkspace(deps.workspaceDir, abs)) {
        deps.onIssue?.({ type: "explore_scratch_blocked", reason: "path_outside_workspace", name: p.name });
        continue;
      }
      const violations = scanScratchForViolations(p.content);
      if (violations.length > 0) {
        deps.onIssue?.({ type: "explore_scratch_blocked", reason: "sandbox_violation", violations, name: p.name });
        continue;
      }
      await deps.writeScratch?.(rel, p.content);
      deps.onPayload?.({ type: "explore_scratch_written", name: p.name });
    }

    // 2. Synthesize a SEMANTIC recipe (this is data, never executed as code).
    const evidence = await deps.gatherEvidence();
    let output;
    try {
      output = await deps.brain.discover(evidence);
    } catch (err: any) {
      deps.onIssue?.({ type: "explore_brain_error", message: err?.message });
      return { ok: false, blocker: { errorCode: "DISCOVERY_FAILED", message: `Exploration brain failed: ${err?.message}` } };
    }
    deps.onPayload?.({ type: "explore_recipe_generated", recipeId: output.recipe.id, confidence: output.confidence });

    if (output.confidence < minConfidence) {
      deps.onIssue?.({ type: "explore_low_confidence", confidence: output.confidence });
      return { ok: false, recipe: output.recipe, blocker: { errorCode: "DISCOVERY_FAILED", message: `Exploration confidence too low (${output.confidence}).` } };
    }

    // 3. Replay the synthesized recipe DETERMINISTICALLY (trusted runtime).
    const replay = await deps.replayRecipe(output.recipe);
    const verification = verifyRecipeRun({
      outcome: replay.outcome,
      recipe: output.recipe,
      finalSubmitAllowed: deps.finalSubmitAllowed,
      metrics: replay.metrics,
    });
    deps.onPayload?.({ type: "explore_verification", pass: verification.pass, summary: verification.summary });

    if (!verification.pass) {
      return {
        ok: false,
        recipe: output.recipe,
        outcome: replay.outcome,
        verification,
        blocker: verification.unresolvedBlocker ?? { errorCode: "DISCOVERY_FAILED", message: verification.summary },
      };
    }

    // 4. Save only when verified.
    const saved = deps.recipeStore?.saveVerifiedRecipe(
      output.recipe.platform,
      output.recipe.flow,
      output.recipe.stepFingerprint,
      output.recipe.actions,
      { verificationSummary: verification.summary, confidence: output.confidence, model: deps.model }
    );
    deps.onPayload?.({ type: "explore_recipe_saved", recipeId: output.recipe.id, trusted: true });

    return { ok: true, recipe: saved ?? output.recipe, outcome: replay.outcome, verification };
  };
}
