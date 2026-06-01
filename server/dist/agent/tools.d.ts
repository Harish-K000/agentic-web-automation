/**
 * Model-facing tool definitions.
 *
 * After the browser-agent refactor, the LLM is exposed ONLY to high-level
 * tools. The low-level browser tools (read_page, find, form_input, computer,
 * inspect_ui, select_option, run_script, verify_action, javascript_tool, and
 * screenshot tools) are NO LONGER model-facing — they are internal-only and
 * owned by the browser-agent orchestrator/adapters in
 * `server/src/browser-agent/`.
 *
 * Rationale: letting the model decide whether to call read_page / computer /
 * select_option / screenshot caused infinite loops on overlays, portaled
 * dropdowns, and virtualized lists. The orchestrator now owns perception,
 * planning, action, and verification. The model only states intent.
 *
 * See server/src/browser-agent/runtime.ts for the implementation each tool
 * maps to.
 */
import type { Tool } from "../llm/client.js";
export declare const AGENT_TOOLS: Tool[];
/**
 * Developer-only tool — NOT included in AGENT_TOOLS by default. Surface it only
 * behind a debug flag. Returns the internal orchestrator step trace for a
 * session (perception snapshots, semantic actions, verification results).
 */
export declare const DEBUG_TOOLS: Tool[];
