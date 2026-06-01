/**
 * Tests for deterministic Playwright tab selection (matchPreferredPage). The
 * local runner opens a NEW visible tab via /json/new and must attach to THAT
 * tab — not an older same-host tab — even when several Workday tabs are open.
 */
export {};
