import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { chromium, type Browser, type Page } from "playwright-core";
import { genericConfig } from "../platform-configs/generic.js";
import { waitForSelectorVisible } from "../widget-wait.js";

const TEST_HTML = `
<!DOCTYPE html>
<html>
<head>
  <style>
    .hidden { display: none; }
  </style>
</head>
<body>
  <button id="flat-trigger">Select Option</button>
  <div id="flat-overlay" class="hidden" role="listbox">
    <div role="option">Apple</div>
  </div>
  <script>
    document.getElementById("flat-trigger").addEventListener("click", () => {
      document.getElementById("flat-overlay").classList.remove("hidden");
    });
  </script>
</body>
</html>
`;

describe("test-isolation", () => {
  let browser: Browser;
  let page: Page;

  beforeAll(async () => {
    try {
      browser = await chromium.launch({ headless: true });
      page = await browser.newPage();
    } catch (e) {
      console.warn("Chromium could not be launched, skipping test", e);
    }
  });

  afterAll(async () => {
    if (browser) await browser.close().catch(() => {});
  });

  it("should make listbox visible after click", async (ctx) => {
    if (!browser) {
      ctx.skip();
      return;
    }
    await page.setContent(TEST_HTML);
    await page.locator("#flat-trigger").click();
    
    const visible = await waitForSelectorVisible(page, '[role="listbox"]', 2000);
    expect(visible).toBe(true);
  });
});
