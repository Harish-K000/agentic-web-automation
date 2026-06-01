/**
 * Widget Resolver — Click + Catch + Learn
 *
 * Orchestrates the full flow for complex typeahead / search-prompt dropdowns
 * (e.g. Workday school/company/degree prompt fields) using Playwright-native
 * network interception rather than LLM DOM scraping:
 *
 *   1. Click/open the widget (Playwright locator actionability).
 *   2. Start network capture before the action that triggers the search request.
 *   3. Type search text.
 *   4. Press Enter if required (consulting negative memory first).
 *   5. Catch relevant JSON responses.
 *   6. Parse response bodies into normalized option candidates.
 *   7. Apply per-intent matching policy (not a single global threshold).
 *   8. If confident: click the matching VISIBLE UI option to commit state.
 *   9. Verify the field value committed.
 *  10. Save the learned endpoint/schema pattern.
 *  11. Write a selection log entry (what was available, chosen, score, policy).
 *  12. If ambiguous or policy-blocked: return structured error with candidates.
 *  13. If no network candidates: return NO_NETWORK_CANDIDATES for fallback.
 *
 * Per-intent matching policies (matching-policy.ts):
 *   - phoneCountryCode: exact_or_alias + required numeric-code token
 *   - EEO / authorization: configured_only — no fuzzy guessing
 *   - degree: fuzzy_medium (0.70 threshold)
 *   - school / company / fieldOfStudy: fuzzy_high (0.82)
 *   - default: fuzzy_high
 *
 * Negative memory (negative-memory.ts):
 *   - If search_with_enter previously failed, skip Enter this run.
 *   - Prevents retrying known-failing strategies per widget.
 *
 * Selection log (selection-log.ts):
 *   - Written after every resolution attempt (success or failure).
 *   - Contains only label + score for candidates — no raw API values.
 *
 * Security:
 *   - Raw API response bodies are parsed in-process and discarded.
 *   - Only normalized (label, opaque-id) tuples are propagated.
 *   - Headers, cookies, and tokens are never captured or logged.
 *   - Sensitive-looking fields are redacted before any processing.
 */
import type { Page, Locator } from "playwright-core";
import type { WorkdayFieldIntent, Platform } from "../browser-agent/types.js";
import { WidgetSchemaStore } from "./widget-schema-store.js";
import { NegativeMemory } from "./negative-memory.js";
import { SelectionLog } from "./selection-log.js";
export interface WidgetResolverInput {
    page: Page;
    /** Playwright locator for the field/trigger to open. */
    fieldLocator: Locator;
    /** Target label we want to select. */
    targetValue: string;
    /** Text to type in the search box. Defaults to targetValue. */
    searchText?: string;
    platform: Platform;
    /** Used for schema storage and policy lookup — normalized before use. */
    fieldLabel: string;
    /**
     * WorkdayFieldIntent if known — used to look up the correct matching policy.
     * Defaults to "other" (fuzzy_high, 0.82 threshold) when absent.
     */
    intent?: WorkdayFieldIntent | "other";
    /**
     * Whether Enter must be pressed to trigger the remote search.
     * Undefined = check learned schema first, then default to true for Workday.
     */
    requiresEnter?: boolean;
    schemaStore: WidgetSchemaStore;
    /** Optional — consulted before choosing strategy; updated on failure. */
    negativeMemory?: NegativeMemory;
    /** Optional — a selection log entry is written after every attempt. */
    selectionLog?: SelectionLog;
    /** Per-action timeout (ms). Defaults to 3 000. */
    actionTimeoutMs?: number;
    /** How long to wait for network responses after triggering the search (ms). */
    networkWaitMs?: number;
    /** Additional wait after the first response arrives, for settling (ms). */
    networkSettleMs?: number;
}
export interface WidgetResolverResult {
    ok: boolean;
    selectedText?: string;
    errorCode?: "AMBIGUOUS_CHOICE" | "VALUE_NOT_COMMITTED" | "NO_NETWORK_CANDIDATES" | "TARGET_NOT_FOUND" | "WIDGET_NOT_CLICKABLE" | "POLICY_BLOCKED" | "UNKNOWN_WIDGET_PATTERN" | "HIERARCHICAL_NAV_FAILED" | "VIRTUAL_OPTION_NOT_FOUND" | "USER_INPUT_REQUIRED";
    candidates?: Array<{
        label: string;
        value: string;
        score: number;
    }>;
    suggestedNextAction?: string;
}
/**
 * Decide the widget type before generic evidence-based classification.
 *
 * A cached widgetType always wins. Otherwise, for Workday "How Did You Hear
 * About Us?" source pickers we force `hierarchical_select`: the source dropdown
 * is parent→leaf (e.g. Job Board → Indeed), but classifying it while the
 * overlay is closed can misread it as a flat/text field. Returns `undefined`
 * when no bias applies and the caller should classify from live evidence.
 */
export declare function biasedWidgetType(platform: Platform, intent: WorkdayFieldIntent | "other" | undefined, cached: string | undefined): import("../browser-agent/types.js").WidgetType | undefined;
/**
 * Try to resolve a typeahead/search-prompt widget using Click+Catch+Learn.
 *
 * When `errorCode === "NO_NETWORK_CANDIDATES"` the caller should fall back
 * to the existing virtual-list / DOM scanner.
 */
export declare function resolveViaClickCatchLearn(input: WidgetResolverInput): Promise<WidgetResolverResult>;
/**
 * The interface the orchestrator uses to delegate search-prompt resolution
 * to the Playwright-native Click+Catch+Learn flow.
 *
 * Returning `null` means the resolver cannot handle this field (e.g., engine
 * is CDP, no Page available, or NO_NETWORK_CANDIDATES). The caller falls back
 * to the legacy CDP path.
 */
export interface WidgetResolver {
    resolveSearchPrompt(opts: {
        fieldRef: string;
        fieldLabel: string;
        targetValue: string;
        searchText?: string;
        platform: Platform;
        /** Optional — used to look up the correct matching policy. */
        intent?: WorkdayFieldIntent | "other";
    }): Promise<WidgetResolverResult | null>;
    /**
     * Generic widget resolution: classifies the widget at runtime, dispatches
     * to the appropriate resolver (flat_select, hierarchical_select,
     * remote_search_select, etc.), and returns the result.
     * Returns null when the Playwright engine is not available.
     */
    resolveWidget?(opts: {
        fieldRef: string;
        fieldLabel: string;
        targetValue: string;
        searchText?: string;
        platform: Platform;
        intent?: WorkdayFieldIntent | "other";
        parentHints?: string[];
    }): Promise<WidgetResolverResult | null>;
}
/**
 * Create a WidgetResolver bound to a live Playwright Page.
 * Used by engine-runner.ts when the Playwright engine is active.
 */
export declare function createPlaywrightWidgetResolver(page: Page, schemaStore: WidgetSchemaStore, opts?: {
    negativeMemory?: NegativeMemory;
    selectionLog?: SelectionLog;
    /** Sink for explicit widget events (e.g. NO_NETWORK_CANDIDATES). */
    onEvent?: (event: Record<string, any>) => void;
}): WidgetResolver;
