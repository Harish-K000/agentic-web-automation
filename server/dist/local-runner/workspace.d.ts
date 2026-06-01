/**
 * Per-Run Workspace
 *
 * Webwright-style "workspace as state": each local run gets one workspace
 * directory holding all artifacts. The browser session is disposable; the
 * workspace is the source of truth.
 *
 *   <runDir>/workspace/
 *     plan.md
 *     observations.jsonl
 *     active-snapshots.jsonl
 *     screenshots/
 *     network-captures.jsonl
 *     generated-recipe.json
 *     generated-adapter.ts
 *     verification.json
 *     payloads.jsonl
 *     issues.jsonl
 *     events.jsonl
 *     live.json
 *     selection-log.jsonl
 *
 * All writes are redacted via sanitizeForRunLog (reused from run-logger) and
 * are best-effort: a workspace write never throws into the automation flow.
 */
import { FinalRun } from "./final-run.js";
export interface WorkspaceLive {
    mode?: string;
    phase?: string;
    step?: number;
    recipeId?: string;
    currentField?: string;
    usage?: {
        inputTokens: number;
        outputTokens: number;
        apiCalls: number;
    };
    toolCalls?: number;
    status?: string;
    somRepairAttempts?: number;
    lastSomDecision?: string;
    lastSomBlocker?: string;
    routing?: Record<string, string>;
    selectedRole?: string;
    selectedModel?: string;
}
export declare class Workspace {
    /** Absolute path to the workspace directory. */
    readonly dir: string;
    /** Absolute path to the screenshots subdirectory. */
    readonly screenshotsDir: string;
    private screenshotCount;
    private live;
    constructor(runDir: string);
    /** Create the workspace + screenshots directories. */
    init(): Promise<void>;
    /** Absolute path to the per-run selection log (for the widget resolver). */
    get selectionLogPath(): string;
    writePlan(markdown: string): Promise<void>;
    /**
     * Write a scratch probe file (explore mode). Sandboxed: the resolved path
     * MUST stay inside the workspace — a path escape is silently refused. The
     * caller (explore-runner) also scans content for secret/fs violations before
     * calling this; this is defence in depth.
     */
    writeScratch(relPath: string, content: string): Promise<void>;
    writeGeneratedRecipe(recipe: unknown): Promise<void>;
    writeGeneratedAdapter(source: string): Promise<void>;
    writeVerification(report: unknown): Promise<void>;
    appendObservation(obs: Record<string, any>): Promise<void>;
    appendActiveSnapshot(snapshot: Record<string, any>): Promise<void>;
    appendNetworkCapture(capture: Record<string, any>): Promise<void>;
    /** Append Set-of-Mark metadata (one record per SoM repair attempt). */
    appendSomMarks(record: Record<string, any>): Promise<void>;
    /**
     * Begin a new final-run artifact folder under final_runs/run_NNN. Returns a
     * FinalRun helper for execution logs + critical-point screenshots.
     */
    startFinalRun(): Promise<FinalRun>;
    appendPayload(event: Record<string, any>): Promise<void>;
    appendIssue(event: Record<string, any>): Promise<void>;
    appendEvent(event: Record<string, any>): Promise<void>;
    /**
     * Read the last `limit` parsed entries from a workspace JSONL file.
     * Best-effort: returns [] if the file is missing or unreadable. Entries are
     * already redacted (they were redacted on write).
     */
    readRecentJsonl(fileName: string, limit?: number): Promise<Array<Record<string, any>>>;
    /** Recent selection-log entries (label + score only — already redacted). */
    readRecentSelections(limit?: number): Promise<Array<Record<string, any>>>;
    /** Recent issues (already redacted on write). */
    readRecentIssues(limit?: number): Promise<Array<Record<string, any>>>;
    saveScreenshot(base64: string): Promise<void>;
    updateLive(patch: WorkspaceLive): Promise<void>;
    private write;
    private appendJsonl;
}
