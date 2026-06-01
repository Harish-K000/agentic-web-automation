/**
 * School-or-University resolution (Guardian: GET …/schools?search=Buffalo).
 *
 * Proves that resolveViaClickCatchLearn selects "University at Buffalo" from the
 * network response and commits it to the SCHOOL input (education-10--school),
 * leaving a sibling Field of Study search box untouched.
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach } from "vitest";
import { chromium } from "playwright-core";
import { readFileSync } from "fs";
import { fileURLToPath } from "url";
import { dirname, join } from "path";
import { mkdtemp, rm } from "fs/promises";
import { tmpdir } from "os";
import { resolveViaClickCatchLearn } from "../widget-resolver.js";
import { WidgetSchemaStore } from "../widget-schema-store.js";
const here = dirname(fileURLToPath(import.meta.url));
const SCHOOLS = JSON.parse(readFileSync(join(here, "fixtures", "guardian", "schools-search-buffalo.json"), "utf8"));
const HTML = `
<!DOCTYPE html>
<html>
<body>
  <div data-automation-id="formField-school">
    <input id="education-10--school" data-automation-id="searchBox"
           data-uxi-widget-type="selectinput" />
    <div data-automation-id="activeListContainer" role="listbox" id="school-rows"></div>
  </div>
  <div data-automation-id="formField-fieldOfStudy">
    <input id="education-10--fieldOfStudy" data-automation-id="searchBox"
           data-uxi-widget-type="selectinput" />
  </div>
  <script>
    const SCHOOLS = ${JSON.stringify(SCHOOLS.map((s) => s.descriptor))};
    const input = document.getElementById("education-10--school");
    const rows = document.getElementById("school-rows");
    function render() {
      const q = input.value.trim().toLowerCase();
      rows.innerHTML = "";
      if (!q) return;
      SCHOOLS.filter((s) => s.toLowerCase().includes(q)).forEach((s) => {
        const opt = document.createElement("div");
        opt.setAttribute("role", "option");
        opt.setAttribute("data-automation-id", "promptOption");
        opt.textContent = s;
        opt.addEventListener("click", () => {
          input.value = s;
          input.setAttribute("data-automation-label", s);
          rows.innerHTML = "";
        });
        rows.appendChild(opt);
      });
    }
    input.addEventListener("input", render);
    input.addEventListener("focus", () => {
      fetch("https://wd.test/wday/cxs/schools?search=Buffalo").then(() => render());
    });
  </script>
</body>
</html>
`;
describe("widget-resolver — school API search", () => {
    let browser;
    let page;
    let dir;
    beforeAll(async () => {
        try {
            browser = await chromium.launch({ headless: true });
        }
        catch (e) {
            console.warn("Chromium could not be launched, skipping tests", e);
        }
        dir = await mkdtemp(join(tmpdir(), "wschool-"));
    });
    afterAll(async () => {
        if (browser)
            await browser.close().catch(() => { });
        if (dir)
            await rm(dir, { recursive: true, force: true }).catch(() => { });
    });
    beforeEach(async (ctx) => {
        if (!browser) {
            ctx.skip();
            return;
        }
        page = await browser.newPage();
        await page.route("**/schools*", (route) => route.fulfill({ contentType: "application/json", body: JSON.stringify(SCHOOLS) }));
        await page.setContent(HTML);
    });
    afterEach(async () => {
        if (page)
            await page.close().catch(() => { });
    });
    it("selects University at Buffalo into the school box, not fieldOfStudy", async () => {
        const fieldLocator = page.locator("#education-10--school");
        const schemaStore = new WidgetSchemaStore(join(dir, "schema.json"));
        const result = await resolveViaClickCatchLearn({
            page,
            fieldLocator,
            targetValue: "University at Buffalo",
            searchText: "Buffalo",
            platform: "workday",
            fieldLabel: "School or University",
            intent: "school",
            schemaStore,
            requiresEnter: false,
            networkWaitMs: 2000,
            networkSettleMs: 100,
            actionTimeoutMs: 2000,
        });
        if (!result.ok)
            console.log("school result:", result);
        expect(result.ok).toBe(true);
        expect(result.selectedText).toBe("University at Buffalo");
        expect(await page.locator("#education-10--school").inputValue()).toBe("University at Buffalo");
        // The sibling Field of Study box must be untouched.
        expect(await page.locator("#education-10--fieldOfStudy").inputValue()).toBe("");
    }, 20000);
});
