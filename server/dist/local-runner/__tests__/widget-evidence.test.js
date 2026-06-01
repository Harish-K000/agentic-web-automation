import { describe, it, expect, vi } from "vitest";
import { collectWidgetEvidence } from "../widget-evidence.js";
import { genericConfig } from "../platform-configs/generic.js";
describe("widget-evidence", () => {
    it("collects field metadata directly from the locator, not via document.querySelector", async () => {
        // Mock the field locator
        const evaluateSpy = vi.fn().mockImplementation(async (fn) => {
            // Provide a mock element to the evaluate callback
            const mockElement = {
                getAttribute: (name) => {
                    if (name === "data-automation-id")
                        return "workday-mock-id";
                    if (name === "data-uxi-widget-type")
                        return "selectinput";
                    return null;
                },
                value: "mock value",
                hasAttribute: (name) => false,
            };
            return fn(mockElement);
        });
        const mockLocator = {
            evaluate: evaluateSpy,
        };
        // Mock the page
        const pageEvaluateSpy = vi.fn().mockImplementation(async (fn, args) => {
            // Mock page raw output
            return {
                overlay: { visible: false, role: undefined, hasBackButton: false, mountedOptionCount: 0, isReactVirtualized: false, ariaSetsize: undefined },
                optionSamples: [],
                hasSearchInput: false,
                hasSelectedValue: false,
            };
        });
        const mockPage = {
            evaluate: pageEvaluateSpy,
        };
        const evidence = await collectWidgetEvidence(mockPage, mockLocator, "Test Field", "howDidYouHear", genericConfig);
        // Assert that the field metadata was collected from the locator's evaluate
        expect(evaluateSpy).toHaveBeenCalled();
        expect(evidence.input.dataAutomationId).toBe("workday-mock-id");
        expect(evidence.input.dataUxiWidgetType).toBe("selectinput");
        expect(evidence.currentValue).toBe("mock value");
        // The classifier should receive the correct metadata
    });
});
