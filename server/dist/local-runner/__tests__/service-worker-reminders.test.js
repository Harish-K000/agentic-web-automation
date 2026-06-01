/**
 * Regression tests: model-visible reminder strings in service-worker.js
 * must not reference low-level browser tools.
 *
 * Strategy: for each known reminder/nudge, locate its distinctive prefix in
 * the source file and extract the surrounding content up to the closing tag
 * or quote. This is more robust than a generic template-literal regex which
 * can accidentally match unrelated code.
 *
 * A failure here means a model-visible message was accidentally updated to
 * mention an old tool (read_page, computer, form_input, etc.) rather than
 * the four allowed high-level browser-agent tools.
 */
import { describe, it, expect } from "vitest";
import { readFile } from "fs/promises";
import { join } from "path";
const SW_PATH = join(__dirname, "../../../../src/background/service-worker.js");
/** Low-level tool names that must never appear in model-visible reminders. */
const BANNED_TERMS = [
    "read_page",
    "tabs_context",
    "computer",
    "form_input",
    "file_upload",
    "get_page_text",
    "javascript_tool",
    "verify_action",
    "run_script",
    "screenshot=true",
    "keyboard navigation",
    "different selector",
];
/** High-level tools — at least one must appear in every guidance reminder. */
const ALLOWED_TOOLS = [
    "browser_run_task",
    "browser_continue",
    "browser_status",
    "browser_stop",
];
/**
 * Extract the content of a <system-reminder> block from the source, given a
 * distinctive substring that appears early in that reminder's content.
 * Returns the full reminder text (between the tags) or null if not found.
 */
function extractReminder(source, distinctivePrefix) {
    const tagOpen = "<system-reminder>";
    const tagClose = "</system-reminder>";
    const idx = source.indexOf(distinctivePrefix);
    if (idx === -1)
        return null;
    // Walk backward to find the opening tag
    const openIdx = source.lastIndexOf(tagOpen, idx);
    if (openIdx === -1)
        return null;
    const closeIdx = source.indexOf(tagClose, idx);
    if (closeIdx === -1)
        return null;
    return source.slice(openIdx + tagOpen.length, closeIdx).trim();
}
/**
 * Extract the content of a const nudge declaration (backtick string) by name.
 * The const must be in the form: const <name> = `...`;
 * Returns the string content or null.
 */
function extractNudge(source, constName) {
    // Find `const <name> = `` and extract up to the closing backtick-semicolon.
    // We look for the pattern and then take everything until the next standalone backtick.
    const prefix = `const ${constName} = \``;
    const start = source.indexOf(prefix);
    if (start === -1)
        return null;
    const contentStart = start + prefix.length;
    // Find the closing backtick — look for backtick followed by ; (end of const)
    // This is a simplified extraction that works for single-level template literals.
    const closeIdx = source.indexOf("`;", contentStart);
    if (closeIdx === -1)
        return null;
    return source.slice(contentStart, closeIdx).trim();
}
// ---------------------------------------------------------------------------
describe("service-worker.js model-visible reminders — banned term check", () => {
    let source = "";
    async function load() {
        if (!source)
            source = await readFile(SW_PATH, "utf8");
    }
    // ── Known reminder extraction ─────────────────────────────────────────────
    it("timeout reminder: found in source and free of low-level tool names", async () => {
        await load();
        const content = extractReminder(source, "timed out before any browser-agent tool");
        expect(content, "timeout reminder not found — was it moved?").not.toBeNull();
        for (const term of BANNED_TERMS) {
            expect(content, `timeout reminder contains banned term '${term}'`).not.toContain(term);
        }
        const mentionsTool = ALLOWED_TOOLS.some((t) => content.includes(t));
        expect(mentionsTool, "timeout reminder should mention at least one high-level tool").toBe(true);
    });
    it("loop-detected reminder: found in source and free of low-level tool names", async () => {
        await load();
        const content = extractReminder(source, "Loop detected: the same action has failed");
        expect(content, "loop-detected reminder not found — was it moved?").not.toBeNull();
        for (const term of BANNED_TERMS) {
            expect(content, `loop reminder contains banned term '${term}'`).not.toContain(term);
        }
        const mentionsTool = ALLOWED_TOOLS.some((t) => content.includes(t));
        expect(mentionsTool, "loop reminder should mention at least one high-level tool").toBe(true);
    });
    it("same-URL stall reminder: found in source and free of low-level tool names", async () => {
        await load();
        const content = extractReminder(source, "The session has spent");
        expect(content, "same-URL reminder not found — was it moved?").not.toContain("screenshot=true");
        expect(content, "same-URL reminder not found — was it moved?").not.toBeNull();
        for (const term of BANNED_TERMS) {
            expect(content, `same-URL reminder contains banned term '${term}'`).not.toContain(term);
        }
        const mentionsTool = ALLOWED_TOOLS.some((t) => content.includes(t));
        expect(mentionsTool, "same-URL reminder should mention at least one high-level tool").toBe(true);
    });
    it("genericNudge: found in source and free of low-level tool names", async () => {
        await load();
        const content = extractNudge(source, "genericNudge");
        expect(content, "genericNudge const not found").not.toBeNull();
        for (const term of BANNED_TERMS) {
            expect(content, `genericNudge contains banned term '${term}'`).not.toContain(term);
        }
        const mentionsTool = ALLOWED_TOOLS.some((t) => content.includes(t));
        expect(mentionsTool, "genericNudge should mention at least one high-level tool").toBe(true);
    });
    it("jobNudge: found in source and free of low-level tool names", async () => {
        await load();
        const content = extractNudge(source, "jobNudge");
        expect(content, "jobNudge const not found").not.toBeNull();
        for (const term of BANNED_TERMS) {
            expect(content, `jobNudge contains banned term '${term}'`).not.toContain(term);
        }
        const mentionsTool = ALLOWED_TOOLS.some((t) => content.includes(t));
        expect(mentionsTool, "jobNudge should mention at least one high-level tool").toBe(true);
    });
    // ── TASK log label ────────────────────────────────────────────────────────
    it("TASK log label varies by status (TASK BLOCKED for blocked, TASK COMPLETE only for completed)", async () => {
        await load();
        // The label selection block must contain all four status labels.
        expect(source).toContain("TASK COMPLETE");
        expect(source).toContain("TASK BLOCKED");
        expect(source).toContain("TASK FAILED");
        expect(source).toContain("TASK STOPPED");
        // Confirm they are wired to status values, not always emitting COMPLETE.
        const labelBlock = source.match(/_taskLogLabel[\s\S]{0,500}TASK STOPPED/)?.[0] ?? "";
        expect(labelBlock).toContain("'completed'");
        expect(labelBlock).toContain("'blocked'");
    });
    // ── Broad scan of named reminder patterns (belt-and-suspenders) ───────────
    it("comprehensive: none of the 5 known reminders contain any banned term", async () => {
        await load();
        const toCheck = [
            ["timeout reminder", extractReminder(source, "timed out before any browser-agent tool")],
            ["loop-detected reminder", extractReminder(source, "Loop detected: the same action has failed")],
            ["same-URL reminder", extractReminder(source, "The session has spent")],
            ["genericNudge", extractNudge(source, "genericNudge")],
            ["jobNudge", extractNudge(source, "jobNudge")],
        ];
        const failures = [];
        for (const [name, content] of toCheck) {
            if (!content) {
                failures.push(`  [${name}] NOT FOUND in source`);
                continue;
            }
            for (const term of BANNED_TERMS) {
                if (content.includes(term)) {
                    failures.push(`  [${name}] contains banned term '${term}': "${content.slice(0, 120)}..."`);
                }
            }
        }
        expect(failures, `\nBanned terms found in model-visible reminders:\n${failures.join("\n")}`).toHaveLength(0);
    });
});
