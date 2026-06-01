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
import { describe, it, expect } from "vitest";
import { getPolicyForIntent, deriveRequiredToken, applyPolicy } from "../matching-policy.js";
// Mirror how widget-resolver builds the runtime policy for an intent + target.
function runtimePolicy(target) {
    const base = getPolicyForIntent("phoneCountryCode");
    const token = deriveRequiredToken("phoneCountryCode", target);
    return token ? { ...base, requiredToken: token } : base;
}
// A realistic slice of the country-code list, multiple "+1" entries.
const CANDIDATES = [
    "United States of America (+1)",
    "Canada (+1)",
    "United Kingdom (+44)",
    "Australia (+61)",
    "India (+91)",
];
describe("phoneCountryCode matching policy", () => {
    it("derives +1 from an explicit code", () => {
        expect(deriveRequiredToken("phoneCountryCode", "United States of America (+1)")).toBe("+1");
    });
    it("derives +1 from a bare country name", () => {
        expect(deriveRequiredToken("phoneCountryCode", "United States")).toBe("+1");
    });
    it("selects the exact label when given exactly", () => {
        const policy = runtimePolicy("United States of America (+1)");
        expect(applyPolicy(policy, "United States of America (+1)", CANDIDATES)).toBe("United States of America (+1)");
    });
    it("prefers United States over other +1 labels for a bare 'United States' target", () => {
        const policy = runtimePolicy("United States");
        expect(applyPolicy(policy, "United States", CANDIDATES)).toBe("United States of America (+1)");
    });
    it("picks Canada (+1) when targeting Canada — not the US +1 label", () => {
        const policy = runtimePolicy("Canada");
        expect(applyPolicy(policy, "Canada", CANDIDATES)).toBe("Canada (+1)");
    });
    it("blocks when no candidate carries the required +1 token", () => {
        const policy = runtimePolicy("United States");
        const noUsCodes = ["United Kingdom (+44)", "Australia (+61)"];
        expect(applyPolicy(policy, "United States", noUsCodes)).toBeNull();
    });
});
