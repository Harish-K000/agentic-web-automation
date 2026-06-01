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
import { join, dirname } from "path";
import { mkdir, writeFile, appendFile, readFile } from "fs/promises";
import { sanitizeForRunLog } from "./run-logger.js";
import { FinalRun, nextFinalRunId } from "./final-run.js";
import { isPathInsideWorkspace } from "./workspace-sandbox.js";
export class Workspace {
    /** Absolute path to the workspace directory. */
    dir;
    /** Absolute path to the screenshots subdirectory. */
    screenshotsDir;
    screenshotCount = 0;
    live = {};
    constructor(runDir) {
        this.dir = join(runDir, "workspace");
        this.screenshotsDir = join(this.dir, "screenshots");
    }
    /** Create the workspace + screenshots directories. */
    async init() {
        await mkdir(this.screenshotsDir, { recursive: true }).catch(() => { });
        await this.updateLive({ status: "init" });
    }
    /** Absolute path to the per-run selection log (for the widget resolver). */
    get selectionLogPath() {
        return join(this.dir, "selection-log.jsonl");
    }
    // ── Single-file artifacts ─────────────────────────────────────────────────
    async writePlan(markdown) {
        await this.write("plan.md", markdown);
    }
    /**
     * Write a scratch probe file (explore mode). Sandboxed: the resolved path
     * MUST stay inside the workspace — a path escape is silently refused. The
     * caller (explore-runner) also scans content for secret/fs violations before
     * calling this; this is defence in depth.
     */
    async writeScratch(relPath, content) {
        const abs = join(this.dir, relPath);
        if (!isPathInsideWorkspace(this.dir, abs))
            return; // refuse path escape
        try {
            await mkdir(dirname(abs), { recursive: true });
            await writeFile(abs, content, "utf8");
        }
        catch {
            // best-effort
        }
    }
    async writeGeneratedRecipe(recipe) {
        await this.write("generated-recipe.json", JSON.stringify(sanitizeForRunLog(recipe), null, 2));
    }
    async writeGeneratedAdapter(source) {
        await this.write("generated-adapter.ts", source);
    }
    async writeVerification(report) {
        await this.write("verification.json", JSON.stringify(sanitizeForRunLog(report), null, 2));
    }
    // ── JSONL artifacts ───────────────────────────────────────────────────────
    async appendObservation(obs) {
        await this.appendJsonl("observations.jsonl", obs);
    }
    async appendActiveSnapshot(snapshot) {
        await this.appendJsonl("active-snapshots.jsonl", snapshot);
    }
    async appendNetworkCapture(capture) {
        await this.appendJsonl("network-captures.jsonl", capture);
    }
    /** Append Set-of-Mark metadata (one record per SoM repair attempt). */
    async appendSomMarks(record) {
        await this.appendJsonl("som-marks.jsonl", record);
    }
    /**
     * Begin a new final-run artifact folder under final_runs/run_NNN. Returns a
     * FinalRun helper for execution logs + critical-point screenshots.
     */
    async startFinalRun() {
        const finalRunsDir = join(this.dir, "final_runs");
        await mkdir(finalRunsDir, { recursive: true }).catch(() => { });
        const id = await nextFinalRunId(finalRunsDir);
        const run = new FinalRun(join(finalRunsDir, id));
        await run.init();
        return run;
    }
    async appendPayload(event) {
        await this.appendJsonl("payloads.jsonl", event);
    }
    async appendIssue(event) {
        // Issues are also mirrored into the event stream for a single timeline.
        await this.appendJsonl("issues.jsonl", event);
        await this.appendJsonl("events.jsonl", { kind: "issue", ...event });
    }
    async appendEvent(event) {
        await this.appendJsonl("events.jsonl", event);
    }
    /**
     * Read the last `limit` parsed entries from a workspace JSONL file.
     * Best-effort: returns [] if the file is missing or unreadable. Entries are
     * already redacted (they were redacted on write).
     */
    async readRecentJsonl(fileName, limit = 20) {
        try {
            const raw = await readFile(join(this.dir, fileName), "utf8");
            const lines = raw.split(/\r?\n/).filter((l) => l.trim().length > 0);
            const tail = lines.slice(-Math.max(0, limit));
            const out = [];
            for (const line of tail) {
                try {
                    out.push(JSON.parse(line));
                }
                catch { /* skip malformed line */ }
            }
            return out;
        }
        catch {
            return [];
        }
    }
    /** Recent selection-log entries (label + score only — already redacted). */
    async readRecentSelections(limit = 20) {
        return this.readRecentJsonl("selection-log.jsonl", limit);
    }
    /** Recent issues (already redacted on write). */
    async readRecentIssues(limit = 20) {
        return this.readRecentJsonl("issues.jsonl", limit);
    }
    // ── Screenshots ───────────────────────────────────────────────────────────
    async saveScreenshot(base64) {
        try {
            this.screenshotCount += 1;
            const name = `screenshot_${this.screenshotCount}.jpg`;
            await writeFile(join(this.screenshotsDir, name), Buffer.from(base64, "base64"));
        }
        catch {
            // best-effort
        }
    }
    // ── Live status ───────────────────────────────────────────────────────────
    async updateLive(patch) {
        this.live = { ...this.live, ...patch };
        await this.write("live.json", JSON.stringify({ ...this.live, updatedAt: new Date().toISOString() }, null, 2));
    }
    // ── Internal ──────────────────────────────────────────────────────────────
    async write(fileName, content) {
        try {
            await mkdir(this.dir, { recursive: true });
            await writeFile(join(this.dir, fileName), content, "utf8");
        }
        catch {
            // best-effort
        }
    }
    async appendJsonl(fileName, event) {
        try {
            await mkdir(this.dir, { recursive: true });
            const redacted = sanitizeForRunLog({ ts: new Date().toISOString(), ...event });
            await appendFile(join(this.dir, fileName), JSON.stringify(redacted) + "\n", "utf8");
        }
        catch {
            // best-effort
        }
    }
}
