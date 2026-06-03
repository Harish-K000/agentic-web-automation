/**
 * Task 1 gate — selectOption must pierce shadow DOM.
 *
 * An ARIA combobox reveals its options inside a CLOSED shadow root. A
 * page-context document.querySelectorAll cannot see them, so the old fallback
 * failed. The new path recaptures the AX tree (which spans shadow boundaries)
 * and clicks the matching option by backendNodeId.
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { chromium, type Browser, type Page } from "playwright-core";
import { captureSnapshot } from "../../perception/snapshot.js";
import { selectOption } from "../act.js";

const FIXTURE = `<!DOCTYPE html>
<html>
<body>
  <h1>Shadow Dropdown</h1>
  <div id="host"></div>
  <output id="result">none</output>

  <script>
    // Closed shadow root holding an ARIA combobox + options.
    const root = document.getElementById('host').attachShadow({ mode: 'closed' });
    root.innerHTML =
      '<div id="combo" role="combobox" aria-label="Fruit" tabindex="0" ' +
      '     style="width:200px;height:30px;border:1px solid #000">pick…</div>' +
      '<ul id="list" role="listbox" style="display:none;list-style:none;margin:0;padding:0">' +
      '  <li role="option" style="height:24px">Apple</li>' +
      '  <li role="option" style="height:24px">Banana</li>' +
      '  <li role="option" style="height:24px">Cherry</li>' +
      '</ul>';

    const combo = root.getElementById('combo');
    const list = root.getElementById('list');
    // Clicking the combobox reveals the options (so they become visible to the
    // accessibility tree + enrichNode visibility gate).
    combo.addEventListener('click', () => { list.style.display = 'block'; });
    // Selecting an option writes to the visible <output> so the test can assert.
    list.querySelectorAll('[role=option]').forEach((opt) => {
      opt.addEventListener('click', () => {
        document.getElementById('result').textContent = opt.textContent.trim();
        list.style.display = 'none';
      });
    });
  </script>
</body>
</html>`;

describe("selectOption — shadow DOM options", () => {
  let browser: Browser;
  let page: Page;
  let cdp: any;

  beforeAll(async () => {
    browser = await chromium.launch();
    page = await browser.newPage();
    await page.setContent(FIXTURE, { waitUntil: "load" });
    await page.waitForTimeout(300);
    cdp = await page.context().newCDPSession(page);
    await cdp.send("Page.enable").catch(() => {});
    await cdp.send("DOM.enable").catch(() => {});
    await cdp.send("Runtime.enable").catch(() => {});
    await cdp.send("Accessibility.enable").catch(() => {});
  }, 60000);

  afterAll(async () => {
    await browser?.close();
  });

  it("selects an option living in a closed shadow root", async () => {
    const snap = await captureSnapshot(cdp);
    const combo = snap.elements.find((e) => e.role === "combobox" && e.label === "Fruit");
    expect(combo, "combobox should be in the snapshot").toBeTruthy();

    const res = await selectOption(cdp, combo!.id, "Banana");
    expect(res.ok, res.output).toBe(true);

    const result = await page.evaluate(() => document.getElementById("result")!.textContent);
    expect(result).toBe("Banana");
  }, 30000);
});
