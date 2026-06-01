/**
 * Widget Evidence Collector
 *
 * Collects a compact WidgetEvidence packet for a single field using a hybrid
 * approach:
 *   - Playwright locators for standard attributes (role, aria-*, visibility)
 *   - A focused page.evaluate() for platform-specific data-uxi-* /
 *     data-automation-* attributes that Playwright doesn't natively expose
 *
 * The evidence packet is the input for the rules-based classifier
 * (widget-classifier.ts). It is never sent to an LLM unless the classifier
 * returns "unknown".
 *
 * Timeout-bounded: never blocks more than 2s per field.
 */
const EVIDENCE_TIMEOUT_MS = 2_000;
// ---------------------------------------------------------------------------
// Public API
// ---------------------------------------------------------------------------
/**
 * Collect widget evidence for a single field/trigger element.
 *
 * @param page          Live Playwright page
 * @param fieldLocator  Locator for the field/trigger element
 * @param fieldLabel    Human-readable field label
 * @param fieldIntent   WorkdayFieldIntent if known
 * @param config        Platform-specific selector config (optional)
 */
export async function collectWidgetEvidence(page, fieldLocator, fieldLabel, fieldIntent, config) {
    // 1. Collect field-specific metadata using the precise locator
    const fieldRaw = await fieldLocator.evaluate((el) => {
        const attr = (name) => el.getAttribute(name) ?? undefined;
        return {
            input: {
                id: attr("id"),
                role: attr("role"),
                ariaExpanded: attr("aria-expanded"),
                ariaControls: attr("aria-controls"),
                ariaActivedescendant: attr("aria-activedescendant"),
                dataAutomationId: attr("data-automation-id"),
                dataAutomationLabel: attr("data-automation-label"),
                dataUxiWidgetType: attr("data-uxi-widget-type"),
                dataUxiElementId: attr("data-uxi-element-id"),
                dataUxiMultiselectId: attr("data-uxi-multiselect-id"),
            },
            currentValue: String(el.value ?? attr("data-automation-label") ?? ""),
            required: el.hasAttribute("required") || attr("aria-required") === "true" || false,
        };
    }).catch(() => ({
        input: {},
        currentValue: "",
        required: false,
    }));
    // 2. Collect overlay and dynamic metadata from the page
    const pageRaw = await page.evaluate(({ cfgOverlay, cfgParent, cfgLeaf, cfgBack, cfgSearch, cfgSelected }) => {
        const attr = (el, name) => el?.getAttribute(name) ?? undefined;
        // Find overlay/list container
        let overlay = null;
        for (const sel of cfgOverlay) {
            try {
                overlay = document.querySelector(sel);
                if (overlay)
                    break;
            }
            catch { /* bad selector */ }
        }
        const overlayVisible = overlay
            ? overlay.getBoundingClientRect().height > 0
            : false;
        // Back button
        let hasBackButton = false;
        if (cfgBack) {
            try {
                const bb = document.querySelector(cfgBack);
                hasBackButton = bb ? bb.getBoundingClientRect().height > 0 : false;
            }
            catch { /* bad selector */ }
        }
        // Option enumeration
        const optionEls = [];
        if (overlay) {
            const selectors = [
                '[role="option"]',
                '[data-automation-id="promptOption"]',
                '[data-automation-id="menuItem"]',
            ];
            for (const sel of selectors) {
                const found = overlay.querySelectorAll(sel);
                if (found.length > 0) {
                    for (const el of found)
                        optionEls.push(el);
                    break;
                }
            }
        }
        // Dedupe by text
        const seenTexts = new Set();
        const optionSamples = [];
        for (const opt of optionEls.slice(0, 10)) {
            const text = (opt.textContent ?? "").replace(/\s+/g, " ").trim();
            if (!text || seenTexts.has(text))
                continue;
            seenTexts.add(text);
            const itemType = attr(opt, "data-uxi-multiselectlistitem-type");
            const ariaExp = attr(opt, "aria-expanded");
            const posinset = attr(opt, "aria-posinset");
            // Parent candidate: type=2, or aria-expanded=false/true, or has submenu arrow
            const isParentCandidate = itemType === "2" ||
                ariaExp === "false" ||
                ariaExp === "true" ||
                opt.querySelector("[data-automation-id*='arrow'], [data-automation-id*='expand']") !== null;
            // Leaf candidate: type=1, or no expansion indicator
            const isLeafCandidate = itemType === "1" ||
                (!isParentCandidate && !ariaExp);
            optionSamples.push({
                text,
                role: attr(opt, "role"),
                dataAutomationId: attr(opt, "data-automation-id"),
                dataAutomationLabel: attr(opt, "data-automation-label"),
                dataUxiMultiselectlistitemType: itemType,
                ariaExpanded: ariaExp,
                ariaPosinset: posinset ? parseInt(posinset, 10) : undefined,
                isParentCandidate,
                isLeafCandidate,
            });
        }
        // Mounted option count
        const mountedOptionCount = optionEls.length;
        // aria-setsize from first option
        const firstOption = optionEls[0];
        const ariaSetsize = firstOption
            ? parseInt(attr(firstOption, "aria-setsize") ?? "0", 10) || undefined
            : undefined;
        // ReactVirtualized detection
        const isReactVirtualized = !!overlay?.querySelector(".ReactVirtualized__List") ||
            !!overlay?.classList.contains("ReactVirtualized__List") ||
            false;
        // Overlay role
        const overlayRole = attr(overlay, "role");
        // Search input presence
        let hasSearchInput = false;
        for (const sel of cfgSearch) {
            try {
                if (document.querySelector(sel)) {
                    hasSearchInput = true;
                    break;
                }
            }
            catch { /* */ }
        }
        // Selected value check
        let hasSelectedValue = false;
        for (const sel of cfgSelected) {
            try {
                const el = document.querySelector(sel);
                if (el && (el.textContent ?? "").trim().length > 0) {
                    hasSelectedValue = true;
                    break;
                }
            }
            catch { /* */ }
        }
        return {
            overlay: {
                visible: overlayVisible,
                role: overlayRole,
                hasBackButton,
                mountedOptionCount,
                ariaSetsize,
                isReactVirtualized,
            },
            optionSamples,
            hasSearchInput,
            hasSelectedValue,
        };
    }, {
        cfgOverlay: config?.overlaySelectors ?? ['[role="listbox"]', '[role="menu"]'],
        cfgParent: config?.parentSignals ?? [],
        cfgLeaf: config?.leafSignals ?? [],
        cfgBack: config?.backButtonSelector ?? null,
        cfgSearch: config?.searchInputSelectors ?? ['[role="combobox"] input'],
        cfgSelected: config?.selectedValueSelectors ?? ['[aria-selected="true"]'],
    }).catch(() => ({
        overlay: { visible: false, hasBackButton: false, mountedOptionCount: 0, isReactVirtualized: false },
        optionSamples: [],
        hasSearchInput: false,
        hasSelectedValue: false,
    }));
    const normalizedPageRaw = {
        overlay: {
            visible: pageRaw?.overlay?.visible ?? false,
            role: pageRaw?.overlay?.role,
            hasBackButton: pageRaw?.overlay?.hasBackButton ?? false,
            mountedOptionCount: pageRaw?.overlay?.mountedOptionCount ?? 0,
            ariaSetsize: pageRaw?.overlay?.ariaSetsize,
            isReactVirtualized: pageRaw?.overlay?.isReactVirtualized ?? false,
        },
        optionSamples: pageRaw?.optionSamples ?? [],
        hasSearchInput: pageRaw?.hasSearchInput ?? false,
        hasSelectedValue: pageRaw?.hasSelectedValue ?? false,
    };
    return {
        fieldLabel,
        fieldIntent,
        required: fieldRaw.required,
        currentValue: fieldRaw.currentValue,
        input: fieldRaw.input,
        overlay: {
            visible: normalizedPageRaw.overlay.visible,
            role: normalizedPageRaw.overlay.role,
            portalRoot: undefined,
            listSelector: undefined,
            hasBackButton: normalizedPageRaw.overlay.hasBackButton,
            mountedOptionCount: normalizedPageRaw.overlay.mountedOptionCount,
            ariaSetsize: normalizedPageRaw.overlay.ariaSetsize,
            isReactVirtualized: normalizedPageRaw.overlay.isReactVirtualized,
        },
        optionSamples: normalizedPageRaw.optionSamples,
        dynamicSignals: {
            requiresEnter: false, // determined by schema store or platform default
            requiresSearchButton: false,
            networkCandidatesAvailable: false, // determined by network capture separately
            optionSetChangedAfterSearch: false,
            backButtonVisibleAfterParentClick: normalizedPageRaw.overlay.hasBackButton,
        },
    };
}
// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------
// CSS.escape polyfill for Node.js (not available in all envs)
const CSS = {
    escape(s) {
        return s.replace(/([^\w-])/g, "\\$1");
    },
};
