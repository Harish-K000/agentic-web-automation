#!/usr/bin/env node

/**
 * Batch runner — drives N tasks against N Chrome targets in parallel.
 *
 * Each worker:
 *   - attaches to a separate Chrome remote-debug port (--base-port + workerIdx)
 *   - runs the agent loop (LLM path) or the deterministic orchestrator path
 *     (--engine cdp|playwright) against the SAME task
 *   - writes its own run dir under <runs-dir>/<stamp>/
 *   - logs results to <runs-dir>/batch-results.jsonl
 *
 * Shared across workers:
 *   - PagePatternStore on disk (concurrent writes are append-or-replace safe)
 *   - Profile JSON (read-only)
 *   - Gmail verifier (created once; credentials from env GMAIL_IMAP_USER /
 *     GMAIL_IMAP_APP_PASSWORD — never hardcoded)
 *
 * Usage:
 *   node server/dist/local-runner/batch.js \
 *     --jobs ./jobs.jsonl \
 *     --concurrency 3 \
 *     --base-port 9222 \
 *     --runs-dir ./runs/batch \
 *     --profile ./profile/profile.json \
 *     --patterns ./patterns \
 *     --max-steps 80
 *
 * Each line of jobs.jsonl is JSON:
 *   { "task": "...", "url": "...", "context"?: "...", "maxSteps"?: 60, "model"?: "..." }
 *
 * Engine flag:
 *   --engine cdp          Use deterministic CDP orchestrator (BrowserAgentRuntime)
 *   --engine playwright   Use deterministic Playwright orchestrator
 *   (default: LLM agent-loop path when --engine is omitted)
 *
 * Chrome setup (one per concurrency slot):
 *   chrome.exe --remote-debugging-port=9222 --user-data-dir="D:\…\chrome-batch-0"
 *   chrome.exe --remote-debugging-port=9223 --user-data-dir="D:\…\chrome-batch-1"
 */

import { join, resolve } from "path";
import { readFile, writeFile, appendFile, mkdir } from "fs/promises";
import { runAgentLoop } from "../agent/loop.js";
import { LocalBrowser } from "./browser.js";
import { CdpSession, createOrAttachTarget } from "./cdp.js";
import { LearningStore } from "./learning-store.js";
import { PagePatternStore } from "./page-pattern-store.js";
import { analyzeTurns, formatMetricsSummary, RunLogger } from "./run-logger.js";
import {
  runTaskWithEngine,
  type EngineName,
  type RunMetrics,
} from "./engine-runner.js";
import { createGmailVerifier } from "./gmail/email-verifier.js";
import type { EmailVerifier } from "../browser-agent/types.js";

interface Job {
  task: string;
  url?: string;
  context?: string;
  maxSteps?: number;
  model?: string;
  id?: string;
}

interface JobResult {
  id: string;
  task: string;
  url?: string;
  workerIdx: number;
  status: string;
  steps: number;
  usage: { inputTokens: number; outputTokens: number; apiCalls: number };
  runDir: string;
  startedAt: string;
  finishedAt: string;
  durationMs: number;
  completedPages: number;
  error?: string;
  // Orchestrator-path metrics (present when --engine is used)
  engine?: string;
  finalStatus?: string;
  loopGuardTriggers?: number;
  overlayBlocks?: number;
  virtualListScans?: number;
  emailVerificationUsed?: boolean;
  blockerCode?: string;
}

function arg(name: string, fallback = ""): string {
  const idx = process.argv.indexOf(name);
  return idx >= 0 ? process.argv[idx + 1] || fallback : fallback;
}

function has(name: string): boolean {
  return process.argv.includes(name);
}

async function loadJobs(jobsPath: string): Promise<Job[]> {
  const raw = await readFile(jobsPath, "utf8");
  const jobs: Job[] = [];
  for (const line of raw.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    try {
      const j = JSON.parse(trimmed) as Job;
      if (!j.task) {
        console.error(`[batch] skipping line without task: ${trimmed.slice(0, 80)}`);
        continue;
      }
      jobs.push(j);
    } catch (e: any) {
      console.error(`[batch] skipping unparseable line: ${e.message}`);
    }
  }
  return jobs;
}

async function loadProfile(profilePath: string): Promise<Record<string, any>> {
  try {
    const raw = await readFile(profilePath, "utf8");
    return JSON.parse(raw);
  } catch {
    return {};
  }
}

// ---------------------------------------------------------------------------
// LLM agent-loop path (default, no --engine flag)
// ---------------------------------------------------------------------------

async function runOneTaskLlm(
  job: Job,
  workerIdx: number,
  debugPort: number,
  defaultMaxSteps: number,
  runsDir: string,
  profile: Record<string, any>,
  patternStore: PagePatternStore,
  learning: LearningStore,
): Promise<JobResult> {
  const jobId = job.id || `job-${workerIdx}-${Date.now()}`;
  const startedAt = new Date().toISOString();
  const startMs = Date.now();
  const logger = new RunLogger(runsDir, job.task, job.url);
  await logger.init();
  console.error(`[batch worker ${workerIdx}] ${jobId} (llm) on port ${debugPort} → ${logger.dir}`);

  try {
    const target = await createOrAttachTarget(debugPort, job.url);
    if (!target.webSocketDebuggerUrl) throw new Error(`Chrome target on port ${debugPort} has no debugger URL`);
    const cdp = new CdpSession(target.webSocketDebuggerUrl);
    const browser = new LocalBrowser(cdp, (base64) => logger.saveScreenshot(base64));
    await browser.init();

    let patternHint = "";
    if (job.url) {
      try {
        const domain = new URL(job.url).hostname.toLowerCase();
        patternHint = await patternStore.buildDomainHint(domain);
      } catch { /* ignore */ }
    }
    const fullContext = [patternHint, learning.buildPromptHint(), job.context].filter(Boolean).join("\n\n");

    const result = await runAgentLoop({
      task: job.task,
      url: job.url,
      context: fullContext || undefined,
      executeTool: (tool, input) => browser.executeTool(tool, input),
      maxSteps: job.maxSteps || defaultMaxSteps,
      patternStore,
      profile,
      model: job.model,
      previouslyCompleted: [],
    });

    const analysis = analyzeTurns(result.turns || []);
    await logger.complete({ status: result.status, model: result.model, usage: result.usage, turns: result.turns || [], analysis });
    await learning.recordRun({ runDir: logger.dir, status: result.status, task: job.task, url: job.url, turns: result.turns || [], analysis });

    cdp.close();

    const finishedAt = new Date().toISOString();
    console.error(`[batch worker ${workerIdx}] ${jobId} → ${result.status} in ${result.steps} steps`);
    console.error(formatMetricsSummary(result.usage, analysis));

    return {
      id: jobId, task: job.task, url: job.url, workerIdx,
      status: result.status, steps: result.steps, usage: result.usage,
      runDir: logger.dir, startedAt, finishedAt,
      durationMs: Date.now() - startMs,
      completedPages: result.completedPages?.length || 0,
    };
  } catch (err: any) {
    const finishedAt = new Date().toISOString();
    console.error(`[batch worker ${workerIdx}] ${jobId} FAILED: ${err.message}`);
    return {
      id: jobId, task: job.task, url: job.url, workerIdx,
      status: "error", steps: 0,
      usage: { inputTokens: 0, outputTokens: 0, apiCalls: 0 },
      runDir: logger.dir, startedAt, finishedAt,
      durationMs: Date.now() - startMs,
      completedPages: 0, error: err.message,
    };
  }
}

// ---------------------------------------------------------------------------
// Orchestrator path (--engine cdp|playwright)
// ---------------------------------------------------------------------------

async function runOneTaskOrchestrator(
  job: Job,
  workerIdx: number,
  debugPort: number,
  engine: EngineName,
  defaultMaxSteps: number,
  runsDir: string,
  profile: Record<string, any>,
  emailVerifier: EmailVerifier | undefined,
): Promise<JobResult> {
  const jobId = job.id || `job-${workerIdx}-${Date.now()}`;
  const startedAt = new Date().toISOString();
  const startMs = Date.now();
  const logger = new RunLogger(runsDir, job.task, job.url);
  await logger.init();
  console.error(`[batch worker ${workerIdx}] ${jobId} (${engine}) on port ${debugPort} → ${logger.dir}`);

  try {
    const { outcome, metrics } = await runTaskWithEngine({
      engine,
      task: job.task,
      url: job.url,
      context: job.context,
      profile,
      maxSteps: job.maxSteps || defaultMaxSteps,
      emailVerifier,
      debugPort,
      screenshotSink: (b64) => logger.saveScreenshot(b64),
    });

    const finishedAt = new Date().toISOString();
    console.error(
      `[batch worker ${workerIdx}] ${jobId} → ${outcome.status} in ${outcome.steps} steps (${engine})`
    );

    return {
      id: jobId, task: job.task, url: job.url, workerIdx,
      status: outcome.status, steps: outcome.steps,
      usage: { inputTokens: 0, outputTokens: 0, apiCalls: 0 },
      runDir: logger.dir, startedAt, finishedAt,
      durationMs: Date.now() - startMs,
      completedPages: 0,
      // Orchestrator metrics
      engine: metrics.engine,
      finalStatus: metrics.finalStatus,
      loopGuardTriggers: metrics.loopGuardTriggers,
      overlayBlocks: metrics.overlayBlocks,
      virtualListScans: metrics.virtualListScans,
      emailVerificationUsed: metrics.emailVerificationUsed,
      blockerCode: metrics.blockerCode,
    };
  } catch (err: any) {
    const finishedAt = new Date().toISOString();
    console.error(`[batch worker ${workerIdx}] ${jobId} FAILED (${engine}): ${err.message}`);
    return {
      id: jobId, task: job.task, url: job.url, workerIdx,
      status: "error", steps: 0,
      usage: { inputTokens: 0, outputTokens: 0, apiCalls: 0 },
      runDir: logger.dir, startedAt, finishedAt,
      durationMs: Date.now() - startMs,
      completedPages: 0, error: err.message, engine,
    };
  }
}

// ---------------------------------------------------------------------------
// Worker pool
// ---------------------------------------------------------------------------

async function runPool(opts: {
  jobs: Job[];
  concurrency: number;
  basePort: number;
  runsDir: string;
  defaultMaxSteps: number;
  profile: Record<string, any>;
  patternStore: PagePatternStore;
  learning: LearningStore;
  resultsPath: string;
  engine?: EngineName;
  emailVerifier?: EmailVerifier;
}): Promise<JobResult[]> {
  const results: JobResult[] = [];
  let nextJobIdx = 0;

  const workers = Array.from({ length: opts.concurrency }, (_, workerIdx) =>
    (async () => {
      while (true) {
        const myIdx = nextJobIdx++;
        if (myIdx >= opts.jobs.length) return;
        const job = opts.jobs[myIdx];
        const port = opts.basePort + workerIdx;

        const r = opts.engine
          ? await runOneTaskOrchestrator(
              job, workerIdx, port, opts.engine,
              opts.defaultMaxSteps, opts.runsDir,
              opts.profile, opts.emailVerifier
            )
          : await runOneTaskLlm(
              job, workerIdx, port, opts.defaultMaxSteps,
              opts.runsDir, opts.profile, opts.patternStore, opts.learning
            );

        results.push(r);
        try {
          await appendFile(opts.resultsPath, JSON.stringify(r) + "\n", "utf8");
        } catch (e: any) {
          console.error(`[batch] failed to append result for ${r.id}: ${e.message}`);
        }
      }
    })()
  );

  await Promise.all(workers);
  return results;
}

// ---------------------------------------------------------------------------
// Entry point
// ---------------------------------------------------------------------------

async function main(): Promise<void> {
  const wantsHelp = has("--help") || has("-h");
  const jobsPath = arg("--jobs");
  const concurrency = Math.max(1, Number(arg("--concurrency", "2")));
  const basePort = Number(arg("--base-port", "9222"));
  const runsDir = resolve(arg("--runs-dir", join(process.cwd(), "runs", "batch")));
  const profilePath = resolve(arg("--profile", join(process.cwd(), "profile", "profile.json")));
  const patternsDir = resolve(arg("--patterns", PagePatternStore.defaultPath(process.cwd())));
  const learningPath = resolve(arg("--learning", LearningStore.defaultPath(process.cwd())));
  const defaultMaxSteps = Number(arg("--max-steps", "80"));
  // Default engine is cdp (deterministic orchestrator). Use --engine playwright
  // to switch to Playwright locators. Use --legacy-llm-runner to opt back into
  // the old LLM agent-loop path (not recommended for production batch runs).
  const legacyLlmRunner = has("--legacy-llm-runner");
  const engineArg = arg("--engine", legacyLlmRunner ? "" : "cdp").toLowerCase();
  const engine: EngineName | undefined =
    engineArg === "cdp" || engineArg === "playwright" ? engineArg : undefined;

  if (wantsHelp || !jobsPath) {
    console.log(`Usage:
  node dist/local-runner/batch.js --jobs ./jobs.jsonl [options]

Required:
  --jobs <path.jsonl>        JSONL file, one job per line:
                             { "task", "url"?, "context"?, "maxSteps"?, "model"? }

Optional:
  --concurrency 2            Number of parallel workers (and Chrome targets)
  --base-port 9222           First worker uses this port; worker N uses basePort+N
  --runs-dir ./runs/batch    Where per-task run dirs go
  --profile ./profile/profile.json
  --patterns ./patterns
  --learning ./.local-agent/learning.json
  --max-steps 80             Default per-task step budget (job.maxSteps overrides)
  --engine cdp|playwright    Orchestrator engine (default: cdp). Results include
                             loopGuardTriggers, overlayBlocks, virtualListScans, etc.
  --legacy-llm-runner        Opt back into the old LLM agent-loop path (not
                             recommended; kept for regression comparison only)

Gmail verification (orchestrator path only):
  Set GMAIL_IMAP_USER and GMAIL_IMAP_APP_PASSWORD env vars.
  Credentials never logged or stored.

Chrome setup (one per concurrency slot):
  chrome.exe --remote-debugging-port=9222 --user-data-dir="…\\chrome-batch-0"
  chrome.exe --remote-debugging-port=9223 --user-data-dir="…\\chrome-batch-1"

Outputs:
  <runs-dir>/<stamp>/              One per task (log.json, actions.json, etc.)
  <runs-dir>/batch-results.jsonl   Per-task result line (appended in real-time)
  <runs-dir>/batch-summary.json    Final aggregated summary`);
    process.exit(wantsHelp ? 0 : 1);
  }

  const jobs = await loadJobs(jobsPath);
  if (jobs.length === 0) {
    console.error(`[batch] no valid jobs found in ${jobsPath}`);
    process.exit(1);
  }

  await mkdir(runsDir, { recursive: true });
  const resultsPath = join(runsDir, "batch-results.jsonl");
  await writeFile(resultsPath, "", "utf8");

  const [profile, learning] = await Promise.all([
    loadProfile(profilePath),
    (async () => { const ls = new LearningStore(learningPath); await ls.load(); return ls; })(),
  ]);
  const patternStore = new PagePatternStore(patternsDir);

  // Gmail verifier: only for orchestrator path; credentials from env only
  let emailVerifier: EmailVerifier | undefined;
  if (engine) {
    emailVerifier = createGmailVerifier({ log: (line) => console.error(line) });
    if (emailVerifier) console.error("[batch] Gmail IMAP verification enabled (creds from env)");
  }

  console.error(`[batch] ${jobs.length} job(s) × concurrency ${concurrency} on ports ${basePort}..${basePort + concurrency - 1}`);
  console.error(`[batch] engine: ${engine || "llm (agent-loop, --legacy-llm-runner)"}`);
  console.error(`[batch] runs dir: ${runsDir}`);

  const startedAt = new Date().toISOString();
  const startMs = Date.now();
  const results = await runPool({
    jobs, concurrency, basePort, runsDir, defaultMaxSteps,
    profile, patternStore, learning, resultsPath,
    engine, emailVerifier,
  });

  // Aggregate summary
  const byStatus: Record<string, number> = {};
  let totalCalls = 0, totalIn = 0, totalOut = 0;
  let totalOverlayBlocks = 0, totalVirtualScans = 0, totalLoopGuards = 0;
  for (const r of results) {
    byStatus[r.status] = (byStatus[r.status] || 0) + 1;
    totalCalls += r.usage.apiCalls;
    totalIn += r.usage.inputTokens;
    totalOut += r.usage.outputTokens;
    totalOverlayBlocks += r.overlayBlocks ?? 0;
    totalVirtualScans += r.virtualListScans ?? 0;
    totalLoopGuards += r.loopGuardTriggers ?? 0;
  }
  const summary: Record<string, any> = {
    startedAt,
    finishedAt: new Date().toISOString(),
    durationMs: Date.now() - startMs,
    jobs: jobs.length,
    concurrency,
    engine: engine || "llm",
    byStatus,
    totalApiCalls: totalCalls,
    totalInputTokens: totalIn,
    totalOutputTokens: totalOut,
  };
  if (engine) {
    summary.totalOverlayBlocks = totalOverlayBlocks;
    summary.totalVirtualListScans = totalVirtualScans;
    summary.totalLoopGuardTriggers = totalLoopGuards;
  }
  await writeFile(join(runsDir, "batch-summary.json"), JSON.stringify(summary, null, 2), "utf8");

  console.error(`\n[batch] DONE — ${jobs.length} job(s) in ${Math.round((Date.now() - startMs) / 1000)}s`);
  console.error(`        statuses:  ${Object.entries(byStatus).map(([k, v]) => `${k}:${v}`).join(" ")}`);
  if (engine) {
    console.error(`        overlays:  ${totalOverlayBlocks}`);
    console.error(`        v-lists:   ${totalVirtualScans}`);
    console.error(`        loopguard: ${totalLoopGuards}`);
  } else {
    console.error(`        api calls: ${totalCalls}`);
    console.error(`        input tok: ${totalIn.toLocaleString()}`);
    console.error(`        output tok:${totalOut.toLocaleString()}`);
  }
  console.error(`        results:   ${resultsPath}`);
  console.error(`        summary:   ${join(runsDir, "batch-summary.json")}`);

  if ((byStatus["complete"] || 0) < jobs.length) process.exitCode = 2;
}

main().catch((err) => {
  console.error(`[batch] Fatal: ${err.message}`);
  process.exit(1);
});
