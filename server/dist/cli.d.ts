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
export {};
