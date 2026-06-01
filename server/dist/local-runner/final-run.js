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
import { join } from "path";
import { mkdir, writeFile, appendFile, readdir } from "fs/promises";
import { sanitizeForRunLog } from "./run-logger.js";
/** The ONLY moments a screenshot is captured (everything else is skipped). */
export const CRITICAL_POINTS = [
    "first_page_loaded",
    "file_upload_completed",
    "email_verification_completed",
    "page_transition_completed",
    "final_pre_submit_review",
    "failure_or_repair",
];
export function isCriticalPoint(p) {
    return CRITICAL_POINTS.includes(p);
}
export class FinalRun {
    dir;
    screenshotsDir;
    shotCount = 0;
    criticalPoints = [];
    constructor(finalRunDir) {
        this.dir = finalRunDir;
        this.screenshotsDir = join(finalRunDir, "screenshots");
    }
    async init() {
        await mkdir(this.screenshotsDir, { recursive: true }).catch(() => { });
        await this.flushCriticalPoints();
    }
    /** Append one step to the recipe execution log (redacted). */
    async appendExecutionLog(entry) {
        await this.appendJsonl("recipe_execution_log.jsonl", entry);
    }
    /**
     * Save a screenshot ONLY for a recognized critical point. Returns true if the
     * screenshot was saved, false if the point is not critical (skipped).
     */
    async saveCriticalScreenshot(point, base64, detail) {
        if (!isCriticalPoint(point))
            return false; // not critical → no screenshot
        let screenshotRel;
        try {
            this.shotCount += 1;
            const name = `${point}_${this.shotCount}.jpg`;
            await mkdir(this.screenshotsDir, { recursive: true });
            await writeFile(join(this.screenshotsDir, name), Buffer.from(base64, "base64"));
            screenshotRel = join("screenshots", name);
        }
        catch {
            // best-effort
        }
        this.criticalPoints.push({ point, ts: new Date().toISOString(), screenshot: screenshotRel, detail: detail ? sanitizeForRunLog(detail) : undefined });
        await this.flushCriticalPoints();
        return true;
    }
    /** Record a critical point WITHOUT a screenshot (e.g. DOM-only milestone). */
    async recordCriticalPoint(point, detail) {
        if (!isCriticalPoint(point))
            return;
        this.criticalPoints.push({ point, ts: new Date().toISOString(), detail: detail ? sanitizeForRunLog(detail) : undefined });
        await this.flushCriticalPoints();
    }
    async writeFinalVerification(report) {
        await this.write("final_verification.json", JSON.stringify(sanitizeForRunLog(report), null, 2));
    }
    async flushCriticalPoints() {
        await this.write("critical_points.json", JSON.stringify(this.criticalPoints, null, 2));
    }
    async write(fileName, content) {
        try {
            await mkdir(this.dir, { recursive: true });
            await writeFile(join(this.dir, fileName), content, "utf8");
        }
        catch { /* best-effort */ }
    }
    async appendJsonl(fileName, event) {
        try {
            await mkdir(this.dir, { recursive: true });
            const redacted = sanitizeForRunLog({ ts: new Date().toISOString(), ...event });
            await appendFile(join(this.dir, fileName), JSON.stringify(redacted) + "\n", "utf8");
        }
        catch { /* best-effort */ }
    }
}
/** Compute the next run_NNN id under a final_runs directory. */
export async function nextFinalRunId(finalRunsDir) {
    let max = 0;
    try {
        const entries = await readdir(finalRunsDir);
        for (const e of entries) {
            const m = e.match(/^run_(\d+)$/);
            if (m)
                max = Math.max(max, parseInt(m[1], 10));
        }
    }
    catch { /* dir may not exist yet */ }
    return `run_${String(max + 1).padStart(3, "0")}`;
}
