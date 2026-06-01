/**
 * Recipe Verifier
 *
 * Turns a recipe-run outcome into a VerificationReport and decides whether the
 * recipe may be trusted for future local use.
 *
 * A recipe is trusted only if:
 *   - the run completed (or blocked only on an allowed final-submit gate), AND
 *   - no final submit was clicked without permission, AND
 *   - there is no unresolved (non-final-submit) blocker, AND
 *   - (successCount >= 2) OR verification explicitly marks it trusted-for-local.
 */
import type { Recipe } from "../browser-agent/types.js";
import type { TaskOutcome } from "../browser-agent/runtime.js";
import type { VerificationReport, ReplayMetrics } from "./recipe-types.js";
export interface VerifyInput {
    outcome: TaskOutcome;
    recipe?: Recipe;
    /** Did the run click a final submit? (Orchestrator blocks this by default.) */
    finalSubmitClicked?: boolean;
    /** Was final submit explicitly permitted for this run? */
    finalSubmitAllowed?: boolean;
    /** Replay diagnostics from the executor — required to trust a replay. */
    metrics?: ReplayMetrics;
}
/**
 * Build a VerificationReport from a run outcome. Pure — no I/O.
 */
export declare function verifyRecipeRun(input: VerifyInput): VerificationReport;
/** Convenience predicate matching the spec's trust criteria. */
export declare function isRecipeTrusted(recipe: Recipe | null | undefined): boolean;
