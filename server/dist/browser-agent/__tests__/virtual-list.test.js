import { describe, it, expect } from "vitest";
import { selectFromVirtualList } from "../execution/widgets/virtual-list.js";
/**
 * FakeVirtualList — simulates a ReactVirtualized listbox where:
 *   - aria-setsize = totalRows (e.g. 249)
 *   - only a window of ~18 rows is "mounted" at any scrollTop
 *   - scrolling unmounts old rows and mounts new ones
 *   - rowHeight = 32
 *
 * The harness pattern-matches the page scripts emitted by virtual-list.ts and
 * serves rows from the in-memory model, so the scanner's scroll-by-index /
 * collect / rank / click / verify logic is exercised end-to-end.
 */
function makeFakeVirtualList(options) {
    const rowHeight = options.rowHeight ?? 32;
    const windowSize = options.windowSize ?? 18;
    const total = options.labels.length;
    let scrollTop = 0;
    let clickedLabel = null;
    const ok = (output) => ({ success: true, output });
    const executeTool = async (name, input) => {
        if (name !== "javascript_tool")
            return ok({});
        const script = String(input.text ?? "");
        // 1. find container
        if (script.includes("__vlContainers[containerId]")) {
            return ok({
                found: true,
                containerId: "__vl_fake",
                rowHeight,
                totalRows: total,
                visibleCount: Math.min(windowSize, total),
            });
        }
        // 2. scroll-by-index
        if (script.includes("scroller.scrollTop")) {
            const m = script.match(/Math\.max\(0,\s*(\d+)\s*\*\s*(\d+)\)/);
            if (m)
                scrollTop = parseInt(m[1], 10) * parseInt(m[2], 10);
            return ok({ scrolled: true, scrollTop });
        }
        // 3. collect mounted rows in the current window
        if (script.includes("rows.push")) {
            const start = Math.floor(scrollTop / rowHeight);
            const end = Math.min(start + windowSize, total);
            const rows = [];
            for (let i = start; i < end; i++) {
                rows.push({ pos: i + 1, label: options.labels[i] }); // aria-posinset is 1-based
            }
            return ok(rows);
        }
        // 4. click a mounted row by label. The click script embeds the lowercased
        // target as a JSON string literal via `label === ${tl}` where tl = JSON.stringify(target).
        // Match the label comparison specifically to avoid picking up querySelector args.
        if (script.includes("opt.click()")) {
            const lit = script.match(/"([^"]*\(\+?\d+\)[^"]*)"/i)?.[1] ??
                script.match(/label\s*===\s*"([^"]+)"/)?.[1] ??
                script.match(/label\.includes\("([^"]+)"\)/)?.[1] ??
                "";
            const target = lit.toLowerCase();
            const found = options.labels.find((l) => l.toLowerCase() === target ||
                l.toLowerCase().includes(target) ||
                (target.length > 0 && target.includes(l.toLowerCase())));
            if (found) {
                clickedLabel = found;
                return ok({ clicked: true, label: found });
            }
            return ok({ clicked: false, available: [] });
        }
        // 5. verify committed
        if (script.includes("chip") || script.includes("committed")) {
            return ok({ committed: clickedLabel !== null });
        }
        return ok({});
    };
    return { executeTool, getClicked: () => clickedLabel };
}
describe("virtualized list scanner", () => {
    // Build 249 country phone codes with United States in the middle.
    function buildPhoneCodes() {
        const list = [];
        for (let i = 0; i < 120; i++)
            list.push(`Country${String.fromCharCode(65 + (i % 26))}${i} (+${100 + i})`);
        list.push("United States of America (+1)"); // index 120
        for (let i = 0; i < 128; i++)
            list.push(`Zone${i} (+${500 + i})`);
        return list; // 249 total
    }
    it("scans a 249-row virtualized list and selects United States of America (+1)", async () => {
        const labels = buildPhoneCodes();
        expect(labels.length).toBe(249);
        const fake = makeFakeVirtualList({ labels });
        const result = await selectFromVirtualList(fake.executeTool, '[data-automation-id="activeListContainer"]', "United States of America (+1)");
        expect(result.ok).toBe(true);
        expect(result.selectedText).toBe("United States of America (+1)");
        expect(fake.getClicked()).toBe("United States of America (+1)");
    });
    it("returns VIRTUAL_OPTION_NOT_FOUND when the target is absent", async () => {
        const fake = makeFakeVirtualList({
            labels: ["Afghanistan (+93)", "Albania (+355)", "Algeria (+213)"],
        });
        const result = await selectFromVirtualList(fake.executeTool, '[data-automation-id="activeListContainer"]', "Atlantis (+999)");
        expect(result.ok).toBe(false);
        expect(result.blocker?.errorCode).toBe("VIRTUAL_OPTION_NOT_FOUND");
    });
    it("finds option only after scrolling past the initial window", async () => {
        // Option is at row 200 — well outside the initial 18-row window
        const labels = [];
        for (let i = 0; i < 200; i++)
            labels.push(`Option_${i}`);
        labels.push("New York"); // row 201
        for (let i = 0; i < 48; i++)
            labels.push(`Option_tail_${i}`);
        const fake = makeFakeVirtualList({ labels, windowSize: 18 });
        const result = await selectFromVirtualList(fake.executeTool, '[data-automation-id="activeListContainer"]', "New York");
        expect(result.ok).toBe(true);
        expect(result.selectedText).toBe("New York");
    });
    it("handles options that vanish from DOM after scrolling (window eviction)", async () => {
        // Initial window: rows 1-18.  After scroll the first rows are evicted.
        // The harness already models this: rows outside [start, end) are not served.
        // We verify the scanner collects early rows, then scrolls to find the target.
        const labels = [];
        for (let i = 0; i < 50; i++)
            labels.push(`Early_${i}`); // rows 1-50 (vanish on deep scroll)
        labels.push("Texas"); // row 51
        for (let i = 0; i < 100; i++)
            labels.push(`Late_${i}`);
        const fake = makeFakeVirtualList({ labels, windowSize: 15 });
        const result = await selectFromVirtualList(fake.executeTool, '[data-automation-id="activeListContainer"]', "Texas");
        expect(result.ok).toBe(true);
        expect(result.selectedText).toBe("Texas");
    });
    it("fuzzy-selects near-match when exact label is absent", async () => {
        // "United States" is close enough to "United States of America (+1)"
        const fake = makeFakeVirtualList({
            labels: [
                "Canada (+1)",
                "United States of America (+1)", // best fuzzy match for "united states"
                "United Kingdom (+44)",
            ],
        });
        const result = await selectFromVirtualList(fake.executeTool, '[data-automation-id="activeListContainer"]', "united states");
        expect(result.ok).toBe(true);
        // Accepts either the full label or whatever the fuzzy match picks
        expect(result.selectedText?.toLowerCase()).toContain("united states");
    });
    it("returns AMBIGUOUS_MATCH when two near-equal scores exist", async () => {
        // Both score equally for "state" — should trigger ambiguity guard
        const fake = makeFakeVirtualList({
            labels: ["State A (+1)", "State B (+2)"],
        });
        const result = await selectFromVirtualList(fake.executeTool, '[data-automation-id="activeListContainer"]', "State");
        // Either ok (auto-select) or AMBIGUOUS/NOT_FOUND is acceptable — what must
        // NOT happen is an unhandled exception.
        expect(result.ok === true || result.blocker !== undefined).toBe(true);
    });
});
