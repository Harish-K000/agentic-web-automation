/**
 * Widget State Wait Helpers
 *
 * After each structural action in a widget resolver (opening a dropdown,
 * clicking a parent option, typing a search query), the engine must wait for
 * a real state signal rather than a fixed sleep.
 *
 * This module provides:
 *   - waitForSelectorVisible(): wraps Playwright's waitForSelector
 *   - waitForWidgetState(): polls a compound predicate with timeout
 *   - settleAfterStateChange(): small post-animation delay
 *
 * Fixed sleeps are allowed ONLY after an explicit state wait has succeeded.
 */

import type { Page } from "playwright-core";

const DEFAULT_TIMEOUT_MS = 3_000;
const DEFAULT_POLL_INTERVAL_MS = 80;
const DEFAULT_SETTLE_MS = 150;

// ---------------------------------------------------------------------------
// Public API
// ---------------------------------------------------------------------------

/**
 * Wait for a single CSS selector to become visible in the page.
 * Returns `true` if the selector was found before timeout, `false` otherwise.
 * Never throws.
 */
export async function waitForSelectorVisible(
  page: Page,
  selector: string,
  timeoutMs: number = DEFAULT_TIMEOUT_MS
): Promise<boolean> {
  try {
    await page.waitForSelector(selector, { state: "visible", timeout: timeoutMs });
    return true;
  } catch {
    return false;
  }
}

/**
 * Wait for a compound state predicate to become true.
 * Polls the predicate at regular intervals until it returns `true` or
 * the timeout elapses.
 *
 * Use this for complex conditions like:
 *   - "back button is visible AND option set changed"
 *   - "list generation key changed OR aria-expanded flipped"
 *
 * Returns `true` if the predicate became true before timeout.
 * Never throws — predicate errors count as `false`.
 */
export async function waitForWidgetState(
  page: Page,
  predicate: () => Promise<boolean>,
  timeoutMs: number = DEFAULT_TIMEOUT_MS,
  pollIntervalMs: number = DEFAULT_POLL_INTERVAL_MS
): Promise<boolean> {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    try {
      if (await predicate()) return true;
    } catch {
      // predicate threw — treat as false, try again
    }
    await page.waitForTimeout(pollIntervalMs);
  }
  return false;
}

/**
 * Small settle delay after a state change to allow CSS transitions / React
 * re-renders to complete. This is ONLY called after an explicit state wait
 * has already succeeded — never as the sole synchronization mechanism.
 */
export async function settleAfterStateChange(
  page: Page,
  settleMs: number = DEFAULT_SETTLE_MS
): Promise<void> {
  await page.waitForTimeout(settleMs);
}
