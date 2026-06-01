import { describe, it, expect } from "vitest";
import { buildStrategies, mapKeyChord } from "../playwright-locator.js";
describe("Playwright locator strategy priority", () => {
    it("prioritizes data-hanzi-id ref above everything", () => {
        const strategies = buildStrategies({
            ref: '[data-hanzi-id="5"]',
            role: "button",
            name: "Apply",
            label: "Apply",
            placeholder: "x",
            text: "Apply",
            css: "button.apply",
        });
        expect(strategies[0].strategy).toBe("data-hanzi-id");
    });
    it("prioritizes overlay ref second", () => {
        const strategies = buildStrategies({
            ref: '[data-hanzi-overlay-id="9"]',
            role: "dialog",
            name: "Start",
        });
        expect(strategies[0].strategy).toBe("data-hanzi-overlay-id");
    });
    it("falls through role+name → label → placeholder → automationId → text → css", () => {
        const strategies = buildStrategies({
            role: "textbox",
            name: "First Name",
            label: "First Name",
            placeholder: "Enter first name",
            automationId: "firstName",
            text: "First Name",
            css: "#first",
        });
        const order = strategies.map((s) => s.strategy);
        expect(order).toEqual([
            "role+name",
            "label",
            "placeholder",
            "automationId",
            "text",
            "css",
        ]);
    });
    it("CSS selector is the last resort", () => {
        const strategies = buildStrategies({ css: "div.foo", text: "Click me" });
        expect(strategies[strategies.length - 1].strategy).toBe("css");
        expect(strategies[0].strategy).toBe("text");
    });
    it("returns an empty list when no descriptor fields are present", () => {
        expect(buildStrategies({})).toEqual([]);
    });
});
describe("keyboard chord mapping", () => {
    it("maps common single keys", () => {
        expect(mapKeyChord("Enter")).toBe("Enter");
        expect(mapKeyChord("Escape")).toBe("Escape");
        expect(mapKeyChord("Tab")).toBe("Tab");
    });
    it("maps modifier chords to Playwright syntax", () => {
        expect(mapKeyChord("ctrl+a")).toBe("Control+a");
        expect(mapKeyChord("cmd+a")).toBe("Meta+a");
        expect(mapKeyChord("shift+Tab")).toBe("Shift+Tab");
    });
    it("maps arrow aliases", () => {
        expect(mapKeyChord("down")).toBe("ArrowDown");
        expect(mapKeyChord("up")).toBe("ArrowUp");
    });
});
