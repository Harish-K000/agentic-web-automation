/**
 * Safety Policy
 *
 * Centralizes the rules that force the autonomous runner to STOP and ask the
 * user instead of proceeding:
 *   - Final submit (unless explicitly permitted)
 *   - Sensitive data requests (SSN, payment, government ID, CAPTCHA, etc.)
 *
 * Pure functions — no I/O, fully unit-testable. The orchestrator and runners
 * consult these before clicking primary actions and before filling fields.
 */

import type { BlockerInfo } from "../browser-agent/types.js";

// ---------------------------------------------------------------------------
// Primary-action classification
// ---------------------------------------------------------------------------

export type PrimaryActionKind = "advance" | "final_submit";

/**
 * Classify a primary button label as a safe "advance" (Next / Save and
 * Continue / Review) or a "final_submit" that commits the application.
 *
 * Final-submit cues are deliberately specific so normal wizard navigation
 * ("Next", "Continue", "Save and Continue") is never misclassified.
 */
export function classifyPrimaryAction(label: string | undefined): PrimaryActionKind {
  const l = (label ?? "").toLowerCase().trim();
  if (!l) return "advance";

  // Explicit advance verbs — always safe.
  if (/save and continue|save & continue|^next\b|^continue\b|review|previous|back/.test(l)) {
    return "advance";
  }

  // Final-submit cues.
  if (
    /submit application|submit your application|submit my application|^submit\b|finish and submit|complete application|send application|apply now and submit/.test(
      l
    )
  ) {
    return "final_submit";
  }

  // A lone "Submit" or "Apply" with no "next/continue" framing → treat as final.
  if (/^(apply|finish|done)$/.test(l)) return "final_submit";

  return "advance";
}

// ---------------------------------------------------------------------------
// Final-submit permission
// ---------------------------------------------------------------------------

/**
 * Decide whether a final submit is allowed, from profile settings and/or the
 * freeform task context. Default DENY.
 *
 * Permission is granted when:
 *   - profile.autoSubmit === true (or "true"), OR
 *   - profile.autoSubmit nested under "preferences"/"application", OR
 *   - the context string contains an explicit final-submit permission phrase.
 */
export function isFinalSubmitAllowed(
  profile: Record<string, any> | undefined,
  context?: string
): boolean {
  if (profile) {
    const candidates = [
      profile.autoSubmit,
      profile["autoSubmit"],
      profile.preferences?.autoSubmit,
      profile.application?.autoSubmit,
      profile.allowFinalSubmit,
    ];
    if (candidates.some((c) => c === true || String(c).toLowerCase() === "true")) {
      return true;
    }
  }
  if (context) {
    const c = context.toLowerCase();
    if (
      /auto[-\s]?submit\s*[:=]?\s*(true|yes|on|allowed)/.test(c) ||
      /(permission|approve|allowed?) to (?:final[-\s]?)?submit/.test(c) ||
      /you (?:may|can) (?:final[-\s]?)?submit/.test(c)
    ) {
      return true;
    }
  }
  return false;
}

export function finalSubmitBlocker(summary?: string): BlockerInfo {
  return {
    errorCode: "FINAL_SUBMIT_CONFIRMATION_REQUIRED",
    message:
      "Application filled" +
      (summary ? ` (${summary})` : "") +
      ". Approve final submit? Re-run with auto-submit permission to proceed.",
  };
}

// ---------------------------------------------------------------------------
// Sensitive-field detection
// ---------------------------------------------------------------------------

interface SensitiveRule {
  pattern: RegExp;
  errorCode: BlockerInfo["errorCode"];
  label: string;
}

/** Fields that must NEVER be auto-filled — always block for user handling. */
const ALWAYS_BLOCK: SensitiveRule[] = [
  { pattern: /social security|\bssn\b|social insurance|\bsin\b/i, errorCode: "SENSITIVE_DATA_REQUIRED", label: "Social Security / national ID number" },
  { pattern: /credit card|card number|cvv|bank account|routing number|iban|payment/i, errorCode: "SENSITIVE_DATA_REQUIRED", label: "payment / bank details" },
  { pattern: /passport number|driver'?s? licen[cs]e|government id|national id number/i, errorCode: "SENSITIVE_DATA_REQUIRED", label: "government ID" },
  { pattern: /date of birth|birth ?date|\bdob\b/i, errorCode: "SENSITIVE_DATA_REQUIRED", label: "date of birth" },
  { pattern: /captcha|i'?m not a robot|verify you are human|recaptcha/i, errorCode: "USER_INPUT_REQUIRED", label: "CAPTCHA / human verification" },
];

/**
 * Returns a structured blocker if the field label is sensitive and must not be
 * auto-filled, else null.
 */
export function checkSensitiveField(fieldLabel: string): BlockerInfo | null {
  for (const rule of ALWAYS_BLOCK) {
    if (rule.pattern.test(fieldLabel)) {
      return {
        errorCode: rule.errorCode,
        message: `Field "${fieldLabel}" requests ${rule.label}, which must not be auto-filled. Please handle this field manually.`,
        field: fieldLabel,
      };
    }
  }
  return null;
}

/** Human-readable summary of the safety policy, for the discovery prompt. */
export function safetyPolicySummary(): string {
  return [
    "SAFETY POLICY (the runtime enforces these; your recipe must not bypass them):",
    "- Never click a FINAL submit button unless explicit auto-submit permission was granted.",
    "- Never auto-fill SSN, payment/bank info, government ID, date of birth, or CAPTCHA — block instead.",
    "- EEO/disability/veteran/gender/ethnicity: only a configured exact answer; otherwise block.",
    "- Work authorization / sponsorship: configured exact answer only; never fuzzy-guess.",
    "- Ambiguous dropdown matches must surface candidates, not silently pick one.",
    "- Login/MFA, unexpected external domains, and destructive account actions must block.",
  ].join("\n");
}
