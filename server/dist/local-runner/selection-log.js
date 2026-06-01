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
import { join, dirname } from "path";
import { appendFile, mkdir } from "fs/promises";
// ---------------------------------------------------------------------------
// SelectionLog class
// ---------------------------------------------------------------------------
export class SelectionLog {
    logPath;
    constructor(logPath) {
        this.logPath = logPath;
    }
    static defaultPath(cwd) {
        return join(cwd, ".local-agent", "selection-log.jsonl");
    }
    /**
     * Append one entry to the JSONL log.
     * Creates the parent directory if it does not exist.
     * Never throws — all errors are silently swallowed.
     */
    async append(entry) {
        try {
            await mkdir(dirname(this.logPath), { recursive: true });
            await appendFile(this.logPath, JSON.stringify(entry) + "\n", "utf8");
        }
        catch {
            // Best-effort logging — never block the main flow
        }
    }
    /** Returns a no-op instance useful for tests that don't care about logs. */
    static noop() {
        return new NoopSelectionLog();
    }
}
class NoopSelectionLog extends SelectionLog {
    constructor() {
        super("/dev/null");
    }
    async append(_entry) {
        // intentionally empty
    }
}
