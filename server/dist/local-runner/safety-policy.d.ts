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
export type PrimaryActionKind = "advance" | "final_submit";
/**
 * Classify a primary button label as a safe "advance" (Next / Save and
 * Continue / Review) or a "final_submit" that commits the application.
 *
 * Final-submit cues are deliberately specific so normal wizard navigation
 * ("Next", "Continue", "Save and Continue") is never misclassified.
 */
export declare function classifyPrimaryAction(label: string | undefined): PrimaryActionKind;
/**
 * Decide whether a final submit is allowed, from profile settings and/or the
 * freeform task context. Default DENY.
 *
 * Permission is granted when:
 *   - profile.autoSubmit === true (or "true"), OR
 *   - profile.autoSubmit nested under "preferences"/"application", OR
 *   - the context string contains an explicit final-submit permission phrase.
 */
export declare function isFinalSubmitAllowed(profile: Record<string, any> | undefined, context?: string): boolean;
export declare function finalSubmitBlocker(summary?: string): BlockerInfo;
/**
 * Returns a structured blocker if the field label is sensitive and must not be
 * auto-filled, else null.
 */
export declare function checkSensitiveField(fieldLabel: string): BlockerInfo | null;
/** Human-readable summary of the safety policy, for the discovery prompt. */
export declare function safetyPolicySummary(): string;
