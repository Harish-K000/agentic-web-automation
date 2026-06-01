import { describe, it, expect } from "vitest";
import { searchPromptAndSelect } from "../adapters/workday.js";
/**
 * Acceptance test: a Workday education/school field returns NO results until
 * the agent types a query and presses Enter. The runtime must type a short
 * distinctive search term, submit, wait for results, then rank/select
 * "University at Buffalo".
 */
function makeRemoteSearchBrowser() {
    let searchSubmitted = false;
    let clickedLabel = null;
    const RESULTS = [
        "University at Buffalo",
        "Buffalo State College",
        "SUNY Buffalo",
    ];
    const executeTool = async (name, input) => {
        if (name === "computer") {
            if (input.action === "key" && input.text === "Enter") {
                searchSubmitted = true;
            }
            return { success: true, output: "ok" };
        }
        if (name === "form_input") {
            return { success: true, output: "typed" };
        }
        if (name === "javascript_tool") {
            const script = String(input.text ?? "");
            // poll for results count
            if (script.includes("count:")) {
                return { success: true, output: { count: searchSubmitted ? RESULTS.length : 0 } };
            }
            // virtualized check
            if (script.includes("virtualized:")) {
                return { success: true, output: { virtualized: false, totalRows: RESULTS.length, mounted: RESULTS.length } };
            }
            // collect options (non-virtualized)
            if (script.includes("automation:")) {
                return {
                    success: true,
                    output: RESULTS.map((label) => ({ label, automation: "" })),
                };
            }
            // click option
            if (script.includes("el.click()")) {
                const lit = script.match(/const target = "([^"]+)"/)?.[1] ?? "";
                const target = lit.toLowerCase();
                const found = RESULTS.find((l) => l.toLowerCase() === target || l.toLowerCase().includes(target) || target.includes(l.toLowerCase()));
                if (found) {
                    clickedLabel = found;
                    return { success: true, output: { clicked: true, label: found } };
                }
                return { success: true, output: { clicked: false } };
            }
        }
        return { success: true, output: {} };
    };
    return { executeTool, getClicked: () => clickedLabel, wasSubmitted: () => searchSubmitted };
}
describe("Workday remote search prompt", () => {
    it("types a short term, presses Enter, waits, and selects University at Buffalo", async () => {
        const browser = makeRemoteSearchBrowser();
        const result = await searchPromptAndSelect(browser.executeTool, "12345", // field ref
        "buffalo", // short distinctive search term (not the full target)
        "University at Buffalo");
        expect(browser.wasSubmitted()).toBe(true);
        expect(result.ok).toBe(true);
        expect(browser.getClicked()).toBe("University at Buffalo");
    });
    it("returns REMOTE_SEARCH_NO_RESULTS when nothing loads", async () => {
        // A browser where Enter never produces results
        const executeTool = async (name) => {
            if (name === "javascript_tool")
                return { success: true, output: { count: 0 } };
            return { success: true, output: "ok" };
        };
        const result = await searchPromptAndSelect(executeTool, "12345", "zzzznotreal", "Nonexistent University");
        expect(result.ok).toBe(false);
        expect(result.blocker?.errorCode).toBe("REMOTE_SEARCH_NO_RESULTS");
    });
});
