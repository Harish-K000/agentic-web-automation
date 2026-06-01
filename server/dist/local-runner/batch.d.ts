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
export {};
