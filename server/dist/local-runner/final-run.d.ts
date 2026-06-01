/**
 * Final Run artifacts (Webwright-style, low-cost)
 *
 * Webwright records a `final_runs/run_<id>/` folder with execution logs and
 * screenshots at critical points (not every step). We adopt the same discipline
 * for the deterministic recipe runner so a completed application is auditable
 * WITHOUT increasing normal-run cost: screenshots are captured ONLY at the
 * configured critical points.
 *
 *   <workspace>/final_runs/run_001/
 *     recipe_execution_log.jsonl
 *     screenshots/
 *     critical_points.json
 *     final_verification.json
 */
/** The ONLY moments a screenshot is captured (everything else is skipped). */
export declare const CRITICAL_POINTS: readonly ["first_page_loaded", "file_upload_completed", "email_verification_completed", "page_transition_completed", "final_pre_submit_review", "failure_or_repair"];
export type CriticalPoint = (typeof CRITICAL_POINTS)[number];
export declare function isCriticalPoint(p: string): p is CriticalPoint;
export interface CriticalPointRecord {
    point: CriticalPoint;
    ts: string;
    screenshot?: string;
    detail?: Record<string, any>;
}
export declare class FinalRun {
    readonly dir: string;
    readonly screenshotsDir: string;
    private shotCount;
    private criticalPoints;
    constructor(finalRunDir: string);
    init(): Promise<void>;
    /** Append one step to the recipe execution log (redacted). */
    appendExecutionLog(entry: Record<string, any>): Promise<void>;
    /**
     * Save a screenshot ONLY for a recognized critical point. Returns true if the
     * screenshot was saved, false if the point is not critical (skipped).
     */
    saveCriticalScreenshot(point: string, base64: string, detail?: Record<string, any>): Promise<boolean>;
    /** Record a critical point WITHOUT a screenshot (e.g. DOM-only milestone). */
    recordCriticalPoint(point: string, detail?: Record<string, any>): Promise<void>;
    writeFinalVerification(report: unknown): Promise<void>;
    private flushCriticalPoints;
    private write;
    private appendJsonl;
}
/** Compute the next run_NNN id under a final_runs directory. */
export declare function nextFinalRunId(finalRunsDir: string): Promise<string>;
