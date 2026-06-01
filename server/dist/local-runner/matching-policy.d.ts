/**
 * Widget Matching Policy
 *
 * Maps WorkdayFieldIntent values to per-intent matching policies so the
 * widget resolver applies the right confidence threshold, alias expansion,
 * and required-token enforcement for each field type instead of using a
 * single global threshold for everything.
 *
 * Design:
 *   - "exact_or_alias"  — normalized exact match or synonym table, with an
 *                         optional required token that must appear in the
 *                         chosen candidate (e.g. "+1" for US phone codes).
 *   - "fuzzy_high"      — standard autoSelect threshold (0.82) for most fields.
 *   - "fuzzy_medium"    — lower threshold (0.70) for fields where label
 *                         variants are common (degree names, etc.).
 *   - "configured_only" — only an exact (score 1.0) match is accepted; if no
 *                         candidate matches exactly the resolver returns null
 *                         so the orchestrator surfaces a structured blocker.
 *                         Used for EEO, authorization, and sponsorship fields
 *                         where fuzzy guessing is worse than blocking.
 */
import type { WorkdayFieldIntent } from "../browser-agent/types.js";
export type MatchingMode = "exact_or_alias" | "fuzzy_high" | "fuzzy_medium" | "configured_only";
export interface MatchingPolicy {
    mode: MatchingMode;
    /** Custom confidence threshold (overrides mode default). */
    threshold?: number;
    /**
     * Token that MUST appear in the chosen candidate's label.
     * Even a high-scoring candidate is rejected if this token is absent.
     * Used for phone country codes where "+1" must be in the label.
     * The value here is a placeholder — `deriveRequiredToken()` computes
     * the actual token at runtime from the desired value.
     */
    requiredToken?: string;
    /**
     * Alias table for exact_or_alias mode.
     * Maps canonical search strings (lowercased) to arrays of acceptable
     * candidate label fragments (lowercased).
     * Used to expand e.g. "us" / "usa" → acceptable labels containing
     * "united states".
     */
    aliases?: Record<string, string[]>;
}
/**
 * Return the MatchingPolicy for an intent. Pure function, no I/O.
 * Falls back to fuzzy_high for any intent not in the explicit table.
 */
export declare function getPolicyForIntent(intent: WorkdayFieldIntent | "other"): MatchingPolicy;
/**
 * Derive the required token that must appear in the chosen candidate label.
 *
 * For phoneCountryCode: extract the international dialling code from the
 * desired value so the resolver rejects candidates with a different code
 * even if their country name scores high.
 *
 * Examples:
 *   "United States (+1)"   → "+1"
 *   "United States"        → "+1"  (US lookup via alias table)
 *   "+44 United Kingdom"   → "+44"
 *   "Canada (+1)"          → "+1"
 */
export declare function deriveRequiredToken(intent: WorkdayFieldIntent | "other", targetValue: string): string | undefined;
/**
 * Apply a MatchingPolicy to select from a list of candidates.
 *
 * Returns the chosen candidate label, or null if:
 *   - no candidate exceeds the confidence threshold
 *   - required token is absent from the best match
 *   - configured_only mode and no exact match exists
 *
 * @param policy      The policy to apply (from getPolicyForIntent or with a
 *                    requiredToken set by deriveRequiredToken).
 * @param targetValue The value from the profile that we want to match.
 * @param candidates  Normalized option labels from the current page.
 */
export declare function applyPolicy(policy: MatchingPolicy, targetValue: string, candidates: string[]): string | null;
