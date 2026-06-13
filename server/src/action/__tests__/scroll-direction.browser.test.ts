/**
 * #9 — scrollElement(id, direction) dropped the direction: it only scrolled the
 * element into view. The LLM that asks to scroll down near an element expects the
 * surrounding scrollable area to actually move. Now it scrolls the element's
 * nearest scrollable ancestor in the requested direction too.
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { chromium, type Browser, type Page } from "playwright-core";
import { captureSnapshot } from "../../perception/snapshot.js";
import { scrollElement } from "../act.js";

const FIXTURE = `<!DOCTYPE html>
<html>
<body>
  <div id="box" style="height:100px;overflow:auto;border:1px solid #000">
    <button id="top" aria-label="Top Item" style="height:30px;width:100%">Top</button>
    <div style="height:1000px">tall content</div>
  </div>
</body>
</html>`;

describe("scrollElement — honors direction with an id", () => {
  let browser: Browser;
  let page: Page;
  let cdp: any;

  beforeAll(async () => {
    browser = await chromium.launch();
    page = await browser.newPage();
    await page.setContent(FIXTURE, { waitUntil: "load" });
    await page.waitForTimeout(200);
    cdp = await page.context().newCDPSession(page);
    await cdp.send("Page.enable").catch(() => {});
    await cdp.send("DOM.enable").catch(() => {});
    await cdp.send("Runtime.enable").catch(() => {});
    await cdp.send("Accessibility.enable").catch(() => {});
  }, 60000);

  afterAll(async () => {
    await browser?.close();
  });

  it("scrolls the element's scrollable ancestor down", async () => {
    const before = await page.evaluate(() => document.getElementById("box")!.scrollTop);
    expect(before).toBe(0);

    const snap = await captureSnapshot(cdp);
    const btn = snap.elements.find((e) => e.role === "button" && e.label === "Top Item");
    expect(btn).toBeTruthy();

    const res = await scrollElement(cdp, btn!.id, "down");
    expect(res.ok, res.output).toBe(true);

    const after = await page.evaluate(() => document.getElementById("box")!.scrollTop);
    expect(after).toBeGreaterThan(0);
  }, 30000);
});
