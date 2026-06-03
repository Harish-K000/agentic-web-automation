/**
 * agent/tools.ts — the tool schemas the LLM sees in the ONE agentic loop.
 *
 * Generic tools: read_state, fill, click, select_option, navigate, scroll, done, stop.
 * Domain tools:  resolve_profile_value (deterministic lookup, no LLM).
 *
 * Every element argument is the stable numeric backendNodeId from the snapshot.
 */
import type { Tool } from "../llm/client.js";
export declare const AGENT_TOOLS: Tool[];
export declare const WORKDAY_TOOLS: Tool[];
/** All tools the LLM sees in a Workday job application run. */
export declare const ALL_TOOLS: Tool[];
