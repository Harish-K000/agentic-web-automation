/**
 * Loop Guard
 *
 * Tracks (layerKey, actionKey) → failCount so the orchestrator never repeats
 * the exact same failing semantic action on the same page state twice.
 *
 * Rules:
 *   – failCount >= 2 on the same (layer, action) ⟹ return LOOP_GUARD_STOPPED
 *   – An action that succeeds resets its counter
 *   – Navigating to a different URL/fingerprint resets all counters
 *
 * This is pure, no I/O — easy to unit test.
 */

import type {
  SemanticAction,
  LoopGuardEntry,
  BlockerInfo,
} from "./types.js";

const MAX_FAIL_FOR_SAME_ACTION = 2;

export class LoopGuard {
  private entries: Map<string, LoopGuardEntry> = new Map();
  private lastLayerKey = "";

  /**
   * Called before executing a semantic action.
   * Returns a BlockerInfo if the action should be stopped, or null to proceed.
   */
  check(layerKey: string, action: SemanticAction): BlockerInfo | null {
    if (this.lastLayerKey !== "" && layerKey !== this.lastLayerKey) {
      // Navigating to a different URL/fingerprint resets all counters — prior
      // loop state is no longer relevant on a new page state.
      this.entries.clear();
    }
    this.lastLayerKey = layerKey;

    const aKey = actionKey(action);
    const key = `${layerKey}:${aKey}`;
    const entry = this.entries.get(key);
    const failCount = entry?.failCount ?? 0;

    if (failCount >= MAX_FAIL_FOR_SAME_ACTION) {
      return {
        errorCode: "LOOP_GUARD_STOPPED",
        message:
          `Semantic action "${action.type}" on field "${action.fieldLabel ?? action.value ?? "(primary)"}" ` +
          `has already failed ${failCount} time(s) in this page state. ` +
          `Stopping to avoid an infinite loop. ` +
          `Consider asking the user or returning the page state as-is.`,
        field: action.fieldLabel,
      };
    }

    return null;
  }

  /** Called after an action completes — record success or failure. */
  record(
    layerKey: string,
    action: SemanticAction,
    succeeded: boolean,
    errorCode?: BlockerInfo["errorCode"]
  ): void {
    const aKey = actionKey(action);
    const key = `${layerKey}:${aKey}`;
    if (succeeded) {
      this.entries.delete(key);
    } else {
      const existing = this.entries.get(key);
      this.entries.set(key, {
        layerKey,
        actionKey: aKey,
        failCount: (existing?.failCount ?? 0) + 1,
        lastErrorCode: errorCode,
      });
    }
  }

  /** Reset everything — e.g. when the session is re-used for a new task. */
  reset(): void {
    this.entries.clear();
    this.lastLayerKey = "";
  }

  /** Current fail count for a specific action (for debugging). */
  getFailCount(layerKey: string, action: SemanticAction): number {
    const key = `${layerKey}:${actionKey(action)}`;
    return this.entries.get(key)?.failCount ?? 0;
  }
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function actionKey(action: SemanticAction): string {
  // Keys should be stable: same type + same field + same value = same key.
  // Drop position/ref that can churn across DOM mutations.
  const parts: string[] = [action.type];
  if (action.fieldLabel) parts.push(action.fieldLabel.toLowerCase().replace(/\s+/g, "_"));
  if (action.value) parts.push(action.value.slice(0, 60));
  if (action.searchText) parts.push(`s:${action.searchText.slice(0, 30)}`);
  return parts.join("|");
}
