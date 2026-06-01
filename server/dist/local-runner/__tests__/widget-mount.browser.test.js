/**
 * Task B — bounded mount-after-network-selection.
 *
 * For large API-backed virtualized lists (e.g. Field of Study, 455 options),
 * the chosen network candidate may not be mounted in the virtual DOM after the
 * initial broad search. resolveViaClickCatchLearn() must make ONE bounded mount
 * attempt — type the exact chosen label into the scoped field input, wait for
 * the option to mount, then click it — before giving up.
 *
 * If still not mounted after one attempt, it returns VIRTUAL_OPTION_NOT_FOUND
 * with the top candidates (never an infinite loop).
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach } from "vitest";
import { chromium } from "playwright-core";
import { mkdtemp, rm } from "fs/promises";
import { tmpdir } from "os";
import { join } from "path";
import { resolveViaClickCatchLearn } from "../widget-resolver.js";
import { WidgetSchemaStore } from "../widget-schema-store.js";
// The list contains four "comp*" fields; a virtualized DOM only mounts the
// first 3 matches, so "Computer Science" is NOT mounted for the broad "comp"
// search and only mounts when the exact label is typed.
const FIELDS = [
    "Comparative Literature",
    "Composition",
    "Computer Engineering",
    "Computer Science",
    "Biology",
    "Chemistry",
];
const HTML = `
<!DOCTYPE html>
<html>
<body>
  <div data-automation-id="formField-fieldOfStudy">
    <input id="fos--fos" data-automation-id="searchBox"
           data-uxi-widget-type="selectinput" />
    <button data-automation-id="promptSearchButton" aria-label="Search">Search</button>
  </div>
  <div data-automation-id="activeListContainer" role="listbox" id="overlay">
    <div class="ReactVirtualized__List" id="rows"></div>
  </div>
  <script>
    const ALL = ${JSON.stringify(FIELDS)};
    const input = document.getElementById("fos--fos");
    const rows = document.getElementById("rows");

    function render() {
      const q = input.value.trim().toLowerCase();
      rows.innerHTML = "";
      const matches = q
        ? ALL.filter((f) => f.toLowerCase().includes(q))
        : ALL.slice(0);
      // Virtualization: only the first 3 matches are mounted into the DOM.
      matches.slice(0, 3).forEach((f) => {
        const opt = document.createElement("div");
        opt.setAttribute("role", "option");
        opt.setAttribute("data-automation-id", "promptOption");
        opt.textContent = f;
        opt.addEventListener("click", () => {
          input.value = f;
          input.setAttribute("data-automation-label", f);
        });
        rows.appendChild(opt);
      });
    }

    input.addEventListener("input", render);
    input.addEventListener("focus", () => {
      // Simulate the API-backed prefetch on open.
      fetch("https://wd.test/wday/cxs/values/educations/fieldsOfStudy").then(() => render());
    });
  </script>
</body>
</html>
`;
// The network feed advertises one extra option ("Data Science") that the DOM
// list never contains — so it can be chosen from the API response but can
// never be mounted/clicked, exercising the VIRTUAL_OPTION_NOT_FOUND path.
const NETWORK_ONLY = "Data Science";
describe("widget-resolver — bounded mount after network selection", () => {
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
        dir = await mkdtemp(join(tmpdir(), "wmount-"));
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
        await page.route("**/values/educations/fieldsOfStudy*", (route) => route.fulfill({
            contentType: "application/json",
            // Network advertises the DOM fields PLUS one network-only field that
            // the DOM never mounts.
            body: JSON.stringify([...FIELDS, NETWORK_ONLY].map((descriptor, i) => ({ id: `f${i}`, descriptor }))),
        }));
        await page.setContent(HTML);
    });
    afterEach(async () => {
        if (page)
            await page.close().catch(() => { });
    });
    it("mounts the chosen virtualized option and commits it", async () => {
        const fieldLocator = page.locator("#fos--fos");
        const schemaStore = new WidgetSchemaStore(join(dir, "schema.json"));
        const result = await resolveViaClickCatchLearn({
            page,
            fieldLocator,
            targetValue: "Computer Science",
            // Broad search term — the initial list will NOT mount "Computer Science".
            searchText: "comp",
            platform: "workday",
            fieldLabel: "Field of Study",
            intent: "fieldOfStudy",
            schemaStore,
            requiresEnter: false,
            networkWaitMs: 2000,
            networkSettleMs: 100,
            actionTimeoutMs: 2000,
        });
        if (!result.ok)
            console.log("mount result:", result);
        expect(result.ok).toBe(true);
        expect(result.selectedText).toBe("Computer Science");
        const committed = await page.locator("#fos--fos").inputValue();
        expect(committed).toBe("Computer Science");
    }, 20000);
    it("returns VIRTUAL_OPTION_NOT_FOUND when the option never mounts", async () => {
        // "Data Science" exists in the network response but never in the DOM list,
        // so it can be chosen but never mounted/clicked.
        const fieldLocator = page.locator("#fos--fos");
        const schemaStore = new WidgetSchemaStore(join(dir, "schema2.json"));
        const result = await resolveViaClickCatchLearn({
            page,
            fieldLocator,
            targetValue: NETWORK_ONLY,
            searchText: "data",
            platform: "workday",
            fieldLabel: "Field of Study",
            intent: "fieldOfStudy",
            schemaStore,
            requiresEnter: false,
            networkWaitMs: 2000,
            networkSettleMs: 100,
            actionTimeoutMs: 1500,
        });
        expect(result.ok).toBe(false);
        expect(result.errorCode).toBe("VIRTUAL_OPTION_NOT_FOUND");
        expect(result.candidates && result.candidates.length).toBeGreaterThan(0);
    }, 20000);
});
