/**
 * Layer 1A — fillField must fire a blur/focusout after setting the value.
 *
 * Modern forms (Formik default, react-hook-form onTouched/onBlur) run validation
 * and reveal dependent fields on blur, not on input/change. Without a blur the
 * agent fills a field, sees no error, and the form rejects on submit.
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { chromium, type Browser, type Page } from "playwright-core";
import { captureSnapshot } from "../../perception/snapshot.js";
import { fillField } from "../act.js";

const FIXTURE = `<!DOCTYPE html>
<html>
<body>
  <input id="name" aria-label="Full Name" style="width:200px;height:30px" />
  <output id="status">untouched</output>
  <script>
    const inp = document.getElementById('name');
    inp.addEventListener('blur', () => {
      document.getElementById('status').textContent = 'blurred:' + inp.value;
    });
  </script>
</body>
</html>`;

describe("fillField — fires blur for validation", () => {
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

  it("dispatches blur after setting the value", async () => {
    const snap = await captureSnapshot(cdp);
    const field = snap.elements.find((e) => e.role === "textbox" && e.label === "Full Name");
    expect(field, "input should be in the snapshot").toBeTruthy();

    const res = await fillField(cdp, field!.id, "Jane Doe");
    expect(res.ok, res.output).toBe(true);

    const status = await page.evaluate(() => document.getElementById("status")!.textContent);
    expect(status).toBe("blurred:Jane Doe");
  }, 30000);
});
