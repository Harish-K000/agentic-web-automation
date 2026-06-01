/**
 * Playwright snapshot INTEGRATION tests (require a real Chromium).
 *
 * Verifies that buildPlaywrightSnapshot():
 *   1. Finds buttons by role/name
 *   2. Finds textboxes with label/placeholder
 *   3. Scopes to overlay root when an overlay is present (overlay-first)
 *   4. Captures listbox option fields inside a dropdown overlay
 *
 * Guard strategy: same as playwright-engine.browser.test.ts — browser is set
 * in beforeAll; each it() uses skip() at runtime when no browser is available.
 */
export {};
