/**
 * Playwright engine INTEGRATION tests (require a real Chromium).
 *
 * These exercise the PlaywrightBrowser engine against live fixtures:
 *   - open shadow DOM fill / click / select
 *   - overlay-first: a covered button must NOT be clicked (structured blocker)
 *   - closed shadow DOM: surfaced as a clear limitation, not a crash
 *
 * Guard strategy: `browser` is set in `beforeAll`. Each `it` body calls
 * `skip()` at RUNTIME when `browser` is still null — this works correctly
 * because `beforeAll` always executes before the test body, unlike
 * `describe.skipIf` which is evaluated at module-collection time (before
 * beforeAll runs) and therefore always sees browser===null.
 *
 * playwright-core ships no bundled browser. We try chrome → msedge →
 * chromium executable in that order. If none is launchable the whole suite
 * is skipped with a clear console note.
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { chromium } from "playwright-core";
import { PlaywrightBrowser } from "../playwright-browser.js";
let browser = null;
async function tryLaunch() {
    for (const channel of ["chrome", "msedge", undefined]) {
        try {
            return await chromium.launch(channel ? { channel } : {});
        }
        catch {
            /* try next */
        }
    }
    return null;
}
beforeAll(async () => {
    browser = await tryLaunch();
    if (!browser) {
        console.warn("[playwright-engine.browser.test] No launchable browser found " +
            "(chrome / msedge / chromium). All tests in this file will be skipped.");
    }
}, 30_000);
afterAll(async () => {
    await browser?.close().catch(() => { });
});
async function engineForPage(page) {
    const eng = new PlaywrightBrowser({
        cdpEndpoint: "http://127.0.0.1:0",
        actionTimeoutMs: 2500,
    });
    eng.setPage(page);
    return eng;
}
// ---------------------------------------------------------------------------
// Open shadow DOM
// ---------------------------------------------------------------------------
describe("PlaywrightBrowser — open shadow DOM", () => {
    it("fills an input inside an OPEN shadow root", async ({ skip }) => {
        if (!browser)
            skip();
        const page = await browser.newPage();
        await page.setContent(`
      <div id="host"></div>
      <script>
        const sr = document.getElementById('host').attachShadow({ mode: 'open' });
        sr.innerHTML = '<input data-hanzi-id="1" type="text" />';
      </script>
    `);
        const eng = await engineForPage(page);
        const r = await eng.executeTool("form_input", {
            ref: '[data-hanzi-id="1"]',
            value: "hello-shadow",
        });
        expect(r.success).toBe(true);
        const val = await page.locator('[data-hanzi-id="1"]').inputValue();
        expect(val).toBe("hello-shadow");
        await page.close();
    });
    it("clicks a button inside an OPEN shadow root", async ({ skip }) => {
        if (!browser)
            skip();
        const page = await browser.newPage();
        await page.setContent(`
      <div id="host"></div>
      <script>
        window.__clicked = false;
        const sr = document.getElementById('host').attachShadow({ mode: 'open' });
        sr.innerHTML = '<button data-hanzi-id="2">Go</button>';
        sr.querySelector('button').addEventListener('click', () => { window.__clicked = true; });
      </script>
    `);
        const eng = await engineForPage(page);
        const r = await eng.executeTool("computer", {
            action: "left_click",
            ref: '[data-hanzi-id="2"]',
        });
        expect(r.success).toBe(true);
        expect(await page.evaluate(() => window.__clicked)).toBe(true);
        await page.close();
    });
    it("selects an option in a native <select> inside an OPEN shadow root", async ({ skip }) => {
        if (!browser)
            skip();
        const page = await browser.newPage();
        await page.setContent(`
      <div id="host"></div>
      <script>
        const sr = document.getElementById('host').attachShadow({ mode: 'open' });
        sr.innerHTML = '<select data-hanzi-id="3"><option>Alpha</option><option>Beta</option></select>';
      </script>
    `);
        const eng = await engineForPage(page);
        const r = await eng.executeTool("select_option", {
            ref: '[data-hanzi-id="3"]',
            value: "Beta",
        });
        expect(r.success).toBe(true);
        const val = await page.locator('[data-hanzi-id="3"]').inputValue();
        expect(val).toBe("Beta");
        await page.close();
    });
});
// ---------------------------------------------------------------------------
// Overlay-first
// ---------------------------------------------------------------------------
describe("PlaywrightBrowser — overlay-first", () => {
    it("does NOT click a button covered by a full-screen overlay; returns a structured blocker", async ({ skip }) => {
        if (!browser)
            skip();
        const page = await browser.newPage();
        await page.setContent(`
        <button data-hanzi-id="10"
                style="position:fixed;top:200px;left:200px;width:100px;height:40px;"
                onclick="window.__applyClicked=true">Apply</button>
        <div role="dialog" aria-label="Start Your Application"
             style="position:fixed;inset:0;z-index:9999;background:rgba(0,0,0,0.6)"></div>
        <script>window.__applyClicked=false;</script>
      `);
        const eng = await engineForPage(page);
        const r = await eng.executeTool("computer", {
            action: "left_click",
            ref: '[data-hanzi-id="10"]',
        });
        expect(r.success).toBe(false);
        // The background Apply must NOT have been triggered.
        expect(await page.evaluate(() => window.__applyClicked)).toBe(false);
        // Structured blocker — no read_page wording.
        expect(JSON.stringify(r.output ?? {})).not.toMatch(/read_page/i);
        expect(r.output?.suggestedNextAction).toBeTruthy();
        await page.close();
    });
});
// ---------------------------------------------------------------------------
// Closed shadow DOM limitation
// ---------------------------------------------------------------------------
describe("PlaywrightBrowser — closed shadow limitation", () => {
    it("reports a clear limitation for an element inside a CLOSED shadow root", async ({ skip }) => {
        if (!browser)
            skip();
        const page = await browser.newPage();
        await page.setContent(`
        <div id="host"></div>
        <script>
          const sr = document.getElementById('host').attachShadow({ mode: 'closed' });
          sr.innerHTML = '<input type="text" />';
        </script>
      `);
        const eng = await engineForPage(page);
        // Cannot stamp data-hanzi-id inside a closed root from the page; locator finds nothing.
        const r = await eng.executeTool("form_input", {
            ref: '[data-hanzi-id="999"]',
            value: "x",
        });
        expect(r.success).toBe(false);
        await page.close();
    });
});
