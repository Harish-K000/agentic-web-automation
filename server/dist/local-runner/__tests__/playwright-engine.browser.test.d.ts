/**
 * Playwright engine INTEGRATION tests (require a real Chromium).
 *
 * These exercise the PlaywrightBrowser engine against live fixtures:
 *   - open shadow DOM fill / click / select
 *   - overlay-first: a covered button must NOT be clicked (structured blocker)
 *   - closed shadow DOM: surfaced as a clear limitation, not a crash
 *
 * Guard strategy: `browser` is set in `beforeAll`. Each `it` body calls
 * `skip()` at RUNTIME when `browser` is still null — this works correctly
 * because `beforeAll` always executes before the test body, unlike
 * `describe.skipIf` which is evaluated at module-collection time (before
 * beforeAll runs) and therefore always sees browser===null.
 *
 * playwright-core ships no bundled browser. We try chrome → msedge →
 * chromium executable in that order. If none is launchable the whole suite
 * is skipped with a clear console note.
 */
export {};
