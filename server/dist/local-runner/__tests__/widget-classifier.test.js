import { describe, it, expect } from "vitest";
import { classifyWidget } from "../widget-classifier.js";
function makeEvidence(overrides) {
    return {
        fieldLabel: "Test Field",
        required: false,
        currentValue: "",
        input: {},
        overlay: {
            visible: false,
            hasBackButton: false,
            mountedOptionCount: 0,
            isReactVirtualized: false,
        },
        optionSamples: [],
        dynamicSignals: {
            requiresEnter: false,
            requiresSearchButton: false,
            networkCandidatesAvailable: false,
            optionSetChangedAfterSearch: false,
            backButtonVisibleAfterParentClick: false,
        },
        ...overrides,
    };
}
describe("widget-classifier", () => {
    it("classifies captcha", () => {
        const e = makeEvidence({ fieldLabel: "I'm not a robot" });
        const result = classifyWidget(e);
        expect(result.widgetType).toBe("captcha_blocker");
    });
    it("classifies file_upload", () => {
        const e = makeEvidence({ input: { role: "file" } });
        const result = classifyWidget(e);
        expect(result.widgetType).toBe("file_upload");
    });
    it("classifies radio_group", () => {
        const e = makeEvidence({ input: { role: "radiogroup" } });
        const result = classifyWidget(e);
        expect(result.widgetType).toBe("radio_group");
    });
    it("classifies hierarchical_select from parent signal", () => {
        const e = makeEvidence({
            overlay: {
                visible: true,
                hasBackButton: false,
                mountedOptionCount: 3,
                isReactVirtualized: false,
            },
            optionSamples: [
                { text: "A", isParentCandidate: true, isLeafCandidate: false },
                { text: "B", isParentCandidate: false, isLeafCandidate: true },
            ],
        });
        const result = classifyWidget(e);
        expect(result.widgetType).toBe("hierarchical_select");
    });
    it("classifies hierarchical_select from back button signal", () => {
        const e = makeEvidence({
            dynamicSignals: {
                requiresEnter: false,
                requiresSearchButton: false,
                networkCandidatesAvailable: false,
                optionSetChangedAfterSearch: false,
                backButtonVisibleAfterParentClick: true, // strong signal
            }
        });
        const result = classifyWidget(e);
        expect(result.widgetType).toBe("hierarchical_select");
    });
    it("classifies virtualized_select", () => {
        const e = makeEvidence({
            overlay: {
                visible: true,
                hasBackButton: false,
                mountedOptionCount: 5,
                ariaSetsize: 100,
                isReactVirtualized: false,
            },
        });
        const result = classifyWidget(e);
        expect(result.widgetType).toBe("virtualized_select");
    });
    it("classifies remote_search_select", () => {
        const e = makeEvidence({
            dynamicSignals: {
                requiresEnter: false,
                requiresSearchButton: false,
                networkCandidatesAvailable: true,
                optionSetChangedAfterSearch: false,
                backButtonVisibleAfterParentClick: false,
            },
        });
        const result = classifyWidget(e);
        expect(result.widgetType).toBe("remote_search_select");
    });
    it("classifies flat_select", () => {
        const e = makeEvidence({
            overlay: {
                visible: true,
                hasBackButton: false,
                mountedOptionCount: 3,
                isReactVirtualized: false,
            },
            optionSamples: [
                { text: "A", isParentCandidate: false, isLeafCandidate: true },
                { text: "B", isParentCandidate: false, isLeafCandidate: true },
            ],
        });
        const result = classifyWidget(e);
        expect(result.widgetType).toBe("flat_select");
    });
    it("classifies text", () => {
        const e = makeEvidence({ input: { role: "textbox" } });
        const result = classifyWidget(e);
        expect(result.widgetType).toBe("text");
    });
    it("returns unknown when no rules match", () => {
        const e = makeEvidence({ input: { role: "unknown_role" } });
        const result = classifyWidget(e);
        expect(result.widgetType).toBe("unknown");
        expect(result.confidence).toBe(0.0);
    });
});
