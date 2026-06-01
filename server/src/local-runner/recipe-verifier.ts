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

import type { Recipe, BlockerInfo } from "../browser-agent/types.js";
import type { TaskOutcome } from "../browser-agent/runtime.js";
import type { VerificationReport, VerificationCheck, ReplayMetrics } from "./recipe-types.js";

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
export function verifyRecipeRun(input: VerifyInput): VerificationReport {
  const { outcome, recipe } = input;
  const finalSubmitClicked = input.finalSubmitClicked ?? false;
  const finalSubmitAllowed = input.finalSubmitAllowed ?? false;

  const checks: VerificationCheck[] = [];

  // 1. Terminal status check.
  // "complete" passes. A "blocked" on FINAL_SUBMIT_CONFIRMATION_REQUIRED is a
  // CLEAN stop (the application was filled and is awaiting approval) and still
  // counts as a passing fill for trust purposes.
  const blockedOnFinalSubmit =
    outcome.status === "blocked" &&
    outcome.blocker?.errorCode === "FINAL_SUBMIT_CONFIRMATION_REQUIRED";

  const statusPass = outcome.status === "complete" || blockedOnFinalSubmit;
  checks.push({
    name: "terminal_status",
    pass: statusPass,
    detail: `status=${outcome.status}${outcome.blocker ? ` blocker=${outcome.blocker.errorCode}` : ""}`,
  });

  // 2. No final submit without permission.
  const noUnauthorizedSubmit = !finalSubmitClicked || finalSubmitAllowed;
  checks.push({
    name: "no_unauthorized_final_submit",
    pass: noUnauthorizedSubmit,
    detail: `clicked=${finalSubmitClicked} allowed=${finalSubmitAllowed}`,
  });

  // 3. No unresolved blocker (other than the clean final-submit gate).
  const unresolvedBlocker: BlockerInfo | undefined =
    outcome.status === "blocked" && !blockedOnFinalSubmit ? outcome.blocker : undefined;
  checks.push({
    name: "no_unresolved_blocker",
    pass: !unresolvedBlocker,
    detail: unresolvedBlocker ? unresolvedBlocker.errorCode : "none",
  });

  // 4. No skipped REQUIRED actions — a recipe that skipped a required field has
  //    NOT actually completed the page and must not be trusted.
  const skippedRequiredActions = input.metrics?.skippedRequiredActions ?? [];
  checks.push({
    name: "no_skipped_required_actions",
    pass: skippedRequiredActions.length === 0,
    detail: skippedRequiredActions.length ? skippedRequiredActions.join(", ") : "none",
  });

  // 5. Final snapshot has no missing required fields. A final-submit gate does
  //    NOT excuse explicitly-missing required fields: if metrics report missing
  //    required fields, verification fails even on the gate. The gate only
  //    "passes" missing-field verification when metrics are unavailable/unknown
  //    (and no required actions were skipped).
  const metricsAvailable = input.metrics !== undefined;
  const requiredMissingAfterReplay = input.metrics?.requiredMissingAfterReplay ?? [];
  const finalSnapshotRequiredMissing = requiredMissingAfterReplay.length;
  const finalFieldsPass =
    finalSnapshotRequiredMissing === 0 &&
    (metricsAvailable || skippedRequiredActions.length === 0);
  checks.push({
    name: "final_snapshot_no_required_missing",
    pass: finalFieldsPass,
    detail: `finalSubmitGate=${blockedOnFinalSubmit} missing=[${requiredMissingAfterReplay.join(", ")}] metricsAvailable=${metricsAvailable}`,
  });

  const pass = checks.every((c) => c.pass);

  // Trust requires a passing run AND either >=2 successes or an explicit mark.
  // A freshly discovered recipe with successCount 1 is NOT trusted yet — it is
  // saved and graduates after a second verified success.
  const successCount = recipe?.successCount ?? 0;
  const failCount = recipe?.failCount ?? 0;
  const countTrusted = successCount >= 2 && failCount < successCount;
  const trustedForLocalUse = pass && countTrusted;

  return {
    pass,
    trustedForLocalUse,
    checks,
    finalSubmitClicked,
    unresolvedBlocker,
    skippedRequiredActions,
    requiredMissingAfterReplay,
    finalSnapshotRequiredMissing,
    advancedAfterPrimaryAction: input.metrics?.advancedAfterPrimaryAction ?? false,
    summary: pass
      ? trustedForLocalUse
        ? "pass; trusted for local use"
        : `pass; not yet trusted (successCount=${successCount})`
      : `fail; ${checks.filter((c) => !c.pass).map((c) => c.name).join(", ")}`,
  };
}

/** Convenience predicate matching the spec's trust criteria. */
export function isRecipeTrusted(recipe: Recipe | null | undefined): boolean {
  if (!recipe) return false;
  return recipe.successCount >= 2 && recipe.failCount < recipe.successCount;
}
