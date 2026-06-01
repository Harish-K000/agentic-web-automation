/**
 * MCP tool definitions and prompt templates.
 *
 * Pure data — no runtime dependencies. Loaded by the MCP server (index.ts).
 */
import { readFileSync } from "fs";
import { join, dirname } from "path";
import { fileURLToPath } from "url";
// --- Tool definitions ---
export const TOOLS = [
    {
        name: "browser_run_task",
        description: `Run a browser automation task. Controls the user's real Chrome browser with their existing logins, cookies, and sessions.

An autonomous runtime owns perception, planning, action, and verification — it navigates, clicks, types, and fills forms without you choosing low-level steps. Blocks until complete or timeout. You can run multiple calls in parallel.

WHEN TO USE — only when you need a real browser and no other tool can do it:
- Clicking, typing, filling forms, navigating menus, selecting dropdowns
- Job applications (Workday, Greenhouse, Lever) — the runtime is specifically hardened for these
- Authenticated pages: read a Jira ticket, check GitHub PR status, pull data from an analytics dashboard
- Dynamic / JS-rendered pages: SPAs, dashboards, infinite scroll
- Multi-step tasks: "find flights from A to B, compare prices, and pick the cheapest"

WHEN NOT TO USE — always prefer faster tools first:
- If you have an API, MCP tool, or CLI command that can accomplish the task, use that instead
- Factual or general knowledge questions — just answer directly
- Web search — use built-in web search or a search MCP
- Reading public/static pages — use a fetch, reader, or web scraping tool
- GitHub, Jira, Slack, etc. — use their dedicated API or MCP tool if available

Return statuses:
- "complete" — task finished, result in "answer"
- "blocked" — runtime needs clarification. Call browser_continue with the answer.
- "error" — task failed
- "timeout" — still running after timeout. Call browser_continue to resume.`,
        inputSchema: {
            type: "object",
            properties: {
                task: {
                    type: "string",
                    description: "What you want done. Be specific: include the website, the goal, and any details that matter.",
                },
                url: {
                    type: "string",
                    description: "Starting URL to navigate to before the task begins.",
                },
                context: {
                    type: "string",
                    description: "All the information the runtime may need: form field values, credentials, choices, profile data, file paths.",
                },
            },
            required: ["task"],
        },
    },
    {
        name: "browser_continue",
        description: `Resume a browser session that returned "blocked" or "timeout". Sends a follow-up message to the running session.

Use cases:
- Unblock: answer a question the runtime asked ("which option should I pick?")
- Continue after timeout: the task is still running — send guidance to continue
- Correct or refine: "actually use the second address instead"`,
        inputSchema: {
            type: "object",
            properties: {
                session_id: { type: "string", description: "Session ID from browser_run_task." },
                message: { type: "string", description: "Answer to unblock the runtime, or continuation instructions." },
            },
            required: ["session_id", "message"],
        },
    },
    {
        name: "browser_status",
        description: `Check the current status of one or all browser sessions.

Returns session ID, status (complete/blocked/running/error/stopped), task description, last answer, and any active blocker.`,
        inputSchema: {
            type: "object",
            properties: {
                session_id: { type: "string", description: "Check a specific session. If omitted, returns all sessions." },
            },
        },
    },
    {
        name: "browser_stop",
        description: `Stop a browser session. Without "remove" the session can still be resumed with browser_continue. With "remove: true" the session is permanently deleted.`,
        inputSchema: {
            type: "object",
            properties: {
                session_id: { type: "string", description: "Session to stop." },
                remove: { type: "boolean", description: "If true, delete the session record permanently." },
            },
            required: ["session_id"],
        },
    },
];
// --- Prompt definitions ---
export const PROMPTS = [
    {
        name: "linkedin-prospector",
        description: "Find people on LinkedIn and send personalized connection requests. Uses your real signed-in browser — LinkedIn has no API for this. Supports networking, sales, partnerships, and hiring strategies. Each connection note is unique.",
        arguments: [
            { name: "goal", description: "What you're trying to achieve: networking, sales, partnerships, hiring, or market-research", required: true },
            { name: "topic", description: "Topic, industry, or product area (e.g., 'browser automation', 'AI DevTools')", required: true },
            { name: "count", description: "How many people to find (default: 15)", required: false },
            { name: "context", description: "Extra context: your product, company, what you offer, who your ideal target is", required: false },
        ],
    },
    {
        name: "e2e-tester",
        description: "Test a web app in your real browser — click through flows and report what's broken with screenshots and code references. Gathers context from the codebase first, then uses the browser only for UI interaction and visual verification. Works on localhost, staging, and preview URLs.",
        arguments: [
            { name: "url", description: "App URL to test (e.g., 'localhost:3000', 'staging.myapp.com')", required: true },
            { name: "what", description: "What to test: 'signup flow', 'checkout', 'everything', or 'what I just changed'", required: false },
            { name: "credentials", description: "Test login credentials if needed (e.g., 'test@test.com / password123')", required: false },
        ],
    },
    {
        name: "social-poster",
        description: "Post content across social platforms from your real signed-in browser. Drafts platform-adapted versions (tone, length, format), shows them for approval, then posts sequentially. Works with LinkedIn, Twitter/X, Reddit, Hacker News, and Product Hunt.",
        arguments: [
            { name: "content", description: "What to post about: a topic, announcement, 'our latest release', or the exact text", required: true },
            { name: "platforms", description: "Where to post: 'linkedin', 'twitter', 'reddit', 'hackernews', 'producthunt', or 'all' (default: linkedin + twitter)", required: false },
            { name: "context", description: "Extra context: link to include, images, tone preference, target audience", required: false },
        ],
    },
    {
        name: "x-marketer",
        description: "Find conversations on X/Twitter where people discuss problems your product solves, research each author, draft voice-matched replies, and post from your real signed-in account. Supports three modes: conversations (find pain points), influencers (warm up large accounts), brand (monitor mentions). Loads your voice profile for natural-sounding replies.",
        arguments: [
            { name: "product", description: "Product name, URL, and one-line description", required: true },
            { name: "keywords", description: "Search terms to find relevant conversations (comma-separated)", required: true },
            { name: "mode", description: "conversations (default), influencers, or brand", required: false },
            { name: "count", description: "How many engagements per session (default: 10, max: 15)", required: false },
            { name: "context", description: "Extra context: pain points, competitors to avoid, tone preference", required: false },
        ],
    },
];
// --- Skill file loader + prompt templates ---
const __skillDir = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "skills");
function loadSkillContent(skillName) {
    const skillPath = join(__skillDir, skillName, "SKILL.md");
    try {
        const raw = readFileSync(skillPath, "utf-8");
        return raw.replace(/^---[\s\S]*?---\n*/, ""); // Strip YAML frontmatter
    }
    catch {
        return `Error: Could not read ${skillName}/SKILL.md. Make sure the file exists at server/skills/${skillName}/SKILL.md`;
    }
}
export const PROMPT_TEMPLATES = {
    "linkedin-prospector": (args) => {
        const count = args.count || "15";
        const goal = (args.goal || "networking").toLowerCase();
        const topic = args.topic || "";
        const context = args.context || "";
        return {
            description: "Find LinkedIn prospects and send personalized connections",
            messages: [
                {
                    role: "user",
                    content: {
                        type: "text",
                        text: `Find ${count} people on LinkedIn related to "${topic}" and send personalized connection requests.

My goal: **${goal}**
${context ? `\nContext about me/my product: ${context}` : ""}

${loadSkillContent("linkedin-prospector")}`,
                    },
                },
            ],
        };
    },
    "e2e-tester": (args) => {
        const url = args.url || "localhost:3000";
        const what = args.what || "";
        const credentials = args.credentials || "";
        return {
            description: "Test a web app in a real browser and report findings",
            messages: [
                {
                    role: "user",
                    content: {
                        type: "text",
                        text: `Test my web app at ${url} in a real browser and report what's working and what's broken.
${what ? `\nFocus on: ${what}` : ""}
${credentials ? `\nTest credentials: ${credentials}` : ""}

${loadSkillContent("e2e-tester")}`,
                    },
                },
            ],
        };
    },
    "social-poster": (args) => {
        const content = args.content || "";
        const platforms = args.platforms || "linkedin, twitter";
        const context = args.context || "";
        return {
            description: "Draft and post content across social platforms",
            messages: [
                {
                    role: "user",
                    content: {
                        type: "text",
                        text: `Post about this across social platforms: "${content}"

Platforms: ${platforms}
${context ? `\nExtra context: ${context}` : ""}

${loadSkillContent("social-poster")}`,
                    },
                },
            ],
        };
    },
    "x-marketer": (args) => {
        const product = args.product || "";
        const keywords = args.keywords || "";
        const mode = args.mode || "conversations";
        const count = args.count || "10";
        const context = args.context || "";
        return {
            description: "Find X/Twitter conversations and draft voice-matched replies",
            messages: [
                {
                    role: "user",
                    content: {
                        type: "text",
                        text: `Run the x-marketer skill.

Product: ${product}
Mode: ${mode}
Keywords: ${keywords}
Count: ${count}
${context ? `Extra context: ${context}` : ""}

${loadSkillContent("x-marketer")}`,
                    },
                },
            ],
        };
    },
};
