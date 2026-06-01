import { describe, it, expect } from "vitest";
import { parseSimplifyReadme, parseSimplifyListings, parseRepoSlug, extractUrl, cellText, ingestGithubRepo } from "../github-repo.js";
import { resolveAggregatorType, pickEntry } from "../index.js";
const README = `
# New Grad Positions

Some intro text.

| Company | Role | Location | Application/Link | Date Posted |
| ------- | ---- | -------- | ---------------- | ----------- |
| **[Acme](https://acme.com)** | Software Engineer | New York, NY | <a href="https://job-boards.greenhouse.io/acme/jobs/123"><img src="apply.png"></a> | 0d |
| ↳ | Backend Engineer | Remote | <a href="https://boards.greenhouse.io/acme/jobs/456?utm=x&amp;ref=y">Apply</a> | 1d |
| **[Globex](https://globex.com)** | New Grad SWE | SF, CA | [Apply](https://globex.wd5.myworkdayjobs.com/job/789) | 2d |
| **[Initech](https://initech.com)** | Intern | Austin, TX | 🔒 | 3d |
`;
describe("parseSimplifyReadme", () => {
    it("parses normal rows, continuation (↳) rows, and skips closed roles", () => {
        const entries = parseSimplifyReadme(README);
        expect(entries).toHaveLength(3); // Initech is closed (🔒, no link) → skipped
        expect(entries[0]).toMatchObject({
            company: "Acme",
            role: "Software Engineer",
            location: "New York, NY",
            applyUrl: "https://job-boards.greenhouse.io/acme/jobs/123",
            source: "github:simplify",
        });
        // Continuation row reuses the previous company.
        expect(entries[1].company).toBe("Acme");
        expect(entries[1].role).toBe("Backend Engineer");
        // HTML entity in the URL is decoded.
        expect(entries[1].applyUrl).toBe("https://boards.greenhouse.io/acme/jobs/456?utm=x&ref=y");
        // Markdown-link apply cell.
        expect(entries[2]).toMatchObject({ company: "Globex", applyUrl: "https://globex.wd5.myworkdayjobs.com/job/789" });
    });
    it("returns nothing for a README with no table", () => {
        expect(parseSimplifyReadme("# Title\n\nNo jobs here.")).toHaveLength(0);
    });
});
describe("extractUrl / cellText", () => {
    it("extracts href, markdown-link, and raw URLs", () => {
        expect(extractUrl('<a href="https://x.com/a">apply</a>')).toBe("https://x.com/a");
        expect(extractUrl("[Apply](https://x.com/b)")).toBe("https://x.com/b");
        expect(extractUrl("see https://x.com/c here")).toBe("https://x.com/c");
        expect(extractUrl("🔒")).toBeUndefined();
    });
    it("reduces a cell to plain text", () => {
        expect(cellText("**[Acme](https://acme.com)**")).toBe("Acme");
        expect(cellText("<b>Role</b>")).toBe("Role");
    });
});
describe("parseRepoSlug / resolveAggregatorType", () => {
    it("parses owner/repo from a github URL", () => {
        expect(parseRepoSlug("https://github.com/SimplifyJobs/New-Grad-Positions")).toEqual({ owner: "SimplifyJobs", repo: "New-Grad-Positions" });
        expect(parseRepoSlug("https://acme.com/x")).toBeNull();
    });
    it("classifies aggregator types", () => {
        expect(resolveAggregatorType("https://github.com/SimplifyJobs/New-Grad-Positions")).toBe("github");
        expect(resolveAggregatorType("https://jobright.ai/jobs/1")).toBe("listing");
        expect(resolveAggregatorType("https://app.simplify.jobs/p/abc")).toBe("listing");
        expect(resolveAggregatorType("https://acme.com")).toBeNull();
    });
});
describe("pickEntry", () => {
    const entries = parseSimplifyReadme(README);
    it("matches the task against company/role", () => {
        expect(pickEntry(entries, "apply to the Globex new grad role")?.company).toBe("Globex");
    });
    it("falls back to the first entry when nothing matches", () => {
        expect(pickEntry(entries, "")?.company).toBe("Acme");
    });
});
describe("parseSimplifyListings", () => {
    const data = [
        { company_name: "GM", title: "SWE Early Career", url: "https://gm.wd5.myworkdayjobs.com/job/1", locations: ["Markham, ON"], active: true, is_visible: true },
        { company_name: "Closed Co", title: "Old Role", url: "https://x.com/2", active: false, is_visible: true },
        { company_name: "Hidden Co", title: "Hidden", url: "https://x.com/3", active: true, is_visible: false },
        { company_name: "NoUrl Co", title: "NoUrl", url: "", active: true, is_visible: true },
    ];
    it("keeps only active + visible postings with a real URL", () => {
        const entries = parseSimplifyListings(data);
        expect(entries).toHaveLength(1);
        expect(entries[0]).toMatchObject({ company: "GM", role: "SWE Early Career", location: "Markham, ON", applyUrl: "https://gm.wd5.myworkdayjobs.com/job/1", source: "github:simplify" });
    });
    it("returns [] for non-array input", () => {
        expect(parseSimplifyListings(null)).toEqual([]);
        expect(parseSimplifyListings({})).toEqual([]);
    });
});
describe("ingestGithubRepo — listings.json preferred", () => {
    it("uses listings.json when present (no README parse needed)", async () => {
        const listings = [{ company_name: "Acme", title: "New Grad SWE", url: "https://acme.com/apply/1", locations: ["NYC"], active: true, is_visible: true }];
        const calls = [];
        const fakeFetch = (async (url) => {
            calls.push(url);
            if (url.includes("api.github.com"))
                return { ok: true, json: async () => ({ default_branch: "dev" }) };
            if (url.includes("listings.json"))
                return { ok: true, json: async () => listings };
            return { ok: false, json: async () => ({}), text: async () => "" };
        });
        const entries = await ingestGithubRepo("https://github.com/SimplifyJobs/New-Grad-Positions", fakeFetch);
        expect(entries).toHaveLength(1);
        expect(entries[0].applyUrl).toBe("https://acme.com/apply/1");
        expect(calls.some((u) => u.includes("listings.json"))).toBe(true);
        expect(calls.some((u) => u.includes("README.md"))).toBe(false); // never needed
    });
});
describe("ingestGithubRepo (README fallback)", () => {
    it("resolves the default branch then fetches + parses the README", async () => {
        const calls = [];
        const fakeFetch = (async (url) => {
            calls.push(url);
            if (url.includes("api.github.com")) {
                return { ok: true, json: async () => ({ default_branch: "dev" }) };
            }
            if (url.includes("/dev/README.md")) {
                return { ok: true, text: async () => README };
            }
            return { ok: false, text: async () => "", json: async () => ({}) };
        });
        const entries = await ingestGithubRepo("https://github.com/SimplifyJobs/New-Grad-Positions", fakeFetch);
        expect(entries.length).toBe(3);
        expect(calls.some((u) => u.includes("api.github.com"))).toBe(true);
        expect(calls.some((u) => u.includes("/dev/README.md"))).toBe(true);
    });
    it("returns [] for a non-github URL", async () => {
        expect(await ingestGithubRepo("https://acme.com", (async () => ({ ok: false })))).toEqual([]);
    });
});
