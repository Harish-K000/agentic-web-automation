/**
 * Phone country-code matching policy (Guardian HAR: values/phone/countryCodes
 * returns ~249 { id, descriptor } values, several sharing "+1").
 *
 * Policy must:
 *   - require the numeric dialling token ("+1") in the chosen candidate;
 *   - pick the exact label when given exactly;
 *   - when several candidates share "+1", prefer the country whose name best
 *     matches the target (United States over Canada);
 *   - block (null) when no candidate carries the required token.
 */
export {};
