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

const STOP = new Set([
  "and", "or", "of", "the", "a", "an", "select", "one", "required",
  "general", "please", "choose", "enter", "your", "for",
]);

export function normalizeText(s: string): string {
  return String(s == null ? "" : s)
    .replace(/\s+/g, " ")
    .trim()
    .toLowerCase();
}

function tokenize(s: string): string[] {
  return normalizeText(s)
    .replace(/[()]/g, " ")
    .replace(/[^a-z0-9+]+/g, " ")
    .split(/\s+/)
    .filter((t) => t && !STOP.has(t))
    .map((t) => (t.endsWith("s") && t.length > 3 ? t.slice(0, -1) : t));
}

export function scoreOptionMatch(
  query: string,
  option: string,
  mode: "exact" | "contains" | "fuzzy" = "fuzzy"
): number {
  const q = normalizeText(query);
  const o = normalizeText(option);
  if (!q || !o) return 0;
  if (q === o) return 1;
  if (mode === "exact") return 0;

  if (o.includes(q) || q.includes(o)) {
    const ratio =
      Math.min(q.length, o.length) / Math.max(q.length, o.length);
    return 0.7 + 0.25 * ratio;
  }
  if (mode === "contains") return 0;

  const qt = tokenize(query);
  const ot = tokenize(option);
  if (!qt.length || !ot.length) return 0;

  let overlap = 0;
  for (const t of qt) {
    if (ot.some((x) => x === t || x.includes(t) || t.includes(x))) overlap++;
  }
  const overlapScore = overlap / Math.max(qt.length, 1);
  const penalty = Math.min(ot.length / Math.max(qt.length, 1), 5);
  return Math.min(0.69, (overlapScore / Math.sqrt(penalty)) * 0.69);
}

export interface MatchResult {
  text: string;
  score: number;
  index: number;
}

/**
 * Rank all candidates against the target and return sorted results.
 */
export function rankCandidates(
  target: string,
  candidates: string[]
): MatchResult[] {
  return candidates
    .map((text, index) => ({ text, score: scoreOptionMatch(target, text), index }))
    .filter((r) => r.score > 0)
    .sort((a, b) => b.score - a.score);
}

export const AUTO_SELECT_THRESHOLD = 0.82;
export const AUTO_SELECT_MIN_SCORE = 0.62;
export const AUTO_SELECT_MARGIN = 0.12;

/**
 * Decide whether to auto-select the best candidate or ask for clarification.
 * Returns the selected text if confident, or null if ambiguous.
 */
export function autoSelect(
  target: string,
  candidates: string[]
): string | null {
  const ranked = rankCandidates(target, candidates);
  if (ranked.length === 0) return null;

  const best = ranked[0];
  const second = ranked[1];

  if (best.score >= AUTO_SELECT_THRESHOLD) return best.text;

  if (
    best.score >= AUTO_SELECT_MIN_SCORE &&
    (!second || best.score - second.score >= AUTO_SELECT_MARGIN)
  ) {
    return best.text;
  }

  return null;
}

/**
 * Map a user-supplied "how did you hear about us" value to one of the
 * available Workday options. Common aliases:
 *   LinkedIn → Socially / Job Board
 *   Indeed   → Job Board / Website
 *   Google   → Search Engine / Website
 */
export function mapSourceValue(userValue: string, availableOptions: string[]): string | null {
  // Direct match first
  const direct = autoSelect(userValue, availableOptions);
  if (direct) return direct;

  // Domain-specific synonyms
  const lower = normalizeText(userValue);
  const synonymGroups: Array<[string[], string[]]> = [
    [["linkedin", "twitter", "facebook", "instagram", "social"], ["socially", "social media", "social"]],
    [["indeed", "glassdoor", "ziprecruiter", "monster"], ["job board", "job site", "website"]],
    [["google", "bing", "search"], ["website", "search engine", "online search"]],
    [["friend", "colleague", "referral", "employee", "referred"], ["referral", "employee referral"]],
    [["email", "newsletter", "job alert"], ["email", "job alert", "talent community"]],
  ];

  for (const [aliases, targets] of synonymGroups) {
    if (aliases.some((a) => lower.includes(a))) {
      for (const t of targets) {
        const match = autoSelect(t, availableOptions);
        if (match) return match;
      }
    }
  }

  return null;
}
