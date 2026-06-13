/**
 * #8 — the virtual-list container may live inside a Web Component shadow root
 * (Workday is migrating to this). document.querySelector can't pierce shadow, so
 * the container was never found -> VIRTUAL_OPTION_NOT_FOUND. The scanner now
 * falls back to the AX snapshot (shadow-spanning) to locate the listbox and runs
 * every scan op through callFunctionOn on that node.
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { chromium, type Browser, type Page } from "playwright-core";
import { selectFromVirtualList } from "../widgets.js";

const FIXTURE = `<!DOCTYPE html>
<html>
<body>
  <div id="host"></div>
  <output id="picked">none</output>
  <script>
    const root = document.getElementById('host').attachShadow({ mode: 'open' });
    root.innerHTML =
      '<div id="lb" role="listbox" data-automation-id="activeListContainer" ' +
      '     style="height:96px;overflow:auto;position:relative">' +
      '  <div id="spacer" style="height:960px"></div><div id="rows"></div></div>';
    const ROWH = 32, TOTAL = 30, WIN = 5;
    const names = [];
    for (let i = 0; i < TOTAL; i++) names.push('Country ' + (i + 1));
    names[TOTAL - 1] = 'Zimbabwe';
    const lb = root.getElementById('lb');
    const rowsEl = root.getElementById('rows');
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
          d.setAttribute('aria-selected', 'true');
          document.getElementById('picked').textContent = names[i];
        });
        rowsEl.appendChild(d);
      }
    }
    lb.addEventListener('scroll', render);
    render();
  </script>
</body>
</html>`;

describe("selectFromVirtualList — container inside shadow DOM", () => {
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

  it("finds and selects a late option from a shadow-DOM virtual list", async () => {
    const res = await selectFromVirtualList(cdp, null, "Zimbabwe");
    expect(res.ok, res.message ?? res.errorCode).toBe(true);
    expect(res.selectedText).toBe("Zimbabwe");

    const picked = await page.evaluate(() => document.getElementById("picked")!.textContent);
    expect(picked).toBe("Zimbabwe");
  }, 30000);
});
