/**
 * Playwright snapshot INTEGRATION tests (require a real Chromium).
 *
 * Verifies that buildPlaywrightSnapshot():
 *   1. Finds buttons by role/name
 *   2. Finds textboxes with label/placeholder
 *   3. Scopes to overlay root when an overlay is present (overlay-first)
 *   4. Captures listbox option fields inside a dropdown overlay
 *
 * Guard strategy: same as playwright-engine.browser.test.ts — browser is set
 * in beforeAll; each it() uses skip() at runtime when no browser is available.
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { chromium } from "playwright-core";
import { buildPlaywrightSnapshot } from "../playwright-snapshot.js";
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
        console.warn("[playwright-snapshot.browser.test] No launchable browser found. " +
            "All tests in this file will be skipped.");
    }
}, 30_000);
afterAll(async () => {
    await browser?.close().catch(() => { });
});
describe("buildPlaywrightSnapshot — button role/name", () => {
    it("exposes a visible button by its accessible name", async ({ skip }) => {
        if (!browser)
            skip();
        const page = await browser.newPage();
        await page.setContent(`
      <button aria-label="Submit Application">Submit Application</button>
      <button style="display:none">Hidden Button</button>
    `);
        const layer = await buildPlaywrightSnapshot(page);
        const names = layer.buttons.map((b) => b.label);
        expect(names.some((n) => /submit application/i.test(n))).toBe(true);
        // Hidden button must NOT appear
        expect(names.some((n) => /hidden/i.test(n))).toBe(false);
        // Each button has a non-empty CSS-selector ref
        for (const btn of layer.buttons) {
            expect(btn.ref).toMatch(/\[data-hanzi-id=/);
        }
        await page.close();
    });
    it("marks a Submit/Continue button as isPrimary", async ({ skip }) => {
        if (!browser)
            skip();
        const page = await browser.newPage();
        await page.setContent(`
      <button>Cancel</button>
      <button>Save and Continue</button>
    `);
        const layer = await buildPlaywrightSnapshot(page);
        const primary = layer.buttons.find((b) => b.isPrimary);
        expect(primary).toBeTruthy();
        expect(primary?.label).toMatch(/save and continue/i);
        await page.close();
    });
});
describe("buildPlaywrightSnapshot — textbox label/placeholder", () => {
    it("exposes a textbox with aria-label", async ({ skip }) => {
        if (!browser)
            skip();
        const page = await browser.newPage();
        await page.setContent(`
      <input type="text" aria-label="First Name" />
      <input type="text" placeholder="Last Name" />
    `);
        const layer = await buildPlaywrightSnapshot(page);
        const labels = layer.fields.map((f) => f.label);
        expect(labels.some((l) => /first name/i.test(l))).toBe(true);
        // Each field has a ref
        for (const f of layer.fields) {
            expect(f.ref).toMatch(/\[data-hanzi-id=/);
        }
        await page.close();
    });
    it("exposes a required textbox with required flag", async ({ skip }) => {
        if (!browser)
            skip();
        const page = await browser.newPage();
        await page.setContent(`
      <input type="text" aria-label="Email" aria-required="true" />
    `);
        const layer = await buildPlaywrightSnapshot(page);
        const emailField = layer.fields.find((f) => /email/i.test(f.label));
        expect(emailField).toBeTruthy();
        expect(emailField?.required).toBe(true);
        expect(layer.requiredMissing).toBeGreaterThan(0);
        await page.close();
    });
});
describe("buildPlaywrightSnapshot — overlay-first scoping", () => {
    it("suppresses background buttons when a dialog overlay is active", async ({ skip }) => {
        if (!browser)
            skip();
        const page = await browser.newPage();
        await page.setContent(`
      <button onclick="window.__bg=true">Apply</button>
      <div role="dialog" aria-label="Confirm"
           style="position:fixed;inset:0;z-index:9999;background:#fff;display:flex;flex-direction:column;align-items:center;justify-content:center;">
        <button>Confirm</button>
        <button>Cancel</button>
      </div>
    `);
        const layer = await buildPlaywrightSnapshot(page);
        expect(layer.hasOverlay).toBe(true);
        const labels = layer.buttons.map((b) => b.label.toLowerCase());
        // Background "Apply" must NOT appear while dialog is active
        expect(labels.some((l) => l === "apply")).toBe(false);
        // Dialog buttons ARE present
        expect(labels.some((l) => /confirm/i.test(l))).toBe(true);
        await page.close();
    });
    it("returns hasOverlay=false and background buttons when no overlay", async ({ skip }) => {
        if (!browser)
            skip();
        const page = await browser.newPage();
        await page.setContent(`
      <button>Apply Now</button>
      <button>Sign In</button>
    `);
        const layer = await buildPlaywrightSnapshot(page);
        expect(layer.hasOverlay).toBe(false);
        const labels = layer.buttons.map((b) => b.label.toLowerCase());
        expect(labels.some((l) => /apply now/i.test(l))).toBe(true);
        await page.close();
    });
});
describe("buildPlaywrightSnapshot — listbox options", () => {
    it("captures option fields from a visible listbox overlay", async ({ skip }) => {
        if (!browser)
            skip();
        const page = await browser.newPage();
        await page.setContent(`
      <div role="listbox" aria-label="Country"
           style="position:fixed;top:50px;left:50px;z-index:200;background:#fff;padding:8px;border:1px solid #ccc;">
        <div role="option" tabindex="0">United States</div>
        <div role="option" tabindex="0">Canada</div>
        <div role="option" tabindex="0">United Kingdom</div>
      </div>
    `);
        const layer = await buildPlaywrightSnapshot(page);
        // Overlay detected (listbox is a recognized overlay candidate)
        expect(layer.hasOverlay).toBe(true);
        // Options captured as fields
        const optLabels = layer.fields.map((f) => f.label);
        expect(optLabels.some((l) => /united states/i.test(l))).toBe(true);
        expect(optLabels.some((l) => /canada/i.test(l))).toBe(true);
        // Each option has a ref
        for (const f of layer.fields) {
            expect(f.ref).toMatch(/\[data-hanzi-id=/);
        }
        await page.close();
    });
});
