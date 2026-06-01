/**
 * Widget Negative Memory
 *
 * Tracks which widget resolution strategies have already failed for a given
 * (platform, fieldLabel) pair during the current run.
 *
 * This is intentionally in-memory only with no disk persistence:
 *   - Per-run isolation prevents stale blacklists from blocking strategies
 *     that might work again (different network speed, different widget state).
 *   - Cross-run endpoint learning is already handled by WidgetSchemaStore.
 *
 * Before attempting a strategy, the resolver checks this store and skips any
 * strategy already marked as failed for that widget in this run.
 */
/** Observable decision points in resolveViaClickCatchLearn. */
export type WidgetStrategy = 
/** Typed search text + pressed Enter → no network response or no match. */
"search_with_enter"
/** Typed search text without pressing Enter → no response or no match. */
 | "search_without_enter"
/** The initial click/focus step failed — element not clickable. */
 | "click_open_only"
/** Virtual list scroll-scan fell through without finding the target. */
 | "virtual_list_scan";
export interface NegativeMemoryEntry {
    platform: string;
    fieldLabel: string;
    failedStrategies: Set<WidgetStrategy>;
    failCount: number;
    lastFailedAt: string;
}
export declare class NegativeMemory {
    private readonly entries;
    private static key;
    /** Record that a strategy failed for a widget in this run. */
    recordFailure(platform: string, fieldLabel: string, strategy: WidgetStrategy): void;
    /**
     * Returns true if the given strategy has already failed for this widget
     * during the current run.
     */
    hasStrategyFailed(platform: string, fieldLabel: string, strategy: WidgetStrategy): boolean;
    /**
     * Returns the full set of failed strategies for a widget,
     * or an empty Set if none have been recorded.
     */
    getFailedStrategies(platform: string, fieldLabel: string): Set<WidgetStrategy>;
    /** Full entry for diagnostics, or undefined. */
    getEntry(platform: string, fieldLabel: string): NegativeMemoryEntry | undefined;
    /** Reset all state — call between runs if the same instance is reused. */
    clear(): void;
    /** Number of distinct widgets that have at least one failure recorded. */
    get size(): number;
}
