/**
 * Local-Runner Mode Architecture — shared types
 *
 * Webwright-style learning local runner. The LLM is the developer/recipe-writer
 * brain (discovery + repair); the deterministic runtime executes and verifies.
 *
 * These types define the seams that make the mode router testable without a
 * real browser or a real LLM:
 *   - DeveloperBrain   — the LLM abstraction (discover / repair). Fakeable.
 *   - ModeDeps         — the dependencies the state machine drives. Fakeable.
 *
 * The underlying Recipe / RecipeStore live in browser-agent (types.ts /
 * recipes/store.ts) and are reused, not duplicated.
 */
export const ALL_MODES = ["auto", "discover", "recipe", "repair", "orchestrator", "explore", "autopilot"];
/** Parse a --mode value, defaulting to "auto" for missing/invalid input. */
export function parseMode(raw) {
    const v = (raw ?? "").trim().toLowerCase();
    return ALL_MODES.includes(v) ? v : "auto";
}
// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------
/** Blocker error codes that are safety-sensitive — never auto-repair these. */
export const SAFETY_BLOCKER_CODES = new Set([
    "FINAL_SUBMIT_CONFIRMATION_REQUIRED",
    "SENSITIVE_DATA_REQUIRED",
    "AUTH_REQUIRED",
    "USER_INPUT_REQUIRED",
    "EMAIL_CREDENTIALS_REQUIRED",
]);
export function isSafetyBlocker(blocker) {
    return !!blocker && SAFETY_BLOCKER_CODES.has(blocker.errorCode);
}
export function nowIso() {
    return new Date().toISOString();
}
