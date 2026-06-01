import { describe, it, expect, vi } from "vitest";
import { resolveHierarchicalSelect } from "../resolvers/hierarchical-select.js";
import { workdayConfig } from "../platform-configs/workday.js";
/** Helper to mock a Playwright Locator */
function mockLocator(overrides = {}) {
    return {
        click: vi.fn().mockResolvedValue(undefined),
        fill: vi.fn().mockResolvedValue(undefined),
        press: vi.fn().mockResolvedValue(undefined),
        isVisible: vi.fn().mockResolvedValue(true),
        count: vi.fn().mockResolvedValue(1),
        // Field-scope helper probes whether the locator is an <input> and walks to
        // the nearest field root via a relative locator.
        evaluate: vi.fn().mockResolvedValue(false),
        first: function () { return this; },
        filter: function () { return this; },
        nth: function () { return this; },
        locator: function () { return this; },
        ...overrides,
    };
}
/** Helper to mock a Playwright Page */
function mockPage(overrides = {}) {
    return {
        locator: vi.fn().mockReturnValue(mockLocator()),
        getByRole: vi.fn().mockReturnValue(mockLocator()),
        evaluate: vi.fn().mockResolvedValue([]),
        waitForSelector: vi.fn().mockResolvedValue(undefined),
        waitForTimeout: vi.fn().mockResolvedValue(undefined),
        keyboard: {
            type: vi.fn().mockResolvedValue(undefined),
            press: vi.fn().mockResolvedValue(undefined),
        },
        ...overrides,
    };
}
describe("widget-engine", () => {
    describe("A. Workday source nested picker (hierarchical_select)", () => {
        it("navigates parent -> leaf and verifies", async () => {
            let collectOptionsCallCount = 0;
            const page = mockPage({
                evaluate: vi.fn().mockImplementation(async (script) => {
                    const s = script.toString();
                    if (s.includes("expected"))
                        return true; // verifyCommitted
                    collectOptionsCallCount++;
                    if (collectOptionsCallCount === 1) {
                        // First time collecting options: show parents
                        return [
                            { text: "Job Board", isParent: true, isLeaf: false, selector: "[role=option]" }
                        ];
                    }
                    else {
                        // After parent click, collecting options: show leafs
                        return [
                            { text: "Indeed", isParent: false, isLeaf: true, selector: "[role=option]" }
                        ];
                    }
                }),
            });
            const fieldLocator = mockLocator();
            const result = await resolveHierarchicalSelect({
                page,
                fieldLocator,
                desiredValue: "Indeed",
                parentHints: ["Job Board"],
                config: workdayConfig,
                intent: "howDidYouHear",
                actionTimeoutMs: 50,
            });
            expect(result.ok).toBe(true);
            expect(result.selectedText).toBe("Indeed");
        });
    });
    describe("B. Direct leaf case", () => {
        it("clicks directly if leaf is visible", async () => {
            const page = mockPage({
                evaluate: vi.fn().mockImplementation(async (script) => {
                    const s = script.toString();
                    if (s.includes("expected"))
                        return true; // verifyCommitted
                    return [
                        { text: "LinkedIn", isParent: false, isLeaf: true, selector: "[role=option]" }
                    ];
                }),
            });
            const result = await resolveHierarchicalSelect({
                page,
                fieldLocator: mockLocator(),
                desiredValue: "LinkedIn",
                parentHints: ["Job Board"], // Hint ignored since leaf is direct
                config: workdayConfig,
                intent: "howDidYouHear",
                actionTimeoutMs: 50,
            });
            expect(result.ok).toBe(true);
            expect(result.selectedText).toBe("LinkedIn");
        });
    });
    describe("E. No brittle selectors", () => {
        it("uses robust locators when interacting", async () => {
            const getByRoleSpy = vi.fn().mockReturnValue(mockLocator());
            const page = mockPage({
                getByRole: getByRoleSpy,
                evaluate: vi.fn().mockImplementation(async (script) => {
                    if (script.toString().includes("expected"))
                        return true;
                    return [
                        { text: "LinkedIn", isParent: false, isLeaf: true, selector: "[role=option]" }
                    ];
                }),
            });
            await resolveHierarchicalSelect({
                page,
                fieldLocator: mockLocator(),
                desiredValue: "LinkedIn",
                parentHints: [],
                config: workdayConfig,
                intent: "howDidYouHear",
                actionTimeoutMs: 50,
            });
            // Should have attempted to click using accessible name (role=option)
            expect(getByRoleSpy).toHaveBeenCalledWith("option", expect.objectContaining({ name: "LinkedIn" }));
        });
    });
    describe("F. Conditional Search Button Fallback", () => {
        it("does NOT click search button if Enter causes options to appear/change", async () => {
            let collectOptionsCallCount = 0;
            const page = mockPage({
                evaluate: vi.fn().mockImplementation(async (script) => {
                    const s = script.toString();
                    if (s.includes("expected"))
                        return true;
                    collectOptionsCallCount++;
                    if (collectOptionsCallCount === 1)
                        return []; // Initial signature (empty)
                    return [{ text: "Banana", isLeaf: true, isParent: false, selector: "[role=option]" }];
                }),
            });
            const btnLocator = mockLocator();
            vi.spyOn(page, "locator").mockImplementation((sel) => {
                if (sel.includes("promptSearchButton") || sel.includes("Search")) {
                    return btnLocator;
                }
                return mockLocator();
            });
            const result = await resolveHierarchicalSelect({
                page,
                fieldLocator: mockLocator(),
                desiredValue: "Banana",
                parentHints: [],
                config: workdayConfig,
                intent: "howDidYouHear",
                actionTimeoutMs: 50,
            });
            expect(btnLocator.click).not.toHaveBeenCalled();
            expect(result.ok).toBe(true);
            expect(result.selectedText).toBe("Banana");
        });
        it("clicks search button exactly once if Enter does NOT change options", async () => {
            let searchButtonClicked = false;
            const page = mockPage({
                evaluate: vi.fn().mockImplementation(async (script) => {
                    const s = script.toString();
                    if (s.includes("expected"))
                        return true;
                    if (!searchButtonClicked)
                        return []; // Options don't change until button is clicked
                    return [{ text: "Orange", isLeaf: true, isParent: false, selector: "[role=option]" }];
                }),
            });
            const btnLocator = mockLocator({
                click: vi.fn().mockImplementation(async () => {
                    searchButtonClicked = true;
                }),
            });
            vi.spyOn(page, "locator").mockImplementation((sel) => {
                if (sel.includes("promptSearchButton") || sel.includes("Search")) {
                    return btnLocator;
                }
                return mockLocator();
            });
            const result = await resolveHierarchicalSelect({
                page,
                fieldLocator: mockLocator(),
                desiredValue: "Orange",
                parentHints: [],
                config: workdayConfig,
                intent: "howDidYouHear",
                actionTimeoutMs: 50,
            });
            expect(btnLocator.click).toHaveBeenCalledTimes(1);
            expect(result.ok).toBe(true);
            expect(result.selectedText).toBe("Orange");
        });
    });
});
