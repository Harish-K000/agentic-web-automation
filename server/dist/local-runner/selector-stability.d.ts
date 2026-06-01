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
export declare const PREFERRED_ANCHORS: readonly string[];
/**
 * Returns `true` if the selector uses only stable, semantic anchors.
 * Returns `false` if the selector contains hashed classes, nth-child-only
 * specificity, coordinate references, or DOM-index-only paths.
 */
export declare function isStableSelector(selector: string): boolean;
/**
 * Returns the rejection reason if the selector is unstable, or `null` if
 * the selector passes all stability checks.
 */
export declare function validateSelector(selector: string): string | null;
