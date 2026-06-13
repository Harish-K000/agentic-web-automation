/**
 * press_key — focus an element by backendNodeId and dispatch a key (Enter, Tab,
 * Escape, ArrowDown/Up). Replaces the Enter-press that workday_search_prompt did
 * internally; now any typeahead/search field works: fill -> press_key("Enter").
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { chromium, type Browser, type Page } from "playwright-core";
import { captureSnapshot } from "../../perception/snapshot.js";
import { fillField, pressKey } from "../act.js";

const FIXTURE = `<!DOCTYPE html>
<html>
<body>
  <input id="s" aria-label="Search" style="width:200px;height:30px" />
  <output id="log">none</output>
  <script>
    const s = document.getElementById('s');
    s.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') document.getElementById('log').textContent = 'enter:' + s.value;
    });
  </script>
</body>
</html>`;

describe("pressKey", () => {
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

  it("dispatches Enter to the focused field", async () => {
    const snap = await captureSnapshot(cdp);
    const field = snap.elements.find((e) => e.role === "textbox" && e.label === "Search");
    expect(field, "input should be in snapshot").toBeTruthy();

    await fillField(cdp, field!.id, "UC Berk");
    const res = await pressKey(cdp, field!.id, "Enter");
    expect(res.ok, res.output).toBe(true);

    const log = await page.evaluate(() => document.getElementById("log")!.textContent);
    expect(log).toBe("enter:UC Berk");
  }, 30000);

  it("rejects an unsupported key", async () => {
    const snap = await captureSnapshot(cdp);
    const field = snap.elements.find((e) => e.role === "textbox" && e.label === "Search");
    const res = await pressKey(cdp, field!.id, "F13" as any);
    expect(res.ok).toBe(false);
  }, 30000);
});
