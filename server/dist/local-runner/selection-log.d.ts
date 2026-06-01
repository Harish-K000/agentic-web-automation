/**
 * Selection Log
 *
 * Append-only JSONL log written after every widget resolution attempt,
 * recording what candidates were available, what was chosen, the score, and
 * whether the value committed.
 *
 * Security:
 *   - Only label text and numeric scores are written — no raw API value/id
 *     fields, no response URLs, no auth tokens, no cookies.
 *   - Best-effort: append failures are silently swallowed so log I/O never
 *     blocks or breaks the main resolution flow.
 *
 * Format: one JSON object per line (JSONL), matching payloads.jsonl and
 * issues.jsonl conventions in run-logger.ts.
 */
import type { MatchingMode } from "./matching-policy.js";
export interface SelectionLogEntry {
    /** ISO timestamp. */
    ts: string;
    platform: string;
    /** Normalized (lowercase, stripped) field label. */
    fieldLabel: string;
    /** WorkdayFieldIntent or "other". */
    fieldIntent: string;
    /** The profile value that was being matched. */
    desiredValue: string;
    /** Which matching policy was applied. */
    matchingPolicy: MatchingMode;
    /** Required token that had to appear in the chosen label, if any. */
    requiredToken?: string;
    /**
     * Top-ranked candidates (up to 5). Contains ONLY label + score.
     * Raw API value/id fields are never included.
     */
    candidates: Array<{
        label: string;
        score: number;
    }>;
    /** What was actually selected. null when resolution was blocked. */
    chosenCandidate: string | null;
    /** Score of the chosen candidate. null when blocked. */
    chosenScore: number | null;
    verificationResult: "committed" | "not_committed" | "schema_saved" | "not_applicable";
    /** Error code when resolution failed. */
    errorCode?: string;
}
export declare class SelectionLog {
    private readonly logPath;
    constructor(logPath: string);
    static defaultPath(cwd: string): string;
    /**
     * Append one entry to the JSONL log.
     * Creates the parent directory if it does not exist.
     * Never throws — all errors are silently swallowed.
     */
    append(entry: SelectionLogEntry): Promise<void>;
    /** Returns a no-op instance useful for tests that don't care about logs. */
    static noop(): SelectionLog;
}
