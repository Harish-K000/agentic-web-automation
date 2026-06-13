/**
 * Task 9 — CDP screenshot capture.
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { chromium, type Browser, type Page } from "playwright-core";
import { captureScreenshot } from "../screenshot.js";

describe("captureScreenshot", () => {
  let browser: Browser;
  let cdp: any;

  beforeAll(async () => {
    browser = await chromium.launch();
    const page: Page = await browser.newPage();
    await page.setViewportSize({ width: 640, height: 480 });
    await page.setContent("<h1>Hello</h1>", { waitUntil: "load" });
    cdp = await page.context().newCDPSession(page);
    await cdp.send("Page.enable").catch(() => {});
  }, 60000);

  afterAll(async () => {
    await browser?.close();
  });

  it("returns a base64 PNG with positive dimensions", async () => {
    const shot = await captureScreenshot(cdp);
    expect(shot).toBeTruthy();
    expect(shot!.mediaType).toBe("image/png");
    expect(shot!.width).toBeGreaterThan(0);
    expect(shot!.height).toBeGreaterThan(0);
    // base64 round-trips and looks like a PNG header (\x89PNG)
    const buf = Buffer.from(shot!.data, "base64");
    expect(buf.length).toBeGreaterThan(8);
    expect(buf[0]).toBe(0x89);
    expect(buf.subarray(1, 4).toString("ascii")).toBe("PNG");
  }, 30000);
});
