/**
 * waitForDomSettle — backs read_state({ wait_ms }). After press_key("Enter") on a
 * search field, results arrive 1-3s later; an immediate snapshot misses them. This
 * waits until the DOM stops mutating for a quiet window (or a hard timeout).
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { chromium, type Browser, type Page } from "playwright-core";
import { waitForDomSettle } from "../cdp.js";

const FIXTURE = `<!DOCTYPE html>
<html>
<body>
  <div id="x">0</div>
  <script>
    // Mutate 5 times over ~500ms, then stop.
    window.__m = 0;
    let n = 0;
    const t = setInterval(() => {
      n++; window.__m = n;
      document.getElementById('x').textContent = String(n);
      if (n >= 5) clearInterval(t);
    }, 100);
  </script>
</body>
</html>`;

describe("waitForDomSettle", () => {
  let browser: Browser;
  let page: Page;
  let cdp: any;

  beforeAll(async () => {
    browser = await chromium.launch();
    page = await browser.newPage();
    await page.setContent(FIXTURE, { waitUntil: "load" });
    cdp = await page.context().newCDPSession(page);
    await cdp.send("Runtime.enable").catch(() => {});
  }, 60000);

  afterAll(async () => {
    await browser?.close();
  });

  it("returns only after mutations stop, before the hard timeout", async () => {
    const start = Date.now();
    await waitForDomSettle(cdp, 5000, 300);
    const elapsed = Date.now() - start;

    const m = await page.evaluate(() => (window as any).__m);
    expect(m).toBe(5);            // waited until all mutations finished
    expect(elapsed).toBeLessThan(4000); // settled via quiet window, not the hard cap
  }, 30000);
});
