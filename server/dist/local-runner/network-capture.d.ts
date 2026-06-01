/**
 * Network Capture — Click + Catch + Learn
 *
 * Intercepts Playwright XHR/fetch JSON responses that arrive after a widget
 * interaction (click, type, Enter). Extracts normalized option candidates from
 * the response bodies without exposing raw API data, headers, cookies, or
 * authentication tokens to the LLM.
 *
 * Security guarantees:
 *   - Headers / cookies / auth tokens are NEVER captured or logged.
 *   - Sensitive-looking fields (token, secret, password, auth, key, session…)
 *     are redacted in the normalized output.
 *   - Raw response bodies are parsed in-process and then discarded; only the
 *     normalized candidate list (label + opaque id) is propagated.
 *   - URL patterns are stripped of query strings and have ID-like segments
 *     replaced with `<id>` for schema storage; exact URLs are not logged.
 */
import type { Page } from "playwright-core";
/** Redact any key whose name contains a sensitive substring. Recursive. */
export declare function redactSensitive(obj: unknown, depth?: number): unknown;
/** Does this object look like a single selectable option? */
export declare function isOptionLike(obj: unknown): obj is Record<string, unknown>;
export declare function detectLabelField(obj: Record<string, unknown>): string | null;
export declare function detectValueField(obj: Record<string, unknown>): string | null;
export interface NetworkCandidate {
    label: string;
    value: string;
    source: "network";
    responseUrlPattern: string;
    score?: number;
}
export interface CapturedResponse {
    urlPattern: string;
    candidates: NetworkCandidate[];
    labelField: string;
    valueField: string;
    /** Dot-path inside the JSON where the option array was found. */
    candidatePath: string;
}
/** Extract a CapturedResponse from a direct option array, or null if not applicable. */
export declare function extractCandidatesFromArray(arr: unknown[], urlPattern: string, path: string): CapturedResponse | null;
/** Recursively walk a parsed JSON response looking for option arrays. */
export declare function traverseForCandidateArrays(obj: unknown, urlPattern: string, path?: string, depth?: number): CapturedResponse[];
/**
 * Lightweight response capture that hooks Playwright's `response` event.
 * Start before the action, stop after waiting for results to settle.
 *
 * Usage:
 *   const capture = new NetworkCapture(page);
 *   capture.start();
 *   await doAction();
 *   await page.waitForTimeout(600);
 *   const results = capture.stop();
 */
export declare class NetworkCapture {
    private readonly page;
    private _captured;
    private _active;
    private _listener?;
    constructor(page: Page);
    start(): void;
    stop(): CapturedResponse[];
    get results(): readonly CapturedResponse[];
}
