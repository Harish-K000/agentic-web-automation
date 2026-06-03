/**
 * Layer 4 — self-heal must pierce shadow DOM.
 *
 * When a backendNodeId goes stale (React re-render) we fall back to role+label
 * hints. The old heal scanned the page with document.querySelectorAll, which
 * stops at shadow boundaries, so on Workday (Web Components) the live element was
 * invisible to the heal and the action failed. The new heal re-captures the AX
 * snapshot (which spans shadow roots) and resolves the fresh node.
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { chromium, type Browser, type Page } from "playwright-core";
import { clickElement } from "../act.js";

const FIXTURE = `<!DOCTYPE html>
<html>
<body>
  <div id="host"></div>
  <output id="r">no</output>
  <script>
    const root = document.getElementById('host').attachShadow({ mode: 'open' });
    root.innerHTML =
      '<button aria-label="Heal Me" style="width:140px;height:32px">Heal Me</button>';
    root.querySelector('button').addEventListener('click', () => {
      document.getElementById('r').textContent = 'healed';
    });
  </script>
</body>
</html>`;

describe("clickElement self-heal — shadow DOM", () => {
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

  it("heals a stale id to a button living in an open shadow root", async () => {
    // 999_999 is a backendNodeId that does not exist → resolveNode fails → heal.
    const res = await clickElement(cdp, 999999, { role: "button", label: "Heal Me", tag: "button" });
    expect(res.ok, res.output).toBe(true);

    const result = await page.evaluate(() => document.getElementById("r")!.textContent);
    expect(result).toBe("healed");
  }, 30000);
});
