/**
 * Task 10 — Set-of-Marks overlay screenshot.
 * Draws numbered boxes, captures, and self-cleans the overlay container.
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { chromium, type Browser, type Page } from "playwright-core";
import { captureSnapshot } from "../snapshot.js";
import { withMarks, MARK_CONTAINER_ID } from "../set-of-marks.js";

const FIXTURE = `<!DOCTYPE html><html><body style="margin:0">
  <button aria-label="One" style="position:fixed;top:10px;left:10px;width:80px;height:30px">1</button>
  <button aria-label="Two" style="position:fixed;top:60px;left:10px;width:80px;height:30px">2</button>
  <button aria-label="Three" style="position:fixed;top:110px;left:10px;width:80px;height:30px">3</button>
</body></html>`;

describe("withMarks", () => {
  let browser: Browser;
  let page: Page;
  let cdp: any;

  beforeAll(async () => {
    browser = await chromium.launch();
    page = await browser.newPage();
    await page.setViewportSize({ width: 400, height: 300 });
    await page.setContent(FIXTURE, { waitUntil: "load" });
    cdp = await page.context().newCDPSession(page);
    await cdp.send("Page.enable").catch(() => {});
    await cdp.send("DOM.enable").catch(() => {});
    await cdp.send("Runtime.enable").catch(() => {});
    await cdp.send("Accessibility.enable").catch(() => {});
  }, 60000);

  afterAll(async () => {
    await browser?.close();
  });

  it("returns a PNG and removes the overlay afterwards", async () => {
    const snap = await captureSnapshot(cdp);
    expect(snap.elements.length).toBeGreaterThanOrEqual(3);

    const shot = await withMarks(cdp, snap.elements);
    expect(shot).toBeTruthy();
    expect(shot!.mediaType).toBe("image/png");

    const leftover = await page.evaluate(
      (id) => document.getElementById(id) !== null,
      MARK_CONTAINER_ID,
    );
    expect(leftover, "overlay container must be removed").toBe(false);
  }, 30000);
});
