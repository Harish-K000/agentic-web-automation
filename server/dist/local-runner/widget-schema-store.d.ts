/**
 * Widget Schema Store — Click + Catch + Learn
 *
 * Persists learned interaction schemas for typeahead/search-prompt widgets.
 * A schema captures the minimum reproducible recipe for a widget class:
 *   - Which URL pattern to wait for (endpoint)
 *   - Which JSON path contains options
 *   - Which field names carry label / id
 *   - Whether Enter must be pressed to trigger the fetch
 *
 * Keys are (platform, normalizedFieldLabel, endpointPattern) — never job
 * URLs, never cookies, headers, tokens, or full response bodies.
 *
 * A schema graduates from "candidate" to "verified" after 2 successful uses.
 * Schemas with repeated failures are deprioritized by reducing their score.
 */
export interface WidgetSchema {
    /** e.g. "workday", "greenhouse" */
    platform: string;
    /** Normalized (lowercase, stripped) field label used as part of the key. */
    fieldLabel: string;
    /** URL with IDs replaced by `<id>` / `<uuid>` — never an exact job URL. */
    endpointPattern: string;
    method: string;
    /** Dot-path inside the JSON where the option array lives. */
    candidatePath: string;
    /** Key in each option object that holds the visible label. */
    labelField: string;
    /** Key in each option object that holds the id/value. */
    valueField: string;
    /** Whether pressing Enter triggers the remote fetch. */
    requiresEnter: boolean;
    /** Number of times this schema led to a successful commit. */
    successCount: number;
    /** Number of times this schema was tried but failed to commit. */
    failCount: number;
    firstSeen: string;
    lastUsed: string;
    /** Classified widget type (e.g. "hierarchical_select"). */
    widgetType?: string;
    /** Which resolver handled this widget (e.g. "hierarchical-select"). */
    resolverType?: string;
    /** Stable selectors for parent/folder signals. */
    parentSignals?: string[];
    /** Stable selectors for leaf signals. */
    leafSignals?: string[];
    /** Whether a search button must be clicked (vs. Enter or auto-search). */
    requiresSearchButton?: boolean;
    /** How the committed value was verified (e.g. "selectedChip", "inputValue"). */
    verificationSignal?: string;
    /** Successful option navigation path (e.g. ["Job Board", "Indeed"]). */
    successfulOptionPath?: string[];
    /** ISO timestamp of last successful verification. */
    lastVerifiedAt?: string;
    /** Semantic intent (e.g. "howDidYouHear") — for signature-based lookup. */
    fieldIntent?: string;
}
export declare function normalizeLabel(s: string): string;
export declare class WidgetSchemaStore {
    private readonly storePath;
    private schemas;
    private dirty;
    constructor(storePath: string);
    static defaultPath(cwd: string): string;
    private static key;
    load(): Promise<void>;
    save(): Promise<void>;
    /**
     * Find the best-matching schema for a (platform, fieldLabel) pair.
     *
     * Scoring: successCount×2 − failCount.
     * Schemas that have never succeeded and failed ≥2 times are excluded.
     * Returns undefined when no suitable schema exists.
     */
    getSchema(platform: string, fieldLabel: string): WidgetSchema | undefined;
    /**
     * Find a schema by platform + fieldIntent + widgetType (widget signature).
     * Used for non-network widgets (e.g. hierarchical_select) where there is
     * no endpoint pattern to match. Falls back to getSchema() if not found.
     */
    getSchemaBySignature(platform: string, fieldIntent: string, widgetType?: string): WidgetSchema | undefined;
    /** Called after a successful widget resolution + field commit. */
    recordSuccess(partial: Omit<WidgetSchema, "successCount" | "failCount" | "firstSeen" | "lastUsed">): Promise<void>;
    /** Called when a previously learned schema led to a commit failure. */
    recordFailure(platform: string, fieldLabel: string, endpointPattern: string): Promise<void>;
    /** All stored schemas — for diagnostics only; never sent to LLM. */
    allSchemas(): WidgetSchema[];
}
