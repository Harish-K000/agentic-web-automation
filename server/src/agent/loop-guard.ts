/**
 * agent/loop-guard.ts — prevent the loop from repeating the same failing action.
 *
 * Tracks (pageKey, actionKey) → failCount. Fires a LOOP_GUARD_STOPPED blocker
 * after MAX_FAIL_FOR_SAME_ACTION failures on the same (page state, action).
 *
 * Ported from browser-agent/loop-guard.ts — same logic, own type imports.
 * Pure, no I/O — easy to unit-test.
 */

import type { BlockerInfo, GuardAction, LoopGuardEntry } from "./types.js";

const MAX_FAIL = 2;

export class LoopGuard {
  private entries = new Map<string, LoopGuardEntry>();
  private lastPageKey = "";

  check(pageKey: string, action: GuardAction): BlockerInfo | null {
    if (this.lastPageKey !== "" && pageKey !== this.lastPageKey) {
      this.entries.clear();
    }
    this.lastPageKey = pageKey;

    const ak = actionKey(action);
    const k = `${pageKey}:${ak}`;
    const fails = this.entries.get(k)?.failCount ?? 0;

    if (fails >= MAX_FAIL) {
      return {
        errorCode: "LOOP_GUARD_STOPPED",
        message:
          `Action "${action.tool}"${action.label ? ` on "${action.label}"` : ""} ` +
          `has already failed ${fails} time(s) on this page state. ` +
          `Stopping to avoid an infinite loop.`,
        field: action.label,
      };
    }
    return null;
  }

  record(pageKey: string, action: GuardAction, succeeded: boolean, errorCode?: string): void {
    const ak = actionKey(action);
    const k = `${pageKey}:${ak}`;
    if (succeeded) {
      this.entries.delete(k);
    } else {
      const prev = this.entries.get(k);
      this.entries.set(k, {
        layerKey: pageKey,
        actionKey: ak,
        failCount: (prev?.failCount ?? 0) + 1,
        lastErrorCode: errorCode,
      });
    }
  }

  reset(): void {
    this.entries.clear();
    this.lastPageKey = "";
  }
}

function actionKey(a: GuardAction): string {
  const parts = [a.tool];
  if (a.label) parts.push(a.label.toLowerCase().replace(/\s+/g, "_").slice(0, 60));
  if (a.value) parts.push(a.value.slice(0, 60));
  return parts.join("|");
}
