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
// Types
// ---------------------------------------------------------------------------

/** Observable decision points in resolveViaClickCatchLearn. */
export type WidgetStrategy =
  /** Typed search text + pressed Enter → no network response or no match. */
  | "search_with_enter"
  /** Typed search text without pressing Enter → no response or no match. */
  | "search_without_enter"
  /** The initial click/focus step failed — element not clickable. */
  | "click_open_only"
  /** Virtual list scroll-scan fell through without finding the target. */
  | "virtual_list_scan";

export interface NegativeMemoryEntry {
  platform: string;
  fieldLabel: string;                  // normalized
  failedStrategies: Set<WidgetStrategy>;
  failCount: number;
  lastFailedAt: string;                // ISO timestamp
}

// ---------------------------------------------------------------------------
// NegativeMemory class
// ---------------------------------------------------------------------------

export class NegativeMemory {
  private readonly entries = new Map<string, NegativeMemoryEntry>();

  private static key(platform: string, fieldLabel: string): string {
    return `${platform}::${normalizeLabel(fieldLabel)}`;
  }

  /** Record that a strategy failed for a widget in this run. */
  recordFailure(
    platform: string,
    fieldLabel: string,
    strategy: WidgetStrategy
  ): void {
    const k = NegativeMemory.key(platform, fieldLabel);
    const existing = this.entries.get(k);
    if (existing) {
      existing.failedStrategies.add(strategy);
      existing.failCount++;
      existing.lastFailedAt = new Date().toISOString();
    } else {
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
  hasStrategyFailed(
    platform: string,
    fieldLabel: string,
    strategy: WidgetStrategy
  ): boolean {
    const entry = this.entries.get(NegativeMemory.key(platform, fieldLabel));
    return entry?.failedStrategies.has(strategy) ?? false;
  }

  /**
   * Returns the full set of failed strategies for a widget,
   * or an empty Set if none have been recorded.
   */
  getFailedStrategies(
    platform: string,
    fieldLabel: string
  ): Set<WidgetStrategy> {
    return (
      this.entries.get(NegativeMemory.key(platform, fieldLabel))
        ?.failedStrategies ?? new Set()
    );
  }

  /** Full entry for diagnostics, or undefined. */
  getEntry(platform: string, fieldLabel: string): NegativeMemoryEntry | undefined {
    return this.entries.get(NegativeMemory.key(platform, fieldLabel));
  }

  /** Reset all state — call between runs if the same instance is reused. */
  clear(): void {
    this.entries.clear();
  }

  /** Number of distinct widgets that have at least one failure recorded. */
  get size(): number {
    return this.entries.size;
  }
}
