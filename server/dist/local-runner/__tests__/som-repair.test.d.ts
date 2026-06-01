/**
 * Tests for Set-of-Mark vision repair (local Playwright runner only).
 *
 * The page-side overlay generation is exercised by a browser-gated test where
 * available; the pure rule (isMarkable), decision parsing/validation, the loop
 * guard + negative memory, and the repair orchestration are tested with fakes
 * (no browser, no LLM).
 */
export {};
