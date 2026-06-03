/**
 * Layer 2 — REFUTED, kept as a regression guard.
 *
 * The review claimed CDP Input.dispatchMouseEvent only emits mouse events, so
 * components wired to onPointerDown/onPointerUp (Radix, Workday WC) never react.
 * This is NOT true on modern Chromium: a trusted mouse press dispatched at
 * coordinates flows through the renderer's input pipeline and synthesizes the
 * full pointerdown -> mousedown -> pointerup -> mouseup -> click sequence. The
 * coordinate path (clickElement's primary path) therefore drives pointer-only
 * handlers correctly. This test locks that behavior so a future refactor that
 * makes element.click() the primary mechanism (which would NOT fire pointer
 * events) is caught.
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { chromium, type Browser, type Page } from "playwright-core";
import { captureSnapshot } from "../../perception/snapshot.js";
import { clickElement } from "../act.js";

const FIXTURE = `<!DOCTYPE html>
<html>
<body>
  <button id="b" aria-label="Go" style="width:140px;height:40px">Go</button>
  <script>
    window.__seen = {};
    const b = document.getElementById('b');
    ['pointerdown','pointerup','mousedown','mouseup','click'].forEach((t) => {
      b.addEventListener(t, () => { window.__seen[t] = true; });
    });
  </script>
</body>
</html>`;

describe("clickElement — pointer events", () => {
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

  it("fires pointerdown + pointerup + click on a button", async () => {
    const snap = await captureSnapshot(cdp);
    const btn = snap.elements.find((e) => e.role === "button" && e.label === "Go");
    expect(btn, "button should be in snapshot").toBeTruthy();

    const res = await clickElement(cdp, btn!.id);
    expect(res.ok, res.output).toBe(true);
    await page.waitForTimeout(100);

    const seen = await page.evaluate(() => (window as any).__seen);
    expect(seen).toMatchObject({ pointerdown: true, pointerup: true, click: true });
  }, 30000);
});
