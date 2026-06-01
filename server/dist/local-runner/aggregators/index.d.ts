/**
 * Aggregator resolver — entry point for the navigator's followAggregator.
 *
 * Classifies an aggregator URL and ingests it into JobEntry[]: GitHub repos are
 * parsed from their README; listing/detail pages yield the single external
 * apply link found in the live DOM.
 */
import type { JobEntry, AggregatorContext } from "./types.js";
export type AggregatorType = "github" | "listing";
/** Identify whether a URL is a known aggregator, and of which kind. */
export declare function resolveAggregatorType(url: string): AggregatorType | null;
/**
 * Ingest an aggregator URL into job entries.
 * - github → parse the README table into many entries.
 * - listing → extract the single external apply link from the live page.
 */
export declare function ingest(url: string, ctx: AggregatorContext): Promise<JobEntry[]>;
/**
 * Choose the single best entry to pursue for an autopilot run, matching the
 * task text against company/role; falls back to the first entry.
 */
export declare function pickEntry(entries: JobEntry[], task: string): JobEntry | undefined;
export { ingestGithubRepo, parseSimplifyReadme } from "./github-repo.js";
export { extractApplyLink } from "./listing.js";
export type { JobEntry, AggregatorContext } from "./types.js";
