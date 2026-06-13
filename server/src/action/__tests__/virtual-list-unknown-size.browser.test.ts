/**
 * Layer 5A — a virtual list that reports aria-setsize="-1" (unknown total) must
 * still be scanned in full. The old code fell back to the mounted-window count
 * (~5) as the total and exited after the first window, so a target in a later
 * window was never found (VIRTUAL_OPTION_NOT_FOUND).
 *
 * Fixture mounts only a 5-row window and re-renders on scroll, mirroring
 * ReactVirtualized / Workday's activeListContainer. "Zimbabwe" sits at the very
 * end (posinset 30), reachable only after scrolling past several windows.
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { chromium, type Browser, type Page } from "playwright-core";
import { selectFromVirtualList } from "../widgets.js";

const FIXTURE = `<!DOCTYPE html>
<html>
<body>
  <div id="list" data-automation-id="activeListContainer"
       style="height:96px;overflow:auto;position:relative;border:1px solid #000">
    <div id="spacer" style="height:960px"></div>
    <div id="rows"></div>
  </div>
  <output id="picked">none</output>
  <input id="committed" aria-label="Country" />
  <script>
    const ROWH = 32, TOTAL = 30, WIN = 5;
    const names = [];
    for (let i = 0; i < TOTAL; i++) names.push('Country ' + (i + 1));
    names[TOTAL - 1] = 'Zimbabwe';
    const list = document.getElementById('list');
    const rowsEl = document.getElementById('rows');
    function render() {
      const start = Math.max(0, Math.floor(list.scrollTop / ROWH));
      const end = Math.min(TOTAL, start + WIN);
      rowsEl.innerHTML = '';
      for (let i = start; i < end; i++) {
        const d = document.createElement('div');
        d.setAttribute('role', 'option');
        d.setAttribute('aria-setsize', '-1');
        d.setAttribute('aria-posinset', String(i + 1));
        d.style.position = 'absolute';
        d.style.top = (i * ROWH) + 'px';
        d.style.height = ROWH + 'px';
        d.style.width = '100%';
        d.textContent = names[i];
        d.addEventListener('click', () => {
          document.getElementById('picked').textContent = names[i];
          document.getElementById('committed').value = names[i];
        });
        rowsEl.appendChild(d);
      }
    }
    list.addEventListener('scroll', render);
    render();
  </script>
</body>
</html>`;

describe("selectFromVirtualList — unknown size (aria-setsize=-1)", () => {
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
  }, 60000);

  afterAll(async () => {
    await browser?.close();
  });

  it("scans past the first window to find a late option", async () => {
    const res = await selectFromVirtualList(cdp, '[data-automation-id="activeListContainer"]', "Zimbabwe");
    expect(res.ok, res.message ?? res.errorCode).toBe(true);
    expect(res.selectedText).toBe("Zimbabwe");

    const picked = await page.evaluate(() => document.getElementById("picked")!.textContent);
    expect(picked).toBe("Zimbabwe");
  }, 30000);
});
