/**
 * GitHub job-repo ingestion (e.g. SimplifyJobs/New-Grad-Positions).
 *
 * These repos publish a markdown table of roles with an external "Apply" link
 * per row. `parseSimplifyReadme` is a PURE markdown-table parser (unit-tested
 * with fixtures); `ingestGithubRepo` resolves the repo's default branch and
 * fetches the raw README, then parses it.
 *
 * Continuation rows (company cell == "↳") repeat the previous company — common
 * when one company lists several roles.
 */
import type { JobEntry } from "./types.js";
/** Parse a GitHub owner/repo out of a github.com URL. */
export declare function parseRepoSlug(url: string): {
    owner: string;
    repo: string;
} | null;
/** Strip markdown/HTML from a cell down to plain text (link text preferred). */
export declare function cellText(cell: string): string;
/** Extract the first http(s) URL from an "application" cell (href / md-link / raw). */
export declare function extractUrl(cell: string): string | undefined;
/**
 * Parse a Simplify-style README markdown into job entries. Robust to the
 * continuation-row (↳) pattern and to closed roles (🔒 / no link).
 */
export declare function parseSimplifyReadme(md: string): JobEntry[];
/**
 * Map a Simplify `listings.json` array into JobEntry[]. Keeps only active,
 * visible postings that carry a direct application `url`. Exported for tests.
 */
export declare function parseSimplifyListings(data: unknown): JobEntry[];
/**
 * Resolve the repo's default branch, then ingest jobs. Prefers the structured
 * `listings.json` (Simplify); falls back to parsing the README markdown table
 * for repos that publish one.
 */
export declare function ingestGithubRepo(url: string, fetchImpl?: typeof fetch): Promise<JobEntry[]>;
