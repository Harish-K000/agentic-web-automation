import { describe, it, expect } from "vitest";
import { buildActiveSnapshot } from "../perception/active-snapshot.js";
/**
 * Acceptance tests for active-snapshot overlay behaviour.
 *
 * The snapshot now uses javascript_tool for structured DOM extraction, so
 * mock responses must match the JSON shape returned by buildExtractionScript().
 *
 * Tests verify:
 * 1. Overlay active  → background "Apply" is NOT exposed; overlay actions are.
 * 2. No overlay      → background buttons returned normally.
 * 3. Overlay buttons have an actionable CSS-selector ref (not empty string).
 * 4. Workday listbox overlay → option buttons scoped to overlay.
 */
// ── Data returned by the overlay detection script ────────────────────────────
const OVERLAY_DETECTION_YES = {
    hasOverlay: true,
    overlayType: "modal",
    overlayTitle: "Start Your Application",
    overlayText: "Start Your Application Apply Manually Autofill",
    overlayAutomationId: "startApplicationModal",
    overlaySelector: '[data-automation-id="startApplicationModal"]',
};
const OVERLAY_DETECTION_LISTBOX = {
    hasOverlay: true,
    overlayType: "popover",
    overlayTitle: "",
    overlayText: "New York California Texas",
    overlayAutomationId: "activeListContainer",
    overlaySelector: '[data-automation-id="activeListContainer"]',
};
// ── Data returned by the DOM extraction script (background page) ──────────────
const BACKGROUND_PAGE_DOM = {
    url: "https://workday.wd5.myworkdayjobs.com/en-US/Workday/details/Job_JR-1",
    title: "Apply | Workday",
    fields: [
        { ref: '[data-hanzi-id="1"]', label: "Search", type: "text", required: false, value: "", disabled: false, automationId: "" },
    ],
    buttons: [
        { ref: '[data-hanzi-id="10"]', label: "Apply", type: "button" },
        { ref: '[data-hanzi-id="11"]', label: "Sign In", type: "button" },
    ],
    stepTitle: undefined,
    stepNumber: undefined,
    totalSteps: undefined,
};
// ── Data returned when scoped to the startApplicationModal overlay ────────────
const OVERLAY_PAGE_DOM = {
    url: "https://workday.wd5.myworkdayjobs.com/en-US/Workday/details/Job_JR-1",
    title: "Apply | Workday",
    fields: [],
    buttons: [
        { ref: '[data-hanzi-id="20"]', label: "Autofill with Resume", type: "button" },
        { ref: '[data-hanzi-id="21"]', label: "Apply Manually", type: "button" },
        { ref: '[data-hanzi-id="22"]', label: "Use My Last Application", type: "button" },
    ],
    stepTitle: "Start Your Application",
};
// ── Data returned when scoped to the listbox overlay ─────────────────────────
const LISTBOX_DOM = {
    url: "https://workday.wd5.myworkdayjobs.com/en-US/Workday/details/Job_JR-1",
    title: "Apply | Workday",
    fields: [
        { ref: '[data-hanzi-id="30"]', label: "New York", type: "option", required: false, value: "", disabled: false, automationId: "promptOption" },
        { ref: '[data-hanzi-id="31"]', label: "California", type: "option", required: false, value: "", disabled: false, automationId: "promptOption" },
    ],
    buttons: [],
};
// ── Mock executeTool factory ──────────────────────────────────────────────────
function makeBrowser(opts) {
    return async (name, input) => {
        if (name === "javascript_tool") {
            const script = String(input.text ?? "");
            // Overlay detection script
            if (script.includes("hasOverlay") || script.includes("dialogCandidates") || script.includes("elementFromPoint")) {
                if (opts.overlay === "modal")
                    return { success: true, output: OVERLAY_DETECTION_YES };
                if (opts.overlay === "listbox")
                    return { success: true, output: OVERLAY_DETECTION_LISTBOX };
                return { success: true, output: { hasOverlay: false } };
            }
            // DOM extraction script — respond based on rootSel
            if (script.includes("__hanziNextId") || script.includes("data-hanzi-id")) {
                if (opts.overlay === "modal" && script.includes("startApplicationModal")) {
                    return { success: true, output: OVERLAY_PAGE_DOM };
                }
                if (opts.overlay === "listbox" && script.includes("activeListContainer")) {
                    return { success: true, output: LISTBOX_DOM };
                }
                // No overlay — full page extraction
                return { success: true, output: BACKGROUND_PAGE_DOM };
            }
        }
        return { success: true, output: {} };
    };
}
// ── Tests ─────────────────────────────────────────────────────────────────────
describe("active-snapshot overlay suppression", () => {
    it("suppresses the background Apply button when a modal overlay is active", async () => {
        const layer = await buildActiveSnapshot(makeBrowser({ overlay: "modal" }));
        expect(layer.hasOverlay).toBe(true);
        expect(layer.overlayTitle).toBe("Start Your Application");
        const labels = layer.buttons.map((b) => b.label.toLowerCase());
        // Background "Apply" must NOT be exposed
        expect(labels).not.toContain("apply");
        // Overlay actions ARE exposed
        expect(labels.some((l) => l.includes("apply manually"))).toBe(true);
    });
    it("exposes overlay buttons with non-empty CSS-selector refs", async () => {
        const layer = await buildActiveSnapshot(makeBrowser({ overlay: "modal" }));
        for (const btn of layer.buttons) {
            expect(btn.ref.length).toBeGreaterThan(0);
            // Refs from JS extraction are CSS selectors like [data-hanzi-id="N"]
            expect(btn.ref).toMatch(/\[data-hanzi-id=/);
        }
    });
    it("exposes the background buttons normally when no overlay is active", async () => {
        const layer = await buildActiveSnapshot(makeBrowser({ overlay: false }));
        expect(layer.hasOverlay).toBe(false);
        const labels = layer.buttons.map((b) => b.label.toLowerCase());
        expect(labels).toContain("apply");
    });
    it("scopes to listbox overlay, returns option fields with refs", async () => {
        const layer = await buildActiveSnapshot(makeBrowser({ overlay: "listbox" }));
        expect(layer.hasOverlay).toBe(true);
        // listbox extraction returns fields (option entries), not background form fields
        expect(layer.fields.length).toBeGreaterThan(0);
        expect(layer.fields[0].ref).toMatch(/\[data-hanzi-id=/);
        // Background "Apply" button not present
        const labels = layer.buttons.map((b) => b.label.toLowerCase());
        expect(labels).not.toContain("apply");
    });
    /**
     * Shadow DOM fixture: a button inside a shadow root should be discoverable
     * when the extraction script uses the queryShadow helper.
     *
     * We simulate this by returning a DOM extraction result that contains a button
     * with a data-hanzi-id ref — mimicking what queryShadow would stamp on a
     * shadow-hosted element.  The test verifies the ref format is correct and
     * the snapshot exposes the button.
     */
    it("exposes buttons found inside shadow DOM (simulated via queryShadow)", async () => {
        const SHADOW_DOM_RESULT = {
            url: "https://example.com/shadow",
            title: "Shadow Page",
            fields: [
                {
                    ref: '[data-hanzi-id="50"]',
                    label: "Shadow Input",
                    type: "text",
                    required: false,
                    value: "",
                    disabled: false,
                    automationId: "",
                    isVirtualized: false,
                },
            ],
            buttons: [
                { ref: '[data-hanzi-id="51"]', label: "Shadow Button", type: "button" },
            ],
        };
        const executeTool = async (name, input) => {
            if (name === "javascript_tool") {
                const script = String(input.text ?? "");
                if (script.includes("hasOverlay") || script.includes("dialogCandidates")) {
                    return { success: true, output: { hasOverlay: false } };
                }
                // Any extraction call returns our shadow-DOM-sourced fixture
                if (script.includes("__hanziNextId") || script.includes("queryShadow")) {
                    return { success: true, output: SHADOW_DOM_RESULT };
                }
            }
            return { success: true, output: {} };
        };
        const layer = await buildActiveSnapshot(executeTool);
        // Button from shadow DOM is present and has a CSS-selector ref
        expect(layer.buttons.some((b) => b.label === "Shadow Button")).toBe(true);
        const shadowBtn = layer.buttons.find((b) => b.label === "Shadow Button");
        expect(shadowBtn.ref).toMatch(/\[data-hanzi-id="51"\]/);
        // Shadow input is present
        expect(layer.fields.some((f) => f.label === "Shadow Input")).toBe(true);
    });
    /**
     * Overlay coverage: when a page button is covered by an overlay, the active
     * snapshot must expose ONLY the overlay actions, not the covered button.
     * This is the "overlay-first" invariant: the background page's primary action
     * (Apply) must not appear when an overlay is present.
     */
    it("overlay-first: covered page buttons are not exposed to the orchestrator", async () => {
        // Modal active — the "Apply" button on the background page is covered.
        const layer = await buildActiveSnapshot(makeBrowser({ overlay: "modal" }));
        expect(layer.hasOverlay).toBe(true);
        // The orchestrator must never see "Apply" while overlay is active
        const allLabels = [...layer.buttons, ...layer.fields].map((x) => x.label.toLowerCase());
        expect(allLabels.some((l) => l === "apply")).toBe(false);
        // The overlay's own submit button is found (applies to overlay scope)
        expect(layer.buttons.some((b) => /apply manually/i.test(b.label))).toBe(true);
    });
});
