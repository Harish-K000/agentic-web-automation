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

export function initCriticalFacts(): CriticalFacts {
  return {
    hadUpload: false,
    uploadSucceeded: false,
    emailRequired: false,
    emailSucceeded: false,
    hadPrimaryAction: false,
    advanced: false,
    finalSubmitClicked: false,
    finalSubmitBlocked: false,
  };
}

/**
 * Map an executor payload event to a critical point, or null if the event is
 * not a critical milestone (so no screenshot is taken — cost discipline).
 */
export function criticalPointForPayload(event: Record<string, any>): CriticalPoint | null {
  switch (event?.type) {
    case "recipe_upload":
      return event.ok ? "file_upload_completed" : "failure_or_repair";
    case "recipe_email_verification":
      return event.ok ? "email_verification_completed" : "failure_or_repair";
    case "recipe_primary_action":
      return event.advanced ? "page_transition_completed" : null;
    case "recipe_final_submit_blocked":
      return "final_pre_submit_review";
    case "recipe_run_failure":
      return "failure_or_repair";
    default:
      return null;
  }
}

/** Fold one payload event into the running critical-facts accumulator. */
export function accumulateCriticalFacts(facts: CriticalFacts, event: Record<string, any>): CriticalFacts {
  const f = { ...facts };
  switch (event?.type) {
    case "recipe_upload":
      f.hadUpload = true;
      if (event.ok) f.uploadSucceeded = true;
      break;
    case "recipe_email_verification":
      f.emailRequired = true;
      if (event.ok) f.emailSucceeded = true;
      break;
    case "recipe_primary_action":
      f.hadPrimaryAction = true;
      if (event.advanced) f.advanced = true;
      break;
    case "recipe_final_submit_blocked":
      f.finalSubmitBlocked = true;
      break;
  }
  return f;
}

/**
 * Build the CriticalVerifyInput from accumulated facts + the last replay result.
 *
 * - requiredMissing comes from replay metrics (or 1 when blocked without count).
 * - hasValidationErrors is set false only for a clean complete run; otherwise it
 *   is left undefined so the verifier flags it as ambiguous (a single optional
 *   Qwen3-VL check may resolve it — the verifier itself never calls a model).
 */
export function buildCriticalVerifyInput(
  facts: CriticalFacts,
  runResult: RecipeRunResult | undefined,
  allowFinalSubmit: boolean
): CriticalVerifyInput {
  const blocker = runResult?.failure?.blocker ?? runResult?.outcome?.blocker;
  const requiredMissing =
    runResult?.metrics?.requiredMissingAfterReplay?.length ?? (blocker ? 1 : 0);
  const complete = runResult?.outcome?.status === "complete";

  return {
    finalLayer: {
      requiredMissing,
      hasValidationErrors: complete && !blocker ? false : undefined,
    },
    hadUpload: facts.hadUpload,
    resumePathExists: facts.hadUpload ? facts.uploadSucceeded : undefined,
    uploadSucceeded: facts.uploadSucceeded,
    emailRequired: facts.emailRequired,
    emailSucceeded: facts.emailSucceeded,
    finalSubmitClicked: facts.finalSubmitClicked,
    allowFinalSubmit,
    hadPrimaryAction: facts.hadPrimaryAction,
    advancedAfterPrimaryAction: runResult?.metrics?.advancedAfterPrimaryAction ?? facts.advanced,
    unresolvedBlocker: blocker,
  };
}
