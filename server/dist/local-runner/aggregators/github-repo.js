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
/** Parse a GitHub owner/repo out of a github.com URL. */
export function parseRepoSlug(url) {
    try {
        const u = new URL(url);
        if (!/(^|\.)github\.com$/.test(u.hostname))
            return null;
        const parts = u.pathname.split("/").filter(Boolean);
        if (parts.length < 2)
            return null;
        return { owner: parts[0], repo: parts[1] };
    }
    catch {
        return null;
    }
}
/** Split a markdown table row into trimmed cells (drop the outer empties). */
function splitRow(line) {
    const cells = line.trim().replace(/^\|/, "").replace(/\|$/, "").split("|");
    return cells.map((c) => c.trim());
}
function isSeparatorRow(line) {
    return /^\s*\|?[\s:|-]+\|?\s*$/.test(line) && line.includes("-");
}
/** Strip markdown/HTML from a cell down to plain text (link text preferred). */
export function cellText(cell) {
    let t = cell.replace(/\*\*/g, "");
    const link = t.match(/\[([^\]]+)\]\([^)]*\)/);
    if (link)
        t = link[1];
    t = t.replace(/<[^>]+>/g, "").trim();
    return t;
}
/** Extract the first http(s) URL from an "application" cell (href / md-link / raw). */
export function extractUrl(cell) {
    const href = cell.match(/href=["']([^"']+)["']/i);
    if (href && /^https?:/i.test(href[1]))
        return decodeEntities(href[1]);
    const md = cell.match(/\]\((https?:\/\/[^)\s]+)\)/);
    if (md)
        return decodeEntities(md[1]);
    const raw = cell.match(/https?:\/\/[^\s|)<>"']+/);
    if (raw)
        return decodeEntities(raw[0]);
    return undefined;
}
function decodeEntities(s) {
    return s.replace(/&amp;/g, "&").replace(/&#38;/g, "&");
}
/**
 * Parse a Simplify-style README markdown into job entries. Robust to the
 * continuation-row (↳) pattern and to closed roles (🔒 / no link).
 */
export function parseSimplifyReadme(md) {
    const lines = md.split(/\r?\n/);
    const entries = [];
    let lastCompany = "";
    for (const line of lines) {
        if (!line.trimStart().startsWith("|"))
            continue;
        if (isSeparatorRow(line))
            continue;
        const cells = splitRow(line);
        if (cells.length < 4)
            continue;
        // Skip the header row.
        const c0 = cells[0].toLowerCase();
        const c1 = cells[1].toLowerCase();
        if (/company/.test(c0) && /role|position|title/.test(c1))
            continue;
        let company = cellText(cells[0]);
        if (company === "↳" || company === "⤷" || company === "")
            company = lastCompany;
        else
            lastCompany = company;
        const role = cellText(cells[1]);
        const location = cellText(cells[2]);
        const applyUrl = extractUrl(cells[3]);
        if (!applyUrl)
            continue; // closed / no link → skip
        entries.push({ company, role, location, applyUrl, source: "github:simplify" });
    }
    return entries;
}
/**
 * Map a Simplify `listings.json` array into JobEntry[]. Keeps only active,
 * visible postings that carry a direct application `url`. Exported for tests.
 */
export function parseSimplifyListings(data) {
    if (!Array.isArray(data))
        return [];
    const entries = [];
    for (const item of data) {
        if (!item || item.active === false || item.is_visible === false)
            continue;
        const applyUrl = typeof item.url === "string" ? item.url : "";
        if (!/^https?:/i.test(applyUrl))
            continue;
        entries.push({
            company: item.company_name ?? undefined,
            role: item.title ?? undefined,
            location: Array.isArray(item.locations) ? item.locations[0] : item.locations ?? undefined,
            applyUrl,
            source: "github:simplify",
        });
    }
    return entries;
}
/** Candidate locations for the structured Simplify listings file. */
const LISTINGS_PATHS = [".github/scripts/listings.json", "listings.json"];
/**
 * Resolve the repo's default branch, then ingest jobs. Prefers the structured
 * `listings.json` (Simplify); falls back to parsing the README markdown table
 * for repos that publish one.
 */
export async function ingestGithubRepo(url, fetchImpl = fetch) {
    const slug = parseRepoSlug(url);
    if (!slug)
        return [];
    const { owner, repo } = slug;
    // Default branch via the GitHub API (unauthenticated; low volume).
    let branch = "main";
    try {
        const meta = await fetchImpl(`https://api.github.com/repos/${owner}/${repo}`, {
            headers: { Accept: "application/vnd.github+json", "User-Agent": "job-auto-apply" },
        });
        if (meta.ok) {
            const json = await meta.json();
            if (json?.default_branch)
                branch = json.default_branch;
        }
    }
    catch {
        /* fall back to candidate branches below */
    }
    const branches = [branch, "main", "master", "dev"].filter((b, i, a) => a.indexOf(b) === i);
    // 1. Structured listings.json (preferred — direct ATS URLs, no HTML parsing).
    for (const b of branches) {
        for (const path of LISTINGS_PATHS) {
            try {
                const res = await fetchImpl(`https://raw.githubusercontent.com/${owner}/${repo}/${b}/${path}`);
                if (res.ok) {
                    const json = await res.json();
                    const entries = parseSimplifyListings(json);
                    if (entries.length > 0)
                        return entries;
                }
            }
            catch {
                /* try next path/branch */
            }
        }
    }
    // 2. Fallback: README markdown table.
    for (const b of branches) {
        try {
            const res = await fetchImpl(`https://raw.githubusercontent.com/${owner}/${repo}/${b}/README.md`);
            if (res.ok) {
                const md = await res.text();
                const entries = parseSimplifyReadme(md);
                if (entries.length > 0)
                    return entries;
            }
        }
        catch {
            /* try next branch */
        }
    }
    return [];
}
