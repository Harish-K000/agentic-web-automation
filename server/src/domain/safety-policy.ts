/**
 * domain/safety-policy.ts — centralizes stop rules.
 *
 * Ported from local-runner/safety-policy.ts. No I/O. Pure functions.
 * Every call that could click a final-submit button or fill a sensitive field
 * must pass through these gates before acting.
 */

import type { BlockerInfo } from "../agent/types.js";

export type PrimaryActionKind = "advance" | "final_submit";

export function classifyPrimaryAction(label: string | undefined): PrimaryActionKind {
  const l = (label ?? "").toLowerCase().trim();
  if (!l) return "advance";
  if (/save and continue|save & continue|^next\b|^continue\b|review|previous|back|^sign in\b|^log in\b|^login\b|^signin\b/.test(l)) {
    return "advance";
  }
  if (/submit application|submit your application|submit my application|^submit\b|finish and submit|complete application|send application|apply now and submit/.test(l)) {
    return "final_submit";
  }
  // NOTE: a bare "Apply" is the OPENING action on most ATSs (Lever/Greenhouse/
  // Ashby) — it reveals the form, it does not submit. Do not gate it here.
  if (/^(finish|done)$/.test(l)) return "final_submit";
  return "advance";
}

export function isFinalSubmitAllowed(
  profile: Record<string, unknown> | undefined,
  context?: string,
): boolean {
  if (profile) {
    const candidates = [
      profile["autoSubmit"],
      (profile["preferences"] as any)?.autoSubmit,
      (profile["application"] as any)?.autoSubmit,
      profile["allowFinalSubmit"],
    ];
    if (candidates.some((c) => c === true || String(c).toLowerCase() === "true")) return true;
  }
  if (context) {
    const c = context.toLowerCase();
    if (
      /auto[-\s]?submit\s*[:=]?\s*(true|yes|on|allowed)/.test(c) ||
      /(permission|approve|allowed?) to (?:final[-\s]?)?submit/.test(c) ||
      /you (?:may|can) (?:final[-\s]?)?submit/.test(c)
    ) return true;
  }
  return false;
}

export function finalSubmitBlocker(summary?: string): BlockerInfo {
  return {
    errorCode: "FINAL_SUBMIT_CONFIRMATION_REQUIRED",
    message:
      "Application filled" +
      (summary ? ` (${summary})` : "") +
      ". Stopped before final submit — re-run with --allow-final-submit to proceed.",
  };
}

const SENSITIVE_RULES: Array<{ pattern: RegExp; errorCode: string; label: string }> = [
  { pattern: /social security|\bssn\b|social insurance|\bsin\b/i, errorCode: "SENSITIVE_DATA_REQUIRED", label: "Social Security / national ID" },
  { pattern: /credit card|card number|cvv|bank account|routing number|iban|payment/i, errorCode: "SENSITIVE_DATA_REQUIRED", label: "payment / bank details" },
  { pattern: /passport number|driver'?s? licen[cs]e|government id|national id number/i, errorCode: "SENSITIVE_DATA_REQUIRED", label: "government ID" },
  { pattern: /date of birth|birth ?date|\bdob\b/i, errorCode: "SENSITIVE_DATA_REQUIRED", label: "date of birth" },
  { pattern: /captcha|i'?m not a robot|verify you are human|recaptcha/i, errorCode: "USER_INPUT_REQUIRED", label: "CAPTCHA / human verification" },
];

export function checkSensitiveField(label: string): BlockerInfo | null {
  for (const rule of SENSITIVE_RULES) {
    if (rule.pattern.test(label)) {
      return {
        errorCode: rule.errorCode,
        message: `Field "${label}" requests ${rule.label} — must not be auto-filled.`,
        field: label,
      };
    }
  }
  return null;
}
