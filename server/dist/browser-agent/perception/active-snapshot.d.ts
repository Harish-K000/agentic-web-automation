/**
 * Active Snapshot
 *
 * Replaces the model-facing `read_page` tool.  Instead of dumping raw DOM text
 * to the LLM it:
 *
 * 1. Runs a javascript_tool extraction in the page (optionally scoped to the
 *    overlay root) to collect FieldNode / ButtonNode arrays as structured JSON.
 * 2. Runs overlay detection.  If an overlay is active, extraction is re-run
 *    scoped to the overlay root so background elements are SUPPRESSED.
 * 3. Returns an ActiveLayer object used by the orchestrator to plan actions.
 *
 * Refs use CSS attribute selectors like `[data-hanzi-id="5"]` which
 * element-resolver.js resolves via Runtime.evaluate.  They are stable within a
 * page load and survive minor DOM mutations.
 */
import type { ExecuteToolFn, ActiveLayer } from "../types.js";
export declare function buildActiveSnapshot(executeTool: ExecuteToolFn, tabId?: number, rootSel?: string): Promise<ActiveLayer>;
