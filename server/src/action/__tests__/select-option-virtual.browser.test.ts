/**
 * selectOption must handle virtualized dropdowns generically (not just Workday).
 * When the opened list only mounts a small window and the target sits outside it,
 * the AX re-capture can't see the target, so selectOption falls through to the
 * virtual-list scanner (scroll-by-index) — previously only reachable via
 * workday.ts. "Zimbabwe" is the last of 30 rows, never in the first window.
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { chromium, type Browser, type Page } from "playwright-core";
import { captureSnapshot } from "../../perception/snapshot.js";
import { selectOption } from "../act.js";

const FIXTURE = `<!DOCTYPE html>
<html>
<body>
  <div id="combo" role="combobox" aria-label="Country" tabindex="0"
       style="width:220px;height:30px;border:1px solid #000">pick…</div>
  <div id="lb" role="listbox" data-automation-id="activeListContainer"
       style="display:none;height:96px;overflow:auto;position:relative">
    <div id="spacer" style="height:960px"></div>
    <div id="rows"></div>
  </div>
  <input id="committed" aria-label="Chosen Country" />
  <output id="picked">none</output>
  <script>
    const ROWH = 32, TOTAL = 30, WIN = 5;
    const names = [];
    for (let i = 0; i < TOTAL; i++) names.push('Country ' + (i + 1));
    names[TOTAL - 1] = 'Zimbabwe';
    const combo = document.getElementById('combo');
    const lb = document.getElementById('lb');
    const rowsEl = document.getElementById('rows');
    function render() {
      const start = Math.max(0, Math.floor(lb.scrollTop / ROWH));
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
          combo.textContent = names[i];
          lb.style.display = 'none';
        });
        rowsEl.appendChild(d);
      }
    }
    combo.addEventListener('click', () => { lb.style.display = 'block'; render(); });
    lb.addEventListener('scroll', render);
  </script>
</body>
</html>`;

describe("selectOption — virtualized dropdown", () => {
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

  it("selects an option outside the mounted window via the virtual-list scan", async () => {
    const snap = await captureSnapshot(cdp);
    const combo = snap.elements.find((e) => e.role === "combobox" && e.label === "Country");
    expect(combo, "combobox should be in the snapshot").toBeTruthy();

    const res = await selectOption(cdp, combo!.id, "Zimbabwe");
    expect(res.ok, res.output).toBe(true);

    const picked = await page.evaluate(() => document.getElementById("picked")!.textContent);
    expect(picked).toBe("Zimbabwe");
  }, 30000);
});
