/**
 * Final-run mapping helpers (pure).
 *
 * Translate recipe-executor payload events into:
 *   - final-run critical points (the only moments a screenshot is captured), and
 *   - a CriticalVerifyInput for the DOM-first critical-point verifier.
 *
 * Kept pure so the live seam (mode-deps) can record critical screenshots and run
 * verifyCriticalPoints without a browser, and so the mapping is unit-tested.
 */
import type { CriticalPoint } from "./final-run.js";
import type { CriticalVerifyInput } from "./critical-point-verifier.js";
import type { RecipeRunResult } from "./recipe-types.js";
/** Accumulated, redaction-free facts about a run's critical milestones. */
export interface CriticalFacts {
    hadUpload: boolean;
    uploadSucceeded: boolean;
    emailRequired: boolean;
    emailSucceeded: boolean;
    hadPrimaryAction: boolean;
    advanced: boolean;
    finalSubmitClicked: boolean;
    finalSubmitBlocked: boolean;
}
export declare function initCriticalFacts(): CriticalFacts;
/**
 * Map an executor payload event to a critical point, or null if the event is
 * not a critical milestone (so no screenshot is taken — cost discipline).
 */
export declare function criticalPointForPayload(event: Record<string, any>): CriticalPoint | null;
/** Fold one payload event into the running critical-facts accumulator. */
export declare function accumulateCriticalFacts(facts: CriticalFacts, event: Record<string, any>): CriticalFacts;
/**
 * Build the CriticalVerifyInput from accumulated facts + the last replay result.
 *
 * - requiredMissing comes from replay metrics (or 1 when blocked without count).
 * - hasValidationErrors is set false only for a clean complete run; otherwise it
 *   is left undefined so the verifier flags it as ambiguous (a single optional
 *   Qwen3-VL check may resolve it — the verifier itself never calls a model).
 */
export declare function buildCriticalVerifyInput(facts: CriticalFacts, runResult: RecipeRunResult | undefined, allowFinalSubmit: boolean): CriticalVerifyInput;
