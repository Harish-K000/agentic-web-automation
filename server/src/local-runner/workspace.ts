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

export interface WorkspaceLive {
  mode?: string;
  phase?: string;
  step?: number;
  recipeId?: string;
  currentField?: string;
  usage?: { inputTokens: number; outputTokens: number; apiCalls: number };
  toolCalls?: number;
  status?: string;
  // Set-of-Mark vision repair telemetry.
  somRepairAttempts?: number;
  lastSomDecision?: string;
  lastSomBlocker?: string;
  // Model routing telemetry.
  routing?: Record<string, string>;
  selectedRole?: string;
  selectedModel?: string;
}

export class Workspace {
  /** Absolute path to the workspace directory. */
  readonly dir: string;
  /** Absolute path to the screenshots subdirectory. */
  readonly screenshotsDir: string;
  private screenshotCount = 0;
  private live: WorkspaceLive = {};

  constructor(runDir: string) {
    this.dir = join(runDir, "workspace");
    this.screenshotsDir = join(this.dir, "screenshots");
  }

  /** Create the workspace + screenshots directories. */
  async init(): Promise<void> {
    await mkdir(this.screenshotsDir, { recursive: true }).catch(() => {});
    await this.updateLive({ status: "init" });
  }

  /** Absolute path to the per-run selection log (for the widget resolver). */
  get selectionLogPath(): string {
    return join(this.dir, "selection-log.jsonl");
  }

  // ── Single-file artifacts ─────────────────────────────────────────────────

  async writePlan(markdown: string): Promise<void> {
    await this.write("plan.md", markdown);
  }

  /**
   * Write a scratch probe file (explore mode). Sandboxed: the resolved path
   * MUST stay inside the workspace — a path escape is silently refused. The
   * caller (explore-runner) also scans content for secret/fs violations before
   * calling this; this is defence in depth.
   */
  async writeScratch(relPath: string, content: string): Promise<void> {
    const abs = join(this.dir, relPath);
    if (!isPathInsideWorkspace(this.dir, abs)) return; // refuse path escape
    try {
      await mkdir(dirname(abs), { recursive: true });
      await writeFile(abs, content, "utf8");
    } catch {
      // best-effort
    }
  }

  async writeGeneratedRecipe(recipe: unknown): Promise<void> {
    await this.write("generated-recipe.json", JSON.stringify(sanitizeForRunLog(recipe), null, 2));
  }

  async writeGeneratedAdapter(source: string): Promise<void> {
    await this.write("generated-adapter.ts", source);
  }

  async writeVerification(report: unknown): Promise<void> {
    await this.write("verification.json", JSON.stringify(sanitizeForRunLog(report), null, 2));
  }

  // ── JSONL artifacts ───────────────────────────────────────────────────────

  async appendObservation(obs: Record<string, any>): Promise<void> {
    await this.appendJsonl("observations.jsonl", obs);
  }

  async appendActiveSnapshot(snapshot: Record<string, any>): Promise<void> {
    await this.appendJsonl("active-snapshots.jsonl", snapshot);
  }

  async appendNetworkCapture(capture: Record<string, any>): Promise<void> {
    await this.appendJsonl("network-captures.jsonl", capture);
  }

  /** Append Set-of-Mark metadata (one record per SoM repair attempt). */
  async appendSomMarks(record: Record<string, any>): Promise<void> {
    await this.appendJsonl("som-marks.jsonl", record);
  }

  /**
   * Begin a new final-run artifact folder under final_runs/run_NNN. Returns a
   * FinalRun helper for execution logs + critical-point screenshots.
   */
  async startFinalRun(): Promise<FinalRun> {
    const finalRunsDir = join(this.dir, "final_runs");
    await mkdir(finalRunsDir, { recursive: true }).catch(() => {});
    const id = await nextFinalRunId(finalRunsDir);
    const run = new FinalRun(join(finalRunsDir, id));
    await run.init();
    return run;
  }

  async appendPayload(event: Record<string, any>): Promise<void> {
    await this.appendJsonl("payloads.jsonl", event);
  }

  async appendIssue(event: Record<string, any>): Promise<void> {
    // Issues are also mirrored into the event stream for a single timeline.
    await this.appendJsonl("issues.jsonl", event);
    await this.appendJsonl("events.jsonl", { kind: "issue", ...event });
  }

  async appendEvent(event: Record<string, any>): Promise<void> {
    await this.appendJsonl("events.jsonl", event);
  }

  /**
   * Read the last `limit` parsed entries from a workspace JSONL file.
   * Best-effort: returns [] if the file is missing or unreadable. Entries are
   * already redacted (they were redacted on write).
   */
  async readRecentJsonl(fileName: string, limit = 20): Promise<Array<Record<string, any>>> {
    try {
      const raw = await readFile(join(this.dir, fileName), "utf8");
      const lines = raw.split(/\r?\n/).filter((l) => l.trim().length > 0);
      const tail = lines.slice(-Math.max(0, limit));
      const out: Array<Record<string, any>> = [];
      for (const line of tail) {
        try { out.push(JSON.parse(line)); } catch { /* skip malformed line */ }
      }
      return out;
    } catch {
      return [];
    }
  }

  /** Recent selection-log entries (label + score only — already redacted). */
  async readRecentSelections(limit = 20): Promise<Array<Record<string, any>>> {
    return this.readRecentJsonl("selection-log.jsonl", limit);
  }

  /** Recent issues (already redacted on write). */
  async readRecentIssues(limit = 20): Promise<Array<Record<string, any>>> {
    return this.readRecentJsonl("issues.jsonl", limit);
  }

  // ── Screenshots ───────────────────────────────────────────────────────────

  async saveScreenshot(base64: string): Promise<void> {
    try {
      this.screenshotCount += 1;
      const name = `screenshot_${this.screenshotCount}.jpg`;
      await writeFile(join(this.screenshotsDir, name), Buffer.from(base64, "base64"));
    } catch {
      // best-effort
    }
  }

  // ── Live status ───────────────────────────────────────────────────────────

  async updateLive(patch: WorkspaceLive): Promise<void> {
    this.live = { ...this.live, ...patch };
    await this.write(
      "live.json",
      JSON.stringify({ ...this.live, updatedAt: new Date().toISOString() }, null, 2)
    );
  }

  // ── Internal ──────────────────────────────────────────────────────────────

  private async write(fileName: string, content: string): Promise<void> {
    try {
      await mkdir(this.dir, { recursive: true });
      await writeFile(join(this.dir, fileName), content, "utf8");
    } catch {
      // best-effort
    }
  }

  private async appendJsonl(fileName: string, event: Record<string, any>): Promise<void> {
    try {
      await mkdir(this.dir, { recursive: true });
      const redacted = sanitizeForRunLog({ ts: new Date().toISOString(), ...event });
      await appendFile(join(this.dir, fileName), JSON.stringify(redacted) + "\n", "utf8");
    } catch {
      // best-effort
    }
  }
}
