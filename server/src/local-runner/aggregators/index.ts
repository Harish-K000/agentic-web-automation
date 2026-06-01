/**
 * Aggregator resolver — entry point for the navigator's followAggregator.
 *
 * Classifies an aggregator URL and ingests it into JobEntry[]: GitHub repos are
 * parsed from their README; listing/detail pages yield the single external
 * apply link found in the live DOM.
 */

import type { JobEntry, AggregatorContext } from "./types.js";
import { ingestGithubRepo, parseRepoSlug } from "./github-repo.js";
import { extractApplyLink } from "./listing.js";

export type AggregatorType = "github" | "listing";

const LISTING_HOSTS = ["jobright.ai", "simplify.jobs", "app.simplify.jobs"];

/** Identify whether a URL is a known aggregator, and of which kind. */
export function resolveAggregatorType(url: string): AggregatorType | null {
  if (parseRepoSlug(url)) return "github";
  let host = "";
  try {
    host = new URL(url).hostname.toLowerCase();
  } catch {
    return null;
  }
  if (LISTING_HOSTS.some((h) => host === h || host.endsWith(`.${h}`))) return "listing";
  return null;
}

/**
 * Ingest an aggregator URL into job entries.
 * - github → parse the README table into many entries.
 * - listing → extract the single external apply link from the live page.
 */
export async function ingest(url: string, ctx: AggregatorContext): Promise<JobEntry[]> {
  const type = resolveAggregatorType(url);
  if (type === "github") {
    return ingestGithubRepo(url, ctx.fetchImpl ?? fetch);
  }
  if (type === "listing") {
    const link = await extractApplyLink(ctx.executeTool);
    return link ? [{ applyUrl: link, source: `listing:${hostLabel(url)}` }] : [];
  }
  return [];
}

/**
 * Choose the single best entry to pursue for an autopilot run, matching the
 * task text against company/role; falls back to the first entry.
 */
export function pickEntry(entries: JobEntry[], task: string): JobEntry | undefined {
  if (entries.length === 0) return undefined;
  const t = (task || "").toLowerCase();
  if (t.trim()) {
    const scored = entries
      .map((e) => {
        const hay = `${e.company ?? ""} ${e.role ?? ""}`.toLowerCase();
        let score = 0;
        for (const word of t.split(/\s+/).filter((w) => w.length >= 4)) {
          if (hay.includes(word)) score++;
        }
        return { e, score };
      })
      .sort((a, b) => b.score - a.score);
    if (scored[0].score > 0) return scored[0].e;
  }
  return entries[0];
}

function hostLabel(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./, "");
  } catch {
    return "aggregator";
  }
}

export { ingestGithubRepo, parseSimplifyReadme } from "./github-repo.js";
export { extractApplyLink } from "./listing.js";
export type { JobEntry, AggregatorContext } from "./types.js";
