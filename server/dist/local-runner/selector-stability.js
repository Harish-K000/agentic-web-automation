/**
 * Selector Stability Guards
 *
 * Runtime guard and test utility that rejects brittle, auto-generated, or
 * position-dependent CSS selectors. The widget engine uses this when building
 * click targets to ensure only stable, semantic anchors are used.
 *
 * Rejects:
 *   - Hashed CSS class selectors (.css-*, .sc-*, .styled-*)
 *   - Classes matching the pattern .XX-XXXX (2-3 letter prefix + hash)
 *   - :nth-child(N) as the only specificity
 *   - Selectors that reference only translate3d / absolute coordinates
 *   - DOM index-only selectors (e.g. div > :nth-child(3) with no semantic attr)
 *
 * Preferred anchors (for reference / diagnostics):
 *   - id (when stable / field-specific)
 *   - data-automation-id / data-automation-label
 *   - data-uxi-widget-type / data-uxi-element-id / data-uxi-multiselect-id
 *   - role / aria-controls / aria-activedescendant
 *   - label[for]
 */
// ---------------------------------------------------------------------------
// Hashed / generated class patterns
// ---------------------------------------------------------------------------
/** Matches .css-XXXX, .sc-XXXX, .styled-XXXX, .emotion-XXXX */
const HASHED_CLASS_PATTERNS = [
    /\.css-[a-z0-9]+/i,
    /\.sc-[a-z0-9]+/i,
    /\.styled-[a-z0-9]+/i,
    /\.emotion-[a-z0-9]+/i,
    /\.[a-z]{1,3}-[a-z0-9]{4,12}\b/i, // generic 2-3 letter prefix + hash
];
/** Matches :nth-child(N) used as the sole specificity */
const NTH_CHILD_ONLY = /^[\w\s>+~*]*:nth-child\(\d+\)$/;
/** Matches selectors that reference only translate3d / coordinates */
const COORDINATE_ONLY = /^[^[]*\[(?:style|transform)\s*[*~|^$]?=\s*["'][^"']*(?:translate3?d?|matrix|top|left|position)\s*[:(]/i;
/** Matches bare DOM index selectors with no semantic attribute */
const INDEX_ONLY = /^(?:div|span|li|ul|ol|section|article|main|body)(?:\s*>\s*(?:div|span|li|ul|ol|section|article|main)\s*)*$/;
// ---------------------------------------------------------------------------
// Preferred anchors — listed for diagnostics and selector builders
// ---------------------------------------------------------------------------
export const PREFERRED_ANCHORS = [
    "id",
    "data-automation-id",
    "data-automation-label",
    "data-uxi-widget-type",
    "data-uxi-element-id",
    "data-uxi-multiselect-id",
    "role",
    "aria-controls",
    "aria-activedescendant",
    "label[for]",
    "name",
];
// ---------------------------------------------------------------------------
// Public API
// ---------------------------------------------------------------------------
/**
 * Returns `true` if the selector uses only stable, semantic anchors.
 * Returns `false` if the selector contains hashed classes, nth-child-only
 * specificity, coordinate references, or DOM-index-only paths.
 */
export function isStableSelector(selector) {
    return validateSelector(selector) === null;
}
/**
 * Returns the rejection reason if the selector is unstable, or `null` if
 * the selector passes all stability checks.
 */
export function validateSelector(selector) {
    if (!selector || typeof selector !== "string") {
        return "empty or non-string selector";
    }
    const trimmed = selector.trim();
    // Check for hashed CSS class patterns
    for (const pattern of HASHED_CLASS_PATTERNS) {
        if (pattern.test(trimmed)) {
            const match = trimmed.match(pattern);
            return `contains hashed/generated class: "${match?.[0]}"`;
        }
    }
    // Check for nth-child-only selectors
    if (NTH_CHILD_ONLY.test(trimmed)) {
        return "nth-child-only selector with no semantic attributes";
    }
    // Check for coordinate/transform-only selectors
    if (COORDINATE_ONLY.test(trimmed)) {
        return "coordinate/transform-based selector";
    }
    // Check for bare DOM element-index paths (div > div > span) with no attrs
    if (INDEX_ONLY.test(trimmed) && !trimmed.includes("[") && !trimmed.includes("#") && !trimmed.includes(".")) {
        return "DOM-index-only path with no semantic attributes";
    }
    return null;
}
