/**
 * agent/loop.ts — the ONE agentic loop.
 *
 * Snapshot → LLM decides (one tool call per step) → dispatch → verify → loop.
 * The LLM never touches a CSS selector; it addresses elements by the numeric
 * backendNodeId the snapshot emits. Domain tools (resolve_profile_value, etc.)
 * are deterministic — no LLM call inside them.
 *
 * Safety gates run BEFORE dispatch:
 *   - checkSensitiveField on fill targets
 *   - classifyPrimaryAction on click targets (blocks final-submit unless permitted)
 * Loop-guard runs AFTER dispatch on failures.
 * Cache: per-page-fingerprint replay that skips LLM on known pages.
 *
 * Derived from browser-use's single-LLM-call step loop pattern and
 * crawl4ai's explicit `done` signal. No code copied.
 */
import type { AgentOptions, AgentResult } from "./types.js";
import { type CdpLike } from "../browser/cdp.js";
export declare function runAgentLoop(cdp: CdpLike, opts: AgentOptions): Promise<AgentResult>;
