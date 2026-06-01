/**
 * Aggregator ingestion types.
 *
 * An aggregator (Simplify GitHub repo, JobRight, Simplify.jobs, …) lists jobs
 * that link OUT to a company ATS. Ingestion turns such a page into JobEntry[]
 * with a concrete applyUrl the navigator can follow.
 */
import type { ExecuteToolFn } from "../../browser-agent/types.js";
export interface JobEntry {
    company?: string;
    role?: string;
    location?: string;
    /** Concrete URL to follow toward the company application. */
    applyUrl: string;
    /** Provenance, e.g. "github:simplify" | "listing:jobright". */
    source: string;
}
export interface AggregatorContext {
    /** Live-browser tool bridge (for DOM scraping / link extraction). */
    executeTool: ExecuteToolFn;
    /** Injectable fetch (defaults to global fetch) for network ingestion + tests. */
    fetchImpl?: typeof fetch;
}
