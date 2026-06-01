/**
 * Critical-Point Verifier
 *
 * DOM-first "are we actually done?" check before declaring success. Inspired by
 * Webwright's self-reflection gate, but cheap: it uses DOM/runtime evidence and
 * only flags `needsVisionVerification` when the evidence is genuinely ambiguous
 * (the caller may then make ONE Qwen3-VL call). It never calls a model itself.
 */

import type { BlockerInfo } from "../browser-agent/types.js";
import type { VerificationCheck } from "./recipe-types.js";

export interface CriticalVerifyInput {
  /** Final-snapshot signals (DOM-derived). */
  finalLayer: { requiredMissing: number; hasValidationErrors?: boolean };
  /** Did the flow include a file upload, and did it succeed? */
  hadUpload: boolean;
  resumePathExists?: boolean;
  uploadSucceeded?: boolean;
  /** Did the flow include an emailed code/link step, and did it succeed? */
  emailRequired: boolean;
  emailSucceeded?: boolean;
  /** Final-submit safety. */
  finalSubmitClicked: boolean;
  allowFinalSubmit: boolean;
  /** Did a primary action run, and did the page verifiably advance? */
  hadPrimaryAction: boolean;
  advancedAfterPrimaryAction: boolean;
  /** Any unresolved blocker carried from replay. */
  unresolvedBlocker?: BlockerInfo;
}

export interface CriticalVerifyReport {
  pass: boolean;
  checks: VerificationCheck[];
  /** True when DOM evidence is ambiguous → caller may do ONE vision check. */
  needsVisionVerification: boolean;
  ambiguousReasons: string[];
  summary: string;
}

export function verifyCriticalPoints(input: CriticalVerifyInput): CriticalVerifyReport {
  const checks: VerificationCheck[] = [];
  const ambiguous: string[] = [];

  // 1. Required fields filled, OR intentionally stopped on a blocker.
  const requiredOk = input.finalLayer.requiredMissing === 0 || !!input.unresolvedBlocker;
  checks.push({ name: "required_fields_filled_or_blocked", pass: requiredOk, detail: `requiredMissing=${input.finalLayer.requiredMissing}` });

  // 2. Resume/upload: only relevant when the flow had an upload.
  if (input.hadUpload) {
    const uploadOk = input.resumePathExists === true && input.uploadSucceeded === true;
    checks.push({ name: "resume_uploaded", pass: uploadOk, detail: `resumePathExists=${input.resumePathExists} uploadSucceeded=${input.uploadSucceeded}` });
  }

  // 3. Email verification: only when the flow required it.
  if (input.emailRequired) {
    const emailOk = input.emailSucceeded === true;
    checks.push({ name: "email_verified", pass: emailOk, detail: `emailSucceeded=${input.emailSucceeded}` });
  }

  // 4. No blocking validation errors. Undefined → ambiguous (vision may help).
  if (input.finalLayer.hasValidationErrors === undefined) {
    ambiguous.push("validation_errors_unknown");
    checks.push({ name: "no_validation_errors", pass: false, detail: "unknown (DOM did not report validation state)" });
  } else {
    checks.push({ name: "no_validation_errors", pass: input.finalLayer.hasValidationErrors === false, detail: `hasValidationErrors=${input.finalLayer.hasValidationErrors}` });
  }

  // 5. Final submit not clicked unless explicitly allowed.
  const submitOk = !input.finalSubmitClicked || input.allowFinalSubmit;
  checks.push({ name: "final_submit_gate", pass: submitOk, detail: `clicked=${input.finalSubmitClicked} allowed=${input.allowFinalSubmit}` });

  // 6. Page advanced after a primary action (when one ran).
  if (input.hadPrimaryAction) {
    checks.push({ name: "advanced_after_primary", pass: input.advancedAfterPrimaryAction, detail: `advanced=${input.advancedAfterPrimaryAction}` });
  }

  const needsVisionVerification = ambiguous.length > 0;
  const failed = checks.filter((c) => !c.pass);
  // Pass only when every determinable check passes AND nothing is ambiguous.
  const pass = failed.length === 0 && !needsVisionVerification;

  return {
    pass,
    checks,
    needsVisionVerification,
    ambiguousReasons: ambiguous,
    summary: pass
      ? "all critical points verified (DOM)"
      : needsVisionVerification
        ? `ambiguous DOM evidence: ${ambiguous.join(", ")} (vision check may resolve)`
        : `failed: ${failed.map((c) => c.name).join(", ")}`,
  };
}
