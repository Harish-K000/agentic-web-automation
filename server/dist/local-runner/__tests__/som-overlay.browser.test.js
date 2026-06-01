/**
 * Browser-gated tests for generateSetOfMarks (real overlay + cleanup).
 * Skips at runtime when no Chrome/Chromium is launchable (same pattern as
 * playwright-engine.browser.test.ts).
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { chromium } from "playwright-core";
import { generateSetOfMarks } from "../som-overlay.js";
import { attemptSomRepair, createPlaywrightSomExecutor, SomGuard } from "../som-repair.js";
let browser = null;
async function tryLaunch() {
    for (const channel of ["chrome", "msedge", undefined]) {
        try {
            return await chromium.launch(channel ? { channel } : {});
        }
        catch { /* try next */ }
    }
    return null;
}
beforeAll(async () => {
    browser = await tryLaunch();
    if (!browser)
        console.warn("[som-overlay.browser.test] No launchable browser — skipping.");
}, 30_000);
afterAll(async () => { await browser?.close().catch(() => { }); });
describe("generateSetOfMarks", () => {
    it("marks visible interactive elements and excludes hidden/disabled/offscreen/zero-size", async ({ skip }) => {
        if (!browser)
            skip();
        const page = await browser.newPage();
        await page.setContent(`
      <button id="visible">Apply</button>
      <button id="hidden" style="display:none">Hidden</button>
      <input id="disabled" disabled value="x" />
      <a id="offscreen" href="#" style="position:absolute;left:-9999px;top:-9999px">Off</a>
      <span id="zero" role="button" style="display:inline-block;width:0;height:0">Z</span>
    `);
        const { marks, cleanup } = await generateSetOfMarks(page, { withScreenshot: false });
        try {
            const texts = marks.map((m) => `${m.tag}:${m.text}`);
            expect(marks.some((m) => m.text === "Apply" && m.tag === "button")).toBe(true);
            expect(texts.some((t) => t.includes("Hidden"))).toBe(false);
            expect(texts.some((t) => t.includes("Off"))).toBe(false);
            // disabled input and zero-size span are excluded
            expect(marks.some((m) => m.tag === "input")).toBe(false);
            expect(marks.some((m) => m.text === "Z")).toBe(false);
            // data-ai-mark attributes were stamped while marked
            const stampedBefore = await page.locator("[data-ai-mark]").count();
            expect(stampedBefore).toBeGreaterThan(0);
        }
        finally {
            await cleanup();
        }
        // cleanup removed every data-ai-mark AND the overlay root
        const stampedAfter = await page.locator("[data-ai-mark]").count();
        const overlay = await page.locator("#__hanzi_som_overlay").count();
        expect(stampedAfter).toBe(0);
        expect(overlay).toBe(0);
        await page.close();
    });
    it("cleanup runs even when no marks are present (idempotent)", async ({ skip }) => {
        if (!browser)
            skip();
        const page = await browser.newPage();
        await page.setContent(`<div>no interactive elements here</div>`);
        const { cleanup } = await generateSetOfMarks(page, { withScreenshot: false });
        await cleanup();
        await cleanup(); // idempotent — must not throw
        expect(await page.locator("#__hanzi_som_overlay").count()).toBe(0);
        await page.close();
    });
});
describe("SoM executor + attemptSomRepair on a real page", () => {
    const BLOCKER = { errorCode: "AMBIGUOUS_CHOICE", message: "ambiguous", field: "Apply" };
    it("click_mark resolves a real element, changes state, and cleanup runs afterward", async ({ skip }) => {
        if (!browser)
            skip();
        const page = await browser.newPage();
        await page.setContent(`
      <button id="apply" onclick="window.__clicked = true">Apply</button>
      <script>window.__clicked = false;</script>
    `);
        // The model picks the Apply button by its mark id.
        const brain = {
            async decide(input) {
                const apply = input.marks.find((m) => m.text === "Apply");
                return { decision: "click_mark", mark: apply.id, text: null, key: null, reason: "the apply button" };
            },
        };
        const executor = createPlaywrightSomExecutor(page, 4000);
        const guard = new SomGuard(3);
        const r = await attemptSomRepair({
            task: "apply",
            failedAction: "click Apply",
            blocker: BLOCKER,
            actionKey: "field:Apply:AMBIGUOUS_CHOICE",
            snapshotSummary: { url: page.url() },
            guard,
            visionSupported: false,
            generateMarks: () => generateSetOfMarks(page, { withScreenshot: false }),
            brain,
            executor,
            // verifyChanged runs AFTER cleanup: assert the SoM overlay/marks are gone
            // (so we inspect the real page) AND the button actually fired.
            verifyChanged: async () => {
                const overlayCount = await page.locator("#__hanzi_som_overlay").count();
                const markCount = await page.locator("[data-ai-mark]").count();
                const clicked = await page.evaluate(() => window.__clicked);
                return overlayCount === 0 && markCount === 0 && clicked === true;
            },
        });
        expect(r.ok).toBe(true);
        expect(r.changed).toBe(true);
        expect(await page.evaluate(() => window.__clicked)).toBe(true);
        // Overlay + marks remain cleaned after the whole repair.
        expect(await page.locator("[data-ai-mark]").count()).toBe(0);
        expect(await page.locator("#__hanzi_som_overlay").count()).toBe(0);
        await page.close();
    });
});
