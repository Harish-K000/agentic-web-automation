/**
 * Playwright Local-Runner Engine
 *
 * A second local-runner engine (alongside the raw-CDP `LocalBrowser`) that
 * drives the SAME Chrome instance through Playwright over CDP
 * (`chromium.connectOverCDP`). This needs no bundled browser download — it
 * attaches to the Chrome the local runner already launches with
 * `--remote-debugging-port`, so behaviour can be compared 1:1 with the CDP
 * engine.
 *
 * It implements the exact internal tool surface the BrowserAgentRuntime /
 * orchestrator call:
 *   navigate · javascript_tool · form_input · computer · select_option ·
 *   file_upload · screenshot
 *
 * Design principles (Playwright actionability + locators, see
 * https://playwright.dev/docs/actionability and /docs/locators):
 *   - Deterministic actions go through Playwright LOCATORS, never raw coords
 *     when a ref/role/label is available.
 *   - Playwright's built-in actionability (visible · stable · receives-events ·
 *     enabled · editable) gates every click/fill/select. We do NOT force by
 *     default. When an element is covered/disabled/detached/ambiguous, we
 *     return a STRUCTURED blocker (reason + candidate overlay + suggested
 *     semantic next action) — never "call read_page".
 *   - `javascript_tool` runs perception scripts (active-snapshot extraction,
 *     overlay detection, virtual-list scanning, verification) via
 *     `page.evaluate`, exactly like the CDP engine's Runtime.evaluate.
 *   - Open shadow DOM is pierced automatically by Playwright locators. Closed
 *     shadow roots are NOT supported by Playwright — we report a clear
 *     structured limitation instead of pretending.
 *
 * Stagehand-style separation is preserved at the runtime layer: observe
 * (active-snapshot) · act (these locator actions) · extract (structured
 * snapshot / verification). This file is the "act" engine.
 */
import { type Page } from "playwright-core";
import type { LowLevelToolResult } from "../browser-agent/types.js";
export interface PlaywrightBrowserOptions {
    /** CDP endpoint, e.g. http://localhost:9222 */
    cdpEndpoint: string;
    /** Optional sink for screenshots (base64 jpeg). */
    screenshotSink?: (base64: string) => Promise<void> | void;
    /** Per-action actionability timeout (ms). Short so blocked elements fail fast. */
    actionTimeoutMs?: number;
    /**
     * When set, init() selects the existing page whose URL matches this (the new
     * visible tab opened via /json/new), so we control the tab the user sees —
     * not an unexpected background target.
     */
    preferUrl?: string;
}
export declare class PlaywrightBrowser {
    private opts;
    private browser?;
    private page;
    private actionTimeout;
    constructor(opts: PlaywrightBrowserOptions);
    init(): Promise<void>;
    /**
     * Find the page that corresponds to the new visible tab opened for `want`.
     * Deterministic: exact URL → same path+query → (last resort) sole same-host
     * tab. Multiple same-host tabs with no exact/path match → structured error
     * (never silently grab an arbitrary old tab).
     */
    private findPageByUrl;
    /** For tests / comparison: inject a pre-made Page (e.g. a launched chromium). */
    setPage(page: Page): void;
    /** Expose the live Playwright Page so callers (engine-runner) can build a
     *  Playwright-native snapshotFn bound to the same page. */
    getPage(): Page;
    close(): Promise<void>;
    executeTool(tool: string, input: Record<string, any>): Promise<LowLevelToolResult>;
    private navigate;
    private javascriptTool;
    private formInput;
    private computer;
    private selectOption;
    private fileUpload;
    private screenshot;
    /**
     * Build a structured blocker when a Playwright action fails actionability.
     * Detects whether an overlay is covering the target and returns a semantic
     * next-action hint. Never tells the LLM to "call read_page".
     */
    private actionabilityBlocker;
}
/**
 * Deterministically choose which open tab corresponds to the new visible tab
 * opened for `want`. Pure + testable (operates on a list of URL strings).
 *
 * Priority:
 *   1. Exact URL (raw or normalized origin+path+query).
 *   2. Same pathname+query AND same host (e.g. differs only by hash).
 *   3. Sole same-host tab (only when allowHostFallback).
 * If multiple same-host tabs remain with no exact/path match → `ambiguous`
 * (caller must NOT pick arbitrarily).
 *
 * Returns `{ index }`, `{ ambiguous: string[] }`, or `undefined` (no match yet).
 */
export declare function matchPreferredPage(urls: string[], want: string, opts?: {
    allowHostFallback?: boolean;
}): {
    index: number;
} | {
    ambiguous: string[];
} | undefined;
