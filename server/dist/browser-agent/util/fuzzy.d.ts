/**
 * Fuzzy matching utilities shared across the browser agent.
 *
 * Scoring contract:
 *   1.0   – exact normalized match
 *   0.85–0.95 – one string contains the other
 *   0.40–0.80 – token overlap
 *   0.0   – no overlap
 *
 * Auto-select if:
 *   best.score >= AUTO_SELECT_THRESHOLD (0.82), OR
 *   best.score >= 0.62 AND margin over second-best >= 0.12
 */
export declare function normalizeText(s: string): string;
export declare function scoreOptionMatch(query: string, option: string, mode?: "exact" | "contains" | "fuzzy"): number;
export interface MatchResult {
    text: string;
    score: number;
    index: number;
}
/**
 * Rank all candidates against the target and return sorted results.
 */
export declare function rankCandidates(target: string, candidates: string[]): MatchResult[];
export declare const AUTO_SELECT_THRESHOLD = 0.82;
export declare const AUTO_SELECT_MIN_SCORE = 0.62;
export declare const AUTO_SELECT_MARGIN = 0.12;
/**
 * Decide whether to auto-select the best candidate or ask for clarification.
 * Returns the selected text if confident, or null if ambiguous.
 */
export declare function autoSelect(target: string, candidates: string[]): string | null;
/**
 * Map a user-supplied "how did you hear about us" value to one of the
 * available Workday options. Common aliases:
 *   LinkedIn → Socially / Job Board
 *   Indeed   → Job Board / Website
 *   Google   → Search Engine / Website
 */
export declare function mapSourceValue(userValue: string, availableOptions: string[]): string | null;
