import { describe, it, expect } from "vitest";
import { isStableSelector, validateSelector } from "../selector-stability.js";
describe("selector-stability", () => {
    describe("isStableSelector", () => {
        it("accepts valid selectors", () => {
            expect(isStableSelector("#source--source")).toBe(true);
            expect(isStableSelector('[data-automation-id="searchBox"]')).toBe(true);
            expect(isStableSelector('[role="combobox"] input')).toBe(true);
            expect(isStableSelector(".ReactVirtualized__List")).toBe(true);
            expect(isStableSelector("label[for='fname']")).toBe(true);
        });
        it("rejects hashed css classes", () => {
            expect(isStableSelector(".css-1hb284")).toBe(false);
            expect(isStableSelector(".sc-kbbc15")).toBe(false);
            expect(isStableSelector(".styled-ab12cd")).toBe(false);
            expect(isStableSelector(".emotion-1234")).toBe(false);
            expect(isStableSelector(".abc-123456")).toBe(false); // generic 3 letter prefix + hash
        });
        it("rejects nth-child-only", () => {
            expect(isStableSelector("div > :nth-child(3)")).toBe(false);
            expect(isStableSelector(":nth-child(1)")).toBe(false);
        });
        it("accepts nth-child when combined with semantic classes", () => {
            expect(isStableSelector(".ReactVirtualized__List :nth-child(3)")).toBe(true);
            expect(isStableSelector('[role="option"]:nth-child(3)')).toBe(true);
        });
        it("rejects coordinate-only selectors", () => {
            expect(isStableSelector('div[style*="translate3d(0, 50px)"]')).toBe(false);
            expect(isStableSelector('div[style*="top: 10px"]')).toBe(false);
        });
        it("rejects DOM index-only paths", () => {
            expect(isStableSelector("div > span > div")).toBe(false);
            expect(isStableSelector("body > div > ul > li")).toBe(false);
        });
    });
    describe("validateSelector", () => {
        it("returns null for stable selectors", () => {
            expect(validateSelector('[data-automation-id="searchBox"]')).toBeNull();
        });
        it("returns reason for unstable selectors", () => {
            const reason = validateSelector(".css-1hb284");
            expect(reason).not.toBeNull();
            expect(reason).toContain("hashed/generated");
        });
    });
});
