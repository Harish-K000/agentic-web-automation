/**
 * Aggregator listing ingestion (JobRight, Simplify.jobs, generic boards).
 *
 * A listing/detail page links OUT to the company application. We locate the
 * external "Apply" anchor in the LIVE DOM and return its href so the navigator
 * can follow the redirect chain to the company ATS.
 */
import type { ExecuteToolFn } from "../../browser-agent/types.js";
/**
 * Find the external apply link on the current page. Prefers explicit
 * "Apply"/"Apply now"/"Apply externally" anchors; returns an absolute URL.
 */
export declare function extractApplyLink(executeTool: ExecuteToolFn): Promise<string | undefined>;
