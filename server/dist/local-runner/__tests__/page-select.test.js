/**
 * Tests for deterministic Playwright tab selection (matchPreferredPage). The
 * local runner opens a NEW visible tab via /json/new and must attach to THAT
 * tab — not an older same-host tab — even when several Workday tabs are open.
 */
import { describe, it, expect } from "vitest";
import { matchPreferredPage } from "../playwright-browser.js";
describe("matchPreferredPage", () => {
    it("selects the EXACT URL when two same-host tabs are open", () => {
        const urls = [
            "https://acme.wd5.myworkdayjobs.com/en-US/jobs/Job_A",
            "https://acme.wd5.myworkdayjobs.com/en-US/jobs/Job_B",
        ];
        const m = matchPreferredPage(urls, "https://acme.wd5.myworkdayjobs.com/en-US/jobs/Job_B", { allowHostFallback: true });
        expect(m).toEqual({ index: 1 });
    });
    it("matches on same pathname+query when the URL differs only by hash", () => {
        const urls = [
            "https://acme.wd5.myworkdayjobs.com/home",
            "https://acme.wd5.myworkdayjobs.com/en-US/jobs/Job_B#section",
        ];
        const m = matchPreferredPage(urls, "https://acme.wd5.myworkdayjobs.com/en-US/jobs/Job_B");
        expect(m).toEqual({ index: 1 });
    });
    it("does NOT pick an arbitrary same-host tab when two same-host tabs exist and none match", () => {
        const urls = [
            "https://acme.wd5.myworkdayjobs.com/en-US/jobs/Job_A",
            "https://acme.wd5.myworkdayjobs.com/en-US/jobs/Job_B",
        ];
        const m = matchPreferredPage(urls, "https://acme.wd5.myworkdayjobs.com/en-US/jobs/Job_NEW", { allowHostFallback: true });
        expect(m && "index" in m).toBe(false);
        expect(m && "ambiguous" in m).toBe(true);
        if (m && "ambiguous" in m)
            expect(m.ambiguous.length).toBe(2);
    });
    it("falls back to the sole same-host tab only when allowHostFallback is set", () => {
        const urls = ["https://acme.wd5.myworkdayjobs.com/home"];
        const want = "https://acme.wd5.myworkdayjobs.com/en-US/jobs/Job_B";
        expect(matchPreferredPage(urls, want, { allowHostFallback: false })).toBeUndefined();
        expect(matchPreferredPage(urls, want, { allowHostFallback: true })).toEqual({ index: 0 });
    });
    it("engine scenario: the attached target URL is the controlled page among same-host tabs", () => {
        // engine-runner opens a new tab for the --url and logs it; selection must
        // resolve to exactly that URL even with an older same-host tab present.
        const attachedUrl = "https://acme.wd5.myworkdayjobs.com/en-US/jobs/Senior-Engineer_JR-1";
        const urls = [
            "https://acme.wd5.myworkdayjobs.com/en-US/jobs/Old_JR-0", // stale tab
            attachedUrl, // the new visible tab
        ];
        const m = matchPreferredPage(urls, attachedUrl, { allowHostFallback: true });
        expect(m).toEqual({ index: 1 });
        if (m && "index" in m)
            expect(urls[m.index]).toBe(attachedUrl);
    });
    it("ignores tabs on a different host", () => {
        const urls = ["https://other.com/en-US/jobs/Job_B"];
        const m = matchPreferredPage(urls, "https://acme.wd5.myworkdayjobs.com/en-US/jobs/Job_B", { allowHostFallback: true });
        expect(m).toBeUndefined();
    });
});
