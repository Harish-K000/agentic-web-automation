#!/usr/bin/env node
/**
 * cli.ts — the SINGLE entry point for the agentic job-application flow.
 *
 * Usage:
 *   node dist/cli.js \
 *     --task "Apply to <role>" \
 *     --url  "https://company.wd5.myworkdayjobs.com/en-US/jobs/job/..." \
 *     [--profile ./profile/profile.json] \
 *     [--allow-final-submit] \
 *     [--no-cache] \
 *     [--max-steps 60] \
 *     [--debug-port 9222] \
 *     [--verbose]
 *
 * Requires Chrome running with:
 *   chrome --remote-debugging-port=9222 --user-data-dir=<dir>
 */

import fs from "fs";
import path from "path";
import { CdpBrowser } from "./browser/cdp.js";
import { runAgentLoop } from "./agent/loop.js";
import { createGmailVerifier } from "./domain/gmail/email-verifier.js";
import type { StepEvent } from "./agent/types.js";
import type { CallLLMParams, LLMResponse } from "./llm/client.js";
import { callLLM as rawCallLLM } from "./llm/client.js";

// ---------------------------------------------------------------------------
// CLI argument parsing
// ---------------------------------------------------------------------------

function arg(name: string): string | undefined {
  const idx = process.argv.indexOf(name);
  return idx >= 0 ? process.argv[idx + 1] : undefined;
}

function flag(name: string): boolean {
  return process.argv.includes(name);
}

// ---------------------------------------------------------------------------
// Run logger — writes JSONL entries to run-logs/run-<ts>.jsonl
// ---------------------------------------------------------------------------

const LOG_DIR = arg("--log-dir") ?? "./run-logs";
const RUN_TS = new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19);
const LOG_FILE = path.join(LOG_DIR, `run-${RUN_TS}.jsonl`);
// Human-readable trace of every tool call + its exact output (what the LLM sees
// next). Companion to the JSONL — easy to scan to see what each tool actually did.
const TOOL_LOG = path.join(LOG_DIR, `tools-${RUN_TS}.log`);
// Per-step screenshots the model actually sees, saved as PNGs for later review.
const SHOT_DIR = path.join(LOG_DIR, `screens-${RUN_TS}`);

function ensureLogDir(): void {
  if (!fs.existsSync(LOG_DIR)) fs.mkdirSync(LOG_DIR, { recursive: true });
}

function ensureShotDir(): void {
  if (!fs.existsSync(SHOT_DIR)) fs.mkdirSync(SHOT_DIR, { recursive: true });
}

let _stepCounter = 0;

function logEntry(entry: Record<string, unknown>): void {
  try {
    fs.appendFileSync(LOG_FILE, JSON.stringify({ ts: new Date().toISOString(), ...entry }) + "\n");
  } catch { /* non-fatal */ }
}

/**
 * Append a readable record of a single tool call + its full output to TOOL_LOG.
 * The output is exactly what gets fed back to the LLM on the next turn, so this
 * file is the place to see "what each tool actually did / what the model saw".
 */
function logToolTrace(event: StepEvent): void {
  if (event.type !== "tool_result") return;
  const input = event.input ? JSON.stringify(event.input) : "";
  const status = event.ok ? "OK " : "ERR";
  const block =
    `[step ${event.step}] ${status} ${event.tool}(${input})\n` +
    `${(event.output ?? "").trimEnd()}\n` +
    `${"-".repeat(70)}\n`;
  try {
    fs.appendFileSync(TOOL_LOG, block);
  } catch { /* non-fatal */ }
}

function makeLoggingCallLLM(callLLM: typeof rawCallLLM) {
  return async (params: CallLLMParams): Promise<LLMResponse> => {
    const step = _stepCounter;
    const t0 = Date.now();
    // Log the request — persist the CURRENT step's screenshot(s) to disk so a
    // human (or the model, on review) can see what perception actually showed;
    // redact image bytes from older history messages to keep the log readable.
    const lastIdx = params.messages.length - 1;
    let imgN = 0;
    // Persist a current-step image to disk; older history images stay redacted.
    const handleImage = (b: any, isCurrent: boolean): any => {
      if (isCurrent && b.source?.data) {
        const suffix = imgN > 0 ? `-${imgN}` : "";
        imgN++;
        const file = path.join(SHOT_DIR, `step-${String(step).padStart(3, "0")}${suffix}.png`);
        try {
          ensureShotDir();
          fs.writeFileSync(file, Buffer.from(b.source.data, "base64"));
          return { type: "image", media_type: b.source?.media_type, file };
        } catch {
          /* fall through to redaction */
        }
      }
      return { type: "image", media_type: b.source?.media_type, bytes: "<redacted>" };
    };
    const safeMessages = params.messages.map((m, mi) => ({
      role: m.role,
      content: Array.isArray(m.content)
        ? m.content.map((b: any) => {
            if (b.type === "image") return handleImage(b, mi === lastIdx);
            // The live screenshot is folded INSIDE the last tool_result's content
            // array (see loop.ts) — descend into it so every frame gets logged.
            if (b.type === "tool_result" && Array.isArray(b.content)) {
              return {
                ...b,
                content: b.content.map((c: any) =>
                  c.type === "image" ? handleImage(c, mi === lastIdx) : c,
                ),
              };
            }
            return b;
          })
        : m.content,
    }));
    logEntry({
      event: "llm_request",
      step,
      model: params.model,
      tool_count: params.tools?.length ?? 0,
      tools: params.tools?.map((t) => t.name),
      message_count: params.messages.length,
      messages: safeMessages,
    });
    let response: LLMResponse;
    try {
      response = await callLLM(params);
    } catch (err: any) {
      logEntry({ event: "llm_error", step, error: err?.message ?? String(err), duration_ms: Date.now() - t0 });
      throw err;
    }
    logEntry({
      event: "llm_response",
      step,
      model: response.model ?? params.model,
      stop_reason: response.stop_reason,
      input_tokens: response.usage.input_tokens,
      output_tokens: response.usage.output_tokens,
      duration_ms: Date.now() - t0,
      content: response.content,
    });
    return response;
  };
}

// ---------------------------------------------------------------------------
// CLI args
// ---------------------------------------------------------------------------

const task = arg("--task");
const url = arg("--url");
const profilePath = arg("--profile") ?? "./profile/profile.json";
const allowFinalSubmit = flag("--allow-final-submit");
const noCache = flag("--no-cache");
const maxSteps = arg("--max-steps") ? parseInt(arg("--max-steps")!, 10) : 60;
const debugPort = arg("--debug-port") ? parseInt(arg("--debug-port")!, 10) : 9222;
const model = arg("--model"); // undefined → loop uses models.properties
const verbose = flag("--verbose") || flag("-v");

if (!task) {
  console.error("Error: --task is required");
  process.exit(1);
}

// ---------------------------------------------------------------------------
// Profile loading
// ---------------------------------------------------------------------------

function loadProfile(filePath: string): Record<string, unknown> {
  const resolved = path.resolve(filePath);
  if (!fs.existsSync(resolved)) {
    console.warn(`[cli] Profile not found at ${resolved} — continuing with empty profile`);
    return {};
  }
  try {
    return JSON.parse(fs.readFileSync(resolved, "utf-8")) as Record<string, unknown>;
  } catch (e: any) {
    console.error(`[cli] Failed to parse profile at ${resolved}: ${e.message}`);
    process.exit(1);
  }
}

// ---------------------------------------------------------------------------
// Main
// ---------------------------------------------------------------------------

async function main(): Promise<void> {
  ensureLogDir();
  logEntry({ event: "run_start", task, url, model, maxSteps, allowFinalSubmit });
  console.log(`[cli] Run log: ${path.resolve(LOG_FILE)}`);
  console.log(`[cli] Tool trace: ${path.resolve(TOOL_LOG)}`);
  console.log(`[cli] Screenshots: ${path.resolve(SHOT_DIR)}`);

  const profile = loadProfile(profilePath);
  const emailVerifier = createGmailVerifier();

  if (!emailVerifier) {
    console.log("[cli] Gmail IMAP not configured (GMAIL_IMAP_USER / GMAIL_IMAP_APP_PASSWORD not set)");
    console.log("[cli] Email verification steps will produce a structured stop reason.");
  }

  const cacheDir = noCache ? undefined : path.resolve(".cache");
  if (cacheDir && !fs.existsSync(cacheDir)) {
    fs.mkdirSync(cacheDir, { recursive: true });
  }

  // Attach to Chrome
  let browser: CdpBrowser;
  try {
    browser = await CdpBrowser.attach({ debugPort, url });
  } catch (e: any) {
    console.error(`[cli] ${e.message}`);
    process.exit(1);
  }

  console.log(`\n[cli] Task: ${task}`);
  if (url) console.log(`[cli] Starting URL: ${url}`);
  if (allowFinalSubmit) console.log("[cli] Final submit: ALLOWED");
  console.log("");

  const onStep = (event: StepEvent): void => {
    _stepCounter = event.step;
    // Always log every step event to file
    logEntry({ event: "step_event", ...event });
    // Readable per-tool trace (input + exact output the LLM sees next)
    logToolTrace(event);
    // Print to stdout when verbose
    const line = formatStep(event);
    if (line) process.stdout.write(line + "\n");
  };

  let result;
  try {
    result = await runAgentLoop(browser, {
      task: task!,
      url,
      profile,
      allowFinalSubmit,
      noCacheRead: noCache,
      noCacheWrite: noCache,
      maxSteps,
      cacheDir,
      model,
      emailVerifier,
      callLLM: makeLoggingCallLLM(rawCallLLM),
      // always emit step events so we log them; verbose also prints to stdout
      onStep,
    });
  } finally {
    browser.close();
  }

  // ---------------------------------------------------------------------------
  // Output
  // ---------------------------------------------------------------------------

  console.log("\n" + "─".repeat(60));
  console.log(`Status:    ${result.status.toUpperCase()}`);
  console.log(`Steps:     ${result.steps}`);
  console.log(`LLM calls: ${result.llmCalls}`);
  console.log(`Cache hits:${result.cacheHits}`);
  console.log("");
  console.log("Answer:");
  console.log(result.answer);

  if (result.blocker) {
    console.log("\nBlocker:");
    console.log(`  Code:    ${result.blocker.errorCode}`);
    console.log(`  Message: ${result.blocker.message}`);
    if (result.blocker.field) console.log(`  Field:   ${result.blocker.field}`);
  }
  console.log("─".repeat(60) + "\n");

  logEntry({ event: "run_end", status: result.status, steps: result.steps, llmCalls: result.llmCalls, cacheHits: result.cacheHits, blocker: result.blocker ?? null });
  console.log(`[cli] Full log: ${path.resolve(LOG_FILE)}\n`);

  process.exit(result.status === "complete" ? 0 : 1);
}

function formatStep(event: StepEvent): string {
  const prefix = `[step ${event.step}]`;
  switch (event.type) {
    case "perception":
      return `${prefix} perception — ${event.detail ?? ""}`;
    case "action":
      return `${prefix} → ${event.tool ?? "?"}${event.detail ? ` (${event.detail})` : ""}`;
    case "tool_result":
      return `${prefix}   ${event.ok ? "✓" : "✗"} ${event.tool}: ${(event.output ?? "").replace(/\s+/g, " ").slice(0, 140)}`;
    case "cache_hit":
      return `${prefix} ✓ cache replay — ${event.detail ?? ""}`;
    case "verify":
      return `${prefix}   verify: ${event.detail ?? ""}`;
    case "blocker":
      return `${prefix} ✗ BLOCKED: ${event.detail ?? ""}`;
    case "complete":
      return `${prefix} ✓ COMPLETE`;
    default:
      return "";
  }
}

main().catch((err) => {
  console.error("[cli] Fatal:", err);
  process.exit(1);
});
