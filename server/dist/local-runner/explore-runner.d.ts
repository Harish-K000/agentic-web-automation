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
import type { Recipe } from "../browser-agent/types.js";
import type { DeveloperBrain, DiscoveryEvidence, DiscoveryResult, RecipeRunResult } from "./recipe-types.js";
import { RecipeStore } from "../browser-agent/recipes/store.js";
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
export declare function makeExploreRunner(deps: ExploreRunnerDeps): () => Promise<DiscoveryResult>;
