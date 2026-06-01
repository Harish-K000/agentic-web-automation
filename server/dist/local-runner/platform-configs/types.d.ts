/**
 * Platform Widget Config — Types
 *
 * Defines the per-platform configuration that generic widget resolvers consult
 * for CSS selectors, hierarchy signals, and search behavior. The resolvers
 * themselves are platform-agnostic; all platform-specific knowledge lives here.
 */
export interface PlatformWidgetConfig {
    /** Selectors for search/filter input fields inside dropdown overlays. */
    searchInputSelectors: string[];
    /** Selectors for option elements inside a list/listbox. */
    optionSelectors: string[];
    /** Selectors that identify parent/folder rows in hierarchical dropdowns. */
    parentSignals: string[];
    /** Selectors that identify leaf (selectable) rows in hierarchical dropdowns. */
    leafSignals: string[];
    /** Selector for the back button that appears after entering a submenu. */
    backButtonSelector?: string;
    /** Selectors for the overlay/list container. */
    overlaySelectors: string[];
    /** Selectors for elements that confirm a value was committed. */
    selectedValueSelectors: string[];
    /**
     * Maps common profile values (lowercased) to an ordered list of parent
     * category hints for hierarchical select navigation.
     * Used primarily for "How Did You Hear About Us?" source fields.
     *
     * Example: { "indeed": ["Job Board", "Job Site", "Career Site"] }
     */
    sourceParentHints?: Record<string, string[]>;
    /**
     * Platform-specific behaviors for remote-search resolution logic.
     */
    searchBehavior?: {
        defaultRequiresEnter?: boolean;
        searchButtonSelectors?: string[];
        optionSettleTimeoutMs?: number;
        searchSettleMs?: number;
    };
}
