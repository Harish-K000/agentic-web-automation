import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach } from "vitest";
import { chromium } from "playwright-core";
import { resolveHierarchicalSelect } from "../resolvers/hierarchical-select.js";
import { resolveFlatSelect } from "../resolvers/flat-select.js";
import { genericConfig } from "../platform-configs/generic.js";
import { workdayConfig } from "../platform-configs/workday.js";
const TEST_HTML_FLAT = `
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
    <div role="option">Banana</div>
    <div role="option">Cherry</div>
  </div>
  <script>
    const flatTrigger = document.getElementById("flat-trigger");
    const flatOverlay = document.getElementById("flat-overlay");
    flatTrigger.addEventListener("click", () => flatOverlay.classList.remove("hidden"));
    flatOverlay.querySelectorAll('[role="option"]').forEach(opt => {
      opt.addEventListener("click", () => {
        flatTrigger.textContent = opt.textContent;
        flatOverlay.classList.add("hidden");
        flatTrigger.setAttribute("data-automation-label", opt.textContent);
      });
    });
  </script>
</body>
</html>
`;
const TEST_HTML_HIER = `
<!DOCTYPE html>
<html>
<head>
  <style>
    .hidden { display: none !important; }
    .ReactVirtualized__List { position: relative; height: 300px; overflow: auto; }
  </style>
</head>
<body>
  <div class="css-container">
    <input id="source--source" type="text" data-automation-id="searchBox" data-uxi-widget-type="selectinput" placeholder="Search..." />
    <button data-automation-id="promptSearchButton" aria-label="Search" id="root-search-btn">Search</button>
  </div>
  <div id="hier-overlay" class="hidden" role="listbox" data-automation-id="activeListContainer">
    <div id="parent-list" class="hidden">
      <!-- Simulated Virtualized List -->
      <div class="ReactVirtualized__List">
        <div style="transform: translate3d(0px, 0px, 0px);">
          <div role="option" data-uxi-multiselectlistitem-type="2" data-automation-id="promptOption">Job Board</div>
        </div>
        <div style="transform: translate3d(0px, 30px, 0px);">
          <div role="option" data-uxi-multiselectlistitem-type="2" data-automation-id="promptOption">Social Media</div>
        </div>
      </div>
    </div>
    <div id="submenu-list" class="hidden">
      <button data-automation-id="backButton">Back</button>
      <div class="css-submenu-search">
        <input type="text" data-automation-id="searchBox" id="submenu-search" placeholder="Search submenu..." />
        <button data-automation-id="promptSearchButton" id="submenu-search-btn" aria-label="Search">Search</button>
      </div>
      <div id="submenu-results" class="hidden">
        <div class="ReactVirtualized__List">
          <div style="transform: translate3d(0px, 0px, 0px);">
            <div role="option" data-uxi-multiselectlistitem-type="1" data-automation-id="promptOption">Indeed</div>
          </div>
          <div style="transform: translate3d(0px, 30px, 0px);">
            <div role="option" data-uxi-multiselectlistitem-type="1" data-automation-id="promptOption">LinkedIn</div>
          </div>
        </div>
      </div>
    </div>
  </div>
  <script>
    const hierTrigger = document.getElementById("source--source");
    const rootSearchBtn = document.getElementById("root-search-btn");
    const hierOverlay = document.getElementById("hier-overlay");
    const parentList = document.getElementById("parent-list");
    const submenuList = document.getElementById("submenu-list");
    const submenuResults = document.getElementById("submenu-results");
    const backBtn = document.querySelector('[data-automation-id="backButton"]');
    const submenuSearchBtn = document.getElementById("submenu-search-btn");
    const submenuSearchInput = document.getElementById("submenu-search");
    
    hierTrigger.addEventListener("focus", () => hierOverlay.classList.remove("hidden"));
    hierTrigger.addEventListener("click", () => hierOverlay.classList.remove("hidden"));
    
    // Typing Enter or clicking Search loads the parent list
    const loadParents = () => {
      setTimeout(() => {
        parentList.classList.remove("hidden");
      }, 50);
    };
    rootSearchBtn.addEventListener("click", loadParents);
    hierTrigger.addEventListener("keydown", (e) => {
      if (e.key === "Enter") loadParents();
    });

    document.querySelectorAll('#parent-list [role="option"]').forEach(opt => {
      opt.addEventListener("click", () => {
        parentList.classList.add("hidden");
        submenuList.classList.remove("hidden");
      });
    });

    const loadSubmenu = () => {
      setTimeout(() => {
        submenuResults.classList.remove("hidden");
      }, 50);
    };
    submenuSearchBtn.addEventListener("click", loadSubmenu);
    submenuSearchInput.addEventListener("keydown", (e) => {
      if (e.key === "Enter") loadSubmenu();
    });

    document.querySelectorAll('#submenu-results [role="option"]').forEach(opt => {
      opt.addEventListener("click", () => {
        hierTrigger.value = opt.textContent;
        hierTrigger.setAttribute("data-automation-label", opt.textContent);
        hierOverlay.classList.add("hidden");
      });
    });

    backBtn.addEventListener("click", () => {
      submenuList.classList.add("hidden");
      submenuResults.classList.add("hidden");
      parentList.classList.remove("hidden");
    });
  </script>
</body>
</html>
`;
describe("widget-engine.browser", () => {
    let browser;
    let page;
    beforeAll(async () => {
        try {
            browser = await chromium.launch({ headless: true });
        }
        catch (e) {
            console.warn("Chromium could not be launched, skipping tests", e);
        }
    });
    afterAll(async () => {
        if (browser)
            await browser.close().catch(() => { });
    });
    beforeEach(async (ctx) => {
        if (!browser) {
            ctx.skip();
            return;
        }
        page = await browser.newPage();
    });
    afterEach(async () => {
        if (page)
            await page.close().catch(() => { });
    });
    it("resolves a flat select with real DOM", async () => {
        await page.setContent(TEST_HTML_FLAT);
        const fieldLocator = page.locator("#flat-trigger");
        const result = await resolveFlatSelect({
            page,
            fieldLocator,
            desiredValue: "Banana",
            config: genericConfig,
            actionTimeoutMs: 3000,
        });
        if (!result.ok)
            console.log("Flat Result Error:", result);
        expect(result.ok).toBe(true);
        expect(result.selectedText).toBe("Banana");
        const committedValue = await fieldLocator.textContent();
        expect(committedValue).toBe("Banana");
    }, 10000);
    it("resolves a hierarchical select with real DOM (parent -> leaf)", async () => {
        await page.setContent(TEST_HTML_HIER);
        const fieldLocator = page.locator("#source--source");
        const result = await resolveHierarchicalSelect({
            page,
            fieldLocator,
            desiredValue: "Indeed",
            parentHints: ["Job Board"],
            config: workdayConfig,
            intent: "howDidYouHear",
            actionTimeoutMs: 3000,
        });
        if (!result.ok) {
            console.log("Hierarchical Result Error:", result);
        }
        expect(result.ok).toBe(true);
        expect(result.selectedText).toBe("Indeed");
        const committedValue = await fieldLocator.inputValue();
        expect(committedValue).toBe("Indeed");
    }, 10000);
});
