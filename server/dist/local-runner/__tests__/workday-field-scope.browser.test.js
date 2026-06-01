/**
 * Field-scoped search input resolution (Workday multi-searchbox regression).
 *
 * Workday education pages render several `data-automation-id="searchBox"` inputs
 * on the same page (school, field of study, skills, source, phone). A global
 * `input[data-automation-id="searchBox"]`.first() lookup can fill the WRONG
 * field. resolveScopedSearchInput() must always resolve the search input that
 * belongs to the target field, never a sibling field's box.
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach } from "vitest";
import { chromium } from "playwright-core";
import { resolveScopedSearchInput } from "../workday-field-scope.js";
import { workdayConfig } from "../platform-configs/workday.js";
// Two real Workday field roots, each with its own searchBox input, plus a
// skills multiselect container. IDs mirror the Guardian page-2 DOM evidence.
const MULTI_SEARCHBOX_HTML = `
<!DOCTYPE html>
<html>
<body>
  <div data-automation-id="formField-school" data-fkit-id="school-fkit">
    <input id="education-10--school"
           data-automation-id="searchBox"
           data-uxi-widget-type="selectinput"
           data-uxi-multiselect-id="school-ms" />
  </div>
  <div data-automation-id="formField-fieldOfStudy" data-fkit-id="fos-fkit">
    <input id="education-10--fieldOfStudy"
           data-automation-id="searchBox"
           data-uxi-widget-type="selectinput"
           data-uxi-multiselect-id="fos-ms" />
  </div>
  <div data-automation-id="multiSelectContainer" id="skills-container">
    <input id="skills--skills"
           data-automation-id="searchBox"
           data-uxi-widget-type="selectinput" />
  </div>
</body>
</html>
`;
describe("workday-field-scope — resolveScopedSearchInput", () => {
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
        await page.setContent(MULTI_SEARCHBOX_HTML);
    });
    afterEach(async () => {
        if (page)
            await page.close().catch(() => { });
    });
    it("returns the field's own input when fieldLocator IS the input", async () => {
        const fieldLocator = page.locator("#education-10--fieldOfStudy");
        const scoped = await resolveScopedSearchInput(page, fieldLocator, workdayConfig);
        expect(scoped).not.toBeNull();
        const id = await scoped.getAttribute("id");
        expect(id).toBe("education-10--fieldOfStudy");
    }, 10000);
    it("scopes to the nearest field root, never a sibling field's box", async () => {
        // fieldLocator is the field ROOT container, not the input itself.
        const fieldLocator = page.locator('[data-automation-id="formField-fieldOfStudy"]');
        const scoped = await resolveScopedSearchInput(page, fieldLocator, workdayConfig);
        expect(scoped).not.toBeNull();
        const id = await scoped.getAttribute("id");
        // Must be fieldOfStudy's box — NOT school's box (the document-first box).
        expect(id).toBe("education-10--fieldOfStudy");
    }, 10000);
    it("does not resolve the school box when targeting fieldOfStudy", async () => {
        const fieldLocator = page.locator('[data-automation-id="formField-fieldOfStudy"]');
        const scoped = await resolveScopedSearchInput(page, fieldLocator, workdayConfig);
        const id = await scoped.getAttribute("id");
        expect(id).not.toBe("education-10--school");
    }, 10000);
    it("scopes via multiSelectContainer for the skills field", async () => {
        const fieldLocator = page.locator("#skills-container");
        const scoped = await resolveScopedSearchInput(page, fieldLocator, workdayConfig);
        expect(scoped).not.toBeNull();
        const id = await scoped.getAttribute("id");
        expect(id).toBe("skills--skills");
    }, 10000);
});
