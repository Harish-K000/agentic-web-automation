/**
 * resolveViaClickCatchLearn must type into the TARGET field's search box, not a
 * sibling field's box, when several searchBox inputs exist on the page.
 *
 * Regression for the global `input[data-automation-id="searchBox"]`.first()
 * lookup that could fill the School box when resolving Field of Study.
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach } from "vitest";
import { chromium } from "playwright-core";
import { mkdtemp, rm } from "fs/promises";
import { tmpdir } from "os";
import { join } from "path";
import { resolveViaClickCatchLearn } from "../widget-resolver.js";
import { WidgetSchemaStore } from "../widget-schema-store.js";
const HTML = `
<!DOCTYPE html>
<html>
<body>
  <div data-automation-id="formField-school">
    <input id="education-10--school" data-automation-id="searchBox"
           data-uxi-widget-type="selectinput" />
  </div>
  <div data-automation-id="formField-fieldOfStudy">
    <input id="education-10--fieldOfStudy" data-automation-id="searchBox"
           data-uxi-widget-type="selectinput" />
  </div>
</body>
</html>
`;
describe("widget-resolver — field-scoped typing", () => {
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
        dir = await mkdtemp(join(tmpdir(), "wschema-"));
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
        await page.setContent(HTML);
    });
    afterEach(async () => {
        if (page)
            await page.close().catch(() => { });
    });
    it("types Field of Study term into the fieldOfStudy box, not the school box", async () => {
        const fieldLocator = page.locator("#education-10--fieldOfStudy");
        const schemaStore = new WidgetSchemaStore(join(dir, "schema.json"));
        await resolveViaClickCatchLearn({
            page,
            fieldLocator,
            targetValue: "Computer Science",
            platform: "workday",
            fieldLabel: "Field of Study",
            intent: "fieldOfStudy",
            schemaStore,
            requiresEnter: false,
            networkWaitMs: 200,
            networkSettleMs: 50,
        });
        const fosValue = await page.locator("#education-10--fieldOfStudy").inputValue();
        const schoolValue = await page.locator("#education-10--school").inputValue();
        expect(fosValue).toBe("Computer Science");
        expect(schoolValue).toBe("");
    }, 15000);
});
