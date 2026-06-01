/**
 * Tests for Click + Catch + Learn widget resolver.
 *
 * Pure-function tests (no real browser):
 *   - network-capture: candidate extraction, redaction, traversal
 *   - widget-schema-store: CRUD, scoring, deprioritization
 *   - widget-resolver: ranking, ambiguity guard, commit check, learning
 *   - service-worker nudge strings: must not reference low-level tools
 *
 * The resolver flow tests use a fake NetworkCapture that bypasses the
 * Playwright response listener and injects pre-built candidates directly,
 * letting us exercise the fuzzy-rank + commit + learn path in full without
 * a real browser.
 */
export {};
