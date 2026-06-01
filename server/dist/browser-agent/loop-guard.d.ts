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
import type { SemanticAction, BlockerInfo } from "./types.js";
export declare class LoopGuard {
    private entries;
    private lastLayerKey;
    /**
     * Called before executing a semantic action.
     * Returns a BlockerInfo if the action should be stopped, or null to proceed.
     */
    check(layerKey: string, action: SemanticAction): BlockerInfo | null;
    /** Called after an action completes — record success or failure. */
    record(layerKey: string, action: SemanticAction, succeeded: boolean, errorCode?: BlockerInfo["errorCode"]): void;
    /** Reset everything — e.g. when the session is re-used for a new task. */
    reset(): void;
    /** Current fail count for a specific action (for debugging). */
    getFailCount(layerKey: string, action: SemanticAction): number;
}
