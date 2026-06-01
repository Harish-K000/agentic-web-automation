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
import {
  normalizeText,
  rankCandidates,
  scoreOptionMatch,
  autoSelect,
  AUTO_SELECT_THRESHOLD,
  mapSourceValue,
} from "../browser-agent/util/fuzzy.js";

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export type MatchingMode =
  | "exact_or_alias"   // synonym expansion + optional required token
  | "fuzzy_high"       // standard 0.82 threshold
  | "fuzzy_medium"     // 0.70 threshold (degree label variants)
  | "configured_only"; // must be exact match or block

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

// ---------------------------------------------------------------------------
// Policy table
// ---------------------------------------------------------------------------

const FUZZY_HIGH: MatchingPolicy = { mode: "fuzzy_high" };
const FUZZY_MEDIUM: MatchingPolicy = { mode: "fuzzy_medium", threshold: 0.70 };
const CONFIGURED_ONLY: MatchingPolicy = { mode: "configured_only" };

const PHONE_COUNTRY_CODE_POLICY: MatchingPolicy = {
  mode: "exact_or_alias",
  // requiredToken is set dynamically by deriveRequiredToken()
};

const HOW_DID_YOU_HEAR_POLICY: MatchingPolicy = {
  mode: "exact_or_alias",
  // no requiredToken; synonym expansion handled by mapSourceValue
};

const COUNTRY_POLICY: MatchingPolicy = {
  mode: "exact_or_alias",
  aliases: {
    "us": ["united states"],
    "usa": ["united states"],
    "u.s.": ["united states"],
    "u.s.a.": ["united states"],
    "uk": ["united kingdom"],
    "gb": ["united kingdom", "great britain"],
    "ca": ["canada"],
  },
};

/**
 * Map every WorkdayFieldIntent to a MatchingPolicy.
 * All 46 intents are covered; unlisted intents fall back to fuzzy_high.
 */
const INTENT_POLICY_MAP: Partial<Record<WorkdayFieldIntent, MatchingPolicy>> = {
  // ── Phone ────────────────────────────────────────────────────────────────
  phoneCountryCode: PHONE_COUNTRY_CODE_POLICY,

  // ── Geography ────────────────────────────────────────────────────────────
  country: COUNTRY_POLICY,
  state: { mode: "exact_or_alias" },

  // ── Education ────────────────────────────────────────────────────────────
  degree: FUZZY_MEDIUM,          // "Bachelor's Degree" / "Bachelors" / "BS/BA"
  fieldOfStudy: FUZZY_HIGH,
  school: FUZZY_HIGH,

  // ── Work history ─────────────────────────────────────────────────────────
  company: FUZZY_HIGH,

  // ── Source ───────────────────────────────────────────────────────────────
  howDidYouHear: HOW_DID_YOU_HEAR_POLICY,

  // ── Work authorization / legal — MUST be exact, never fuzzy-guessed ─────
  workAuthStatus:      CONFIGURED_ONLY,
  legallyAuthorized:   CONFIGURED_ONLY,
  requireSponsorship:  CONFIGURED_ONLY,
  isPreviousWorker:    CONFIGURED_ONLY,

  // ── EEO — MUST be exact; wrong guess is worse than blocking ──────────────
  veteranStatus:    CONFIGURED_ONLY,
  disabilityStatus: CONFIGURED_ONLY,
  gender:           CONFIGURED_ONLY,
  ethnicity:        CONFIGURED_ONLY,
};

// ---------------------------------------------------------------------------
// Public API
// ---------------------------------------------------------------------------

/**
 * Return the MatchingPolicy for an intent. Pure function, no I/O.
 * Falls back to fuzzy_high for any intent not in the explicit table.
 */
export function getPolicyForIntent(intent: WorkdayFieldIntent | "other"): MatchingPolicy {
  return (INTENT_POLICY_MAP as Record<string, MatchingPolicy>)[intent] ?? FUZZY_HIGH;
}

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
export function deriveRequiredToken(
  intent: WorkdayFieldIntent | "other",
  targetValue: string
): string | undefined {
  if (intent !== "phoneCountryCode") return undefined;

  // 1. Explicit "+N" in the value
  const explicit = targetValue.match(/\+(\d{1,4})\b/);
  if (explicit) return `+${explicit[1]}`;

  // 2. Country alias lookup → well-known code
  const lower = normalizeText(targetValue);
  const wellKnown: Record<string, string> = {
    "united states": "+1",
    "us":            "+1",
    "usa":           "+1",
    "canada":        "+1",
    "united kingdom":"+44",
    "uk":            "+44",
    "great britain": "+44",
    "australia":     "+61",
    "germany":       "+49",
    "france":        "+33",
    "india":         "+91",
    "china":         "+86",
    "japan":         "+81",
    "brazil":        "+55",
    "mexico":        "+52",
    "spain":         "+34",
    "italy":         "+39",
    "netherlands":   "+31",
    "sweden":        "+46",
    "norway":        "+47",
    "denmark":       "+45",
    "finland":       "+358",
    "singapore":     "+65",
    "south korea":   "+82",
    "new zealand":   "+64",
    "ireland":       "+353",
    "israel":        "+972",
    "switzerland":   "+41",
    "austria":       "+43",
    "belgium":       "+32",
    "poland":        "+48",
    "portugal":      "+351",
    "czech republic":"+420",
    "hungary":       "+36",
    "romania":       "+40",
    "ukraine":       "+380",
    "russia":        "+7",
    "south africa":  "+27",
    "nigeria":       "+234",
    "kenya":         "+254",
    "turkey":        "+90",
    "saudi arabia":  "+966",
    "uae":           "+971",
    "united arab emirates": "+971",
    "pakistan":      "+92",
    "bangladesh":    "+880",
    "indonesia":     "+62",
    "malaysia":      "+60",
    "philippines":   "+63",
    "thailand":      "+66",
    "vietnam":       "+84",
    "hong kong":     "+852",
    "taiwan":        "+886",
    "argentina":     "+54",
    "chile":         "+56",
    "colombia":      "+57",
    "peru":          "+51",
  };

  for (const [name, code] of Object.entries(wellKnown)) {
    if (lower.includes(name)) return code;
  }

  return undefined;
}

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
export function applyPolicy(
  policy: MatchingPolicy,
  targetValue: string,
  candidates: string[]
): string | null {
  if (candidates.length === 0) return null;

  switch (policy.mode) {
    case "configured_only":
      return applyConfiguredOnly(targetValue, candidates);

    case "exact_or_alias":
      return applyExactOrAlias(policy, targetValue, candidates);

    case "fuzzy_medium": {
      const threshold = policy.threshold ?? 0.70;
      return applyFuzzy(targetValue, candidates, threshold);
    }

    case "fuzzy_high":
    default: {
      const threshold = policy.threshold ?? AUTO_SELECT_THRESHOLD;
      return applyFuzzy(targetValue, candidates, threshold);
    }
  }
}

// ---------------------------------------------------------------------------
// Internal helpers
// ---------------------------------------------------------------------------

/**
 * configured_only: accept only an exact (score 1.0) normalized match.
 */
function applyConfiguredOnly(targetValue: string, candidates: string[]): string | null {
  const t = normalizeText(targetValue);
  for (const c of candidates) {
    if (normalizeText(c) === t) return c;
  }
  // Fallback: check for prefix/whole-word exact match
  for (const c of candidates) {
    if (scoreOptionMatch(targetValue, c, "exact") === 1.0) return c;
  }
  return null;
}

/**
 * exact_or_alias: matches by exact label, alias expansion, or — for fields
 * with a requiredToken — by treating the token as the canonical key.
 *
 * Required-token-first strategy (e.g. phone country codes):
 *   The numeric dialling code ("+1") is the canonical identifier; the visible
 *   country-name wording varies wildly ("United States of America (+1)",
 *   "USA +1", "US (+1)"). So when a required token is present we:
 *     1. Filter candidates to those containing the token.
 *     2. If one remains → choose it (label wording is irrelevant).
 *     3. If several remain (e.g. US and Canada both "+1") → fuzzy-rank the
 *        country names among them to break the tie.
 *     4. If none contain the token → block (null).
 *   This is why changing option labels never requires a recipe rewrite.
 */
function applyExactOrAlias(
  policy: MatchingPolicy,
  targetValue: string,
  candidates: string[]
): string | null {
  const t = normalizeText(targetValue);

  // 1. Exact normalized match (still gated by required token)
  for (const c of candidates) {
    if (normalizeText(c) === t) {
      return validateRequiredToken(c, policy.requiredToken) ? c : null;
    }
  }

  // 2. Required-token-first: the token is the canonical key.
  if (policy.requiredToken) {
    const withToken = candidates.filter((c) =>
      c.toLowerCase().includes(policy.requiredToken!.toLowerCase())
    );
    if (withToken.length === 0) return null;       // no candidate has the code → block
    if (withToken.length === 1) return withToken[0]; // unambiguous code → take it
    // Multiple share the code → break the tie on country-name fuzzy rank.
    const ranked = rankCandidates(targetValue, withToken);
    if (ranked.length > 0 && ranked[0].score > 0) return ranked[0].text;
    // Tie cannot be broken confidently → block rather than guess.
    return null;
  }

  // 3. Alias expansion (no required token, e.g. country/state names)
  if (policy.aliases) {
    for (const [key, aliasFragments] of Object.entries(policy.aliases)) {
      if (t.includes(key)) {
        for (const c of candidates) {
          const cn = normalizeText(c);
          if (aliasFragments.some((frag) => cn.includes(frag))) return c;
        }
      }
    }
  }

  // 4. howDidYouHear: delegate to mapSourceValue synonym logic
  if (policy === HOW_DID_YOU_HEAR_POLICY) {
    const mapped = mapSourceValue(targetValue, candidates);
    if (mapped) return mapped;
  }

  // 5. Fuzzy fallback with standard threshold
  return applyFuzzy(targetValue, candidates, AUTO_SELECT_THRESHOLD);
}

/**
 * fuzzy: rank all candidates, return best if it meets the threshold.
 */
function applyFuzzy(
  targetValue: string,
  candidates: string[],
  threshold: number
): string | null {
  const ranked = rankCandidates(targetValue, candidates);
  if (ranked.length === 0) return null;

  const best = ranked[0];
  const second = ranked[1];

  if (best.score >= threshold) return best.text;
  if (
    best.score >= 0.62 &&
    (!second || best.score - second.score >= 0.12)
  ) return best.text;

  return null;
}

/** Check that the candidate label contains the required token. */
function validateRequiredToken(candidate: string, requiredToken: string | undefined): boolean {
  if (!requiredToken) return true;
  return candidate.toLowerCase().includes(requiredToken.toLowerCase());
}
