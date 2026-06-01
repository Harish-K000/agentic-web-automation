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
import { normalizeLabel } from "./widget-schema-store.js";
// ---------------------------------------------------------------------------
// NegativeMemory class
// ---------------------------------------------------------------------------
export class NegativeMemory {
    entries = new Map();
    static key(platform, fieldLabel) {
        return `${platform}::${normalizeLabel(fieldLabel)}`;
    }
    /** Record that a strategy failed for a widget in this run. */
    recordFailure(platform, fieldLabel, strategy) {
        const k = NegativeMemory.key(platform, fieldLabel);
        const existing = this.entries.get(k);
        if (existing) {
            existing.failedStrategies.add(strategy);
            existing.failCount++;
            existing.lastFailedAt = new Date().toISOString();
        }
        else {
            this.entries.set(k, {
                platform,
                fieldLabel: normalizeLabel(fieldLabel),
                failedStrategies: new Set([strategy]),
                failCount: 1,
                lastFailedAt: new Date().toISOString(),
            });
        }
    }
    /**
     * Returns true if the given strategy has already failed for this widget
     * during the current run.
     */
    hasStrategyFailed(platform, fieldLabel, strategy) {
        const entry = this.entries.get(NegativeMemory.key(platform, fieldLabel));
        return entry?.failedStrategies.has(strategy) ?? false;
    }
    /**
     * Returns the full set of failed strategies for a widget,
     * or an empty Set if none have been recorded.
     */
    getFailedStrategies(platform, fieldLabel) {
        return (this.entries.get(NegativeMemory.key(platform, fieldLabel))
            ?.failedStrategies ?? new Set());
    }
    /** Full entry for diagnostics, or undefined. */
    getEntry(platform, fieldLabel) {
        return this.entries.get(NegativeMemory.key(platform, fieldLabel));
    }
    /** Reset all state — call between runs if the same instance is reused. */
    clear() {
        this.entries.clear();
    }
    /** Number of distinct widgets that have at least one failure recorded. */
    get size() {
        return this.entries.size;
    }
}
