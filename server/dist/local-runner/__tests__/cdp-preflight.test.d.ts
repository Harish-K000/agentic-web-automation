/**
 * Tests for the Chrome attach preflight (cdp.ts). The local runner never
 * launches its own browser — it attaches to an existing Chrome started with
 * --remote-debugging-port — so an unreachable Chrome must produce a clear,
 * actionable error and the chosen target must be a real page (not a hidden one).
 */
export {};
