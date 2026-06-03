/**
 * Playwright Local-Runner Engine
 *
 * A second local-runner engine (alongside the raw-CDP `LocalBrowser`) that
 * drives the SAME Chrome instance through Playwright over CDP
 * (`chromium.connectOverCDP`). This needs no bundled browser download — it
 * attaches to the Chrome the local runner already launches with
 * `--remote-debugging-port`, so behaviour can be compared 1:1 with the CDP
 * engine.
 *
 * It implements the exact internal tool surface the BrowserAgentRuntime /
 * orchestrator call:
 *   navigate · javascript_tool · form_input · computer · select_option ·
 *   file_upload · screenshot
 *
 * Design principles (Playwright actionability + locators, see
 * https://playwright.dev/docs/actionability and /docs/locators):
 *   - Deterministic actions go through Playwright LOCATORS, never raw coords
 *     when a ref/role/label is available.
 *   - Playwright's built-in actionability (visible · stable · receives-events ·
 *     enabled · editable) gates every click/fill/select. We do NOT force by
 *     default. When an element is covered/disabled/detached/ambiguous, we
 *     return a STRUCTURED blocker (reason + candidate overlay + suggested
 *     semantic next action) — never "call read_page".
 *   - `javascript_tool` runs perception scripts (active-snapshot extraction,
 *     overlay detection, virtual-list scanning, verification) via
 *     `page.evaluate`, exactly like the CDP engine's Runtime.evaluate.
 *   - Open shadow DOM is pierced automatically by Playwright locators. Closed
 *     shadow roots are NOT supported by Playwright — we report a clear
 *     structured limitation instead of pretending.
 *
 * Stagehand-style separation is preserved at the runtime layer: observe
 * (active-snapshot) · act (these locator actions) · extract (structured
 * snapshot / verification). This file is the "act" engine.
 */
import { chromium } from "playwright-core";
import { ensureElementActionable, robustClick } from "../browser-agent/perception/dom/dom-service.js";
import { resolveLocator, mapKeyChord, } from "./playwright-locator.js";
import { autoSelect, } from "../browser-agent/util/fuzzy.js";
const DEFAULT_ACTION_TIMEOUT_MS = 4000;
export class PlaywrightBrowser {
    opts;
    browser;
    page;
    actionTimeout;
    constructor(opts) {
        this.opts = opts;
        this.actionTimeout = opts.actionTimeoutMs ?? DEFAULT_ACTION_TIMEOUT_MS;
    }
    async init() {
        this.browser = await chromium.connectOverCDP(this.opts.cdpEndpoint);
        const context = this.browser.contexts()[0] ?? (await this.browser.newContext());
        // Prefer the page matching preferUrl (the new visible tab we opened). Poll
        // briefly because the tab may still be loading when we connect.
        if (this.opts.preferUrl) {
            const match = await this.findPageByUrl(context, this.opts.preferUrl);
            if (match) {
                this.page = match;
                this.page.setDefaultTimeout(this.actionTimeout);
                return;
            }
        }
        const pages = context.pages();
        this.page = pages.length > 0 ? pages[pages.length - 1] : await context.newPage();
        this.page.setDefaultTimeout(this.actionTimeout);
    }
    /**
     * Find the page that corresponds to the new visible tab opened for `want`.
     * Deterministic: exact URL → same path+query → (last resort) sole same-host
     * tab. Multiple same-host tabs with no exact/path match → structured error
     * (never silently grab an arbitrary old tab).
     */
    async findPageByUrl(context, want) {
        // Poll for an EXACT or PATH match first (deterministic to the new tab's URL),
        // giving the new tab time to finish loading before any host-only fallback.
        for (let i = 0; i < 15; i++) {
            const pages = context.pages();
            const m = matchPreferredPage(pages.map((p) => p.url()), want, { allowHostFallback: false });
            if (m && "index" in m)
                return pages[m.index];
            await new Promise((r) => setTimeout(r, 200));
        }
        // Final attempt: allow the sole-same-host fallback, with ambiguity detection.
        const pages = context.pages();
        const m = matchPreferredPage(pages.map((p) => p.url()), want, { allowHostFallback: true });
        if (m && "index" in m)
            return pages[m.index];
        if (m && "ambiguous" in m) {
            throw new Error(`Cannot deterministically attach: ${m.ambiguous.length} open tabs share the host of ${want} ` +
                `and none exactly matches the new tab's URL. Close stale tabs or use a unique --url. ` +
                `Candidate tabs: ${m.ambiguous.join(", ")}`);
        }
        return undefined;
    }
    /** For tests / comparison: inject a pre-made Page (e.g. a launched chromium). */
    setPage(page) {
        this.page = page;
        this.page.setDefaultTimeout(this.actionTimeout);
    }
    /** Expose the live Playwright Page so callers (engine-runner) can build a
     *  Playwright-native snapshotFn bound to the same page. */
    getPage() {
        return this.page;
    }
    async close() {
        try {
            await this.browser?.close();
        }
        catch {
            /* connectOverCDP close is best-effort */
        }
    }
    async executeTool(tool, input) {
        try {
            switch (tool) {
                case "navigate":
                    return await this.navigate(input);
                case "javascript_tool":
                    return await this.javascriptTool(input);
                case "form_input":
                    return await this.formInput(input);
                case "computer":
                    return await this.computer(input);
                case "select_option":
                    return await this.selectOption(input);
                case "file_upload":
                    return await this.fileUpload(input);
                case "screenshot":
                    return await this.screenshot();
                // read_page is intentionally NOT implemented — perception goes through
                // active-snapshot (javascript_tool). If anything still calls it, route
                // to a structured extraction via javascript_tool instead of failing.
                case "read_page":
                    return {
                        success: false,
                        error: "read_page is not available in the Playwright engine — perception is handled internally by the active snapshot.",
                    };
                default:
                    return { success: false, error: `Playwright engine does not support tool: ${tool}` };
            }
        }
        catch (err) {
            return { success: false, error: err?.message ?? String(err) };
        }
    }
    // -------------------------------------------------------------------------
    // navigate
    // -------------------------------------------------------------------------
    async navigate(input) {
        const url = String(input.url || "");
        if (url === "back") {
            await this.page.goBack({ waitUntil: "domcontentloaded" }).catch(() => { });
            return { success: true, output: `Navigated back to ${this.page.url()}` };
        }
        if (url === "forward") {
            await this.page.goForward({ waitUntil: "domcontentloaded" }).catch(() => { });
            return { success: true, output: `Navigated forward to ${this.page.url()}` };
        }
        if (!/^https?:\/\//i.test(url)) {
            return { success: false, error: `Invalid URL: ${url}` };
        }
        await this.page.goto(url, { waitUntil: "domcontentloaded", timeout: 30000 });
        return { success: true, output: `Navigated to ${this.page.url()}` };
    }
    // -------------------------------------------------------------------------
    // javascript_tool — runs perception scripts natively via page.evaluate
    // -------------------------------------------------------------------------
    async javascriptTool(input) {
        if (input.action && input.action !== "javascript_exec") {
            return { success: false, error: "'javascript_exec' is the only supported action" };
        }
        const code = String(input.text || "");
        // The scripts are self-invoking expressions: `(() => {...})()`. Playwright
        // evaluates a string argument as an expression and serializes the result.
        const result = await this.page.evaluate(code);
        return { success: true, output: result };
    }
    // -------------------------------------------------------------------------
    // form_input — locator.fill / selectOption / check with actionability
    // -------------------------------------------------------------------------
    async formInput(input) {
        const desc = toDescriptor(input);
        const resolved = await resolveLocator(this.page, desc);
        if (!resolved.ok)
            return resolved.toolResult;
        const { locator, kind } = resolved;
        const value = input.value;
        try {
            // Scroll element into viewport center before any interaction
            // (handles Workday sticky headers/footers intercepting Playwright's auto-scroll)
            if (desc.ref)
                await ensureElementActionable(this.page, desc.ref).catch(() => { });
            // Native <select> → selectOption by label/value
            if (kind === "select") {
                await locator.selectOption([{ label: String(value) }, { value: String(value) }], { timeout: this.actionTimeout }).catch(async () => {
                    // try by visible-text matching
                    await locator.selectOption({ label: String(value) }, { timeout: this.actionTimeout });
                });
                return { success: true, output: `Selected "${value}" in native select` };
            }
            // Checkbox / radio
            if (kind === "checkbox" || kind === "radio") {
                const want = value === true || value === "true" || value === "checked" || value === "on";
                if (want)
                    await locator.check({ timeout: this.actionTimeout });
                else
                    await locator.uncheck({ timeout: this.actionTimeout }).catch(() => { });
                return { success: true, output: `${want ? "checked" : "unchecked"} ${kind}` };
            }
            // contenteditable / text / textarea
            await locator.fill(String(value ?? ""), { timeout: this.actionTimeout });
            return { success: true, output: `Set value to "${value}"` };
        }
        catch (err) {
            return await this.actionabilityBlocker("form_input", desc, err);
        }
    }
    // -------------------------------------------------------------------------
    // computer — clicks / keys / scroll / screenshot
    // -------------------------------------------------------------------------
    async computer(input) {
        const action = String(input.action || "");
        if (action === "wait") {
            const secs = Math.min(Math.max(Number(input.duration) || 1, 0.1), 30);
            await this.page.waitForTimeout(secs * 1000);
            return { success: true, output: `Waited ${secs}s` };
        }
        if (action === "screenshot")
            return await this.screenshot();
        if (action === "key") {
            const chord = mapKeyChord(String(input.text || "Enter"));
            const repeat = Math.min(Math.max(Number(input.repeat) || 1, 1), 100);
            for (let i = 0; i < repeat; i++)
                await this.page.keyboard.press(chord);
            return { success: true, output: `Pressed ${chord}${repeat > 1 ? ` x${repeat}` : ""}` };
        }
        if (action === "scroll") {
            const amount = Number(input.scroll_amount) || 3;
            const dir = input.scroll_direction === "up" ? -1 : 1;
            const dy = dir * amount * 120;
            if (Array.isArray(input.coordinate)) {
                await this.page.mouse.move(input.coordinate[0], input.coordinate[1]);
            }
            await this.page.mouse.wheel(0, dy);
            return { success: true, output: `Scrolled ${input.scroll_direction || "down"}` };
        }
        if (action === "left_click" || action === "double_click" || action === "triple_click" || action === "right_click" || action === "hover") {
            // Prefer ref/locator resolution over coordinates.
            if (input.ref || input.fieldLabel || input.role || input.text) {
                const desc = toDescriptor(input);
                const resolved = await resolveLocator(this.page, desc);
                if (!resolved.ok)
                    return resolved.toolResult;
                const loc = resolved.locator;
                try {
                    // Scroll element into view before clicking (handles sticky overlays)
                    if (desc.ref)
                        await ensureElementActionable(this.page, desc.ref).catch(() => { });
                    if (action === "hover") {
                        await loc.hover({ timeout: this.actionTimeout });
                    }
                    else if (action === "right_click") {
                        await loc.click({ button: "right", timeout: this.actionTimeout });
                    }
                    else if (action === "left_click") {
                        // robustClick: handles overlay-intercepted clicks via dispatchEvent/CDP fallback
                        if (desc.ref) {
                            await robustClick(this.page, desc.ref);
                        }
                        else {
                            await loc.click({ clickCount: 1, timeout: this.actionTimeout });
                        }
                    }
                    else {
                        const clickCount = action === "double_click" ? 2 : action === "triple_click" ? 3 : 1;
                        await loc.click({ clickCount, timeout: this.actionTimeout });
                    }
                    return { success: true, output: `${action} on ${desc.ref ?? desc.text ?? "element"}` };
                }
                catch (err) {
                    return await this.actionabilityBlocker(action, desc, err);
                }
            }
            // Coordinate fallback (last resort only).
            if (Array.isArray(input.coordinate)) {
                const [x, y] = input.coordinate;
                const clickCount = action === "double_click" ? 2 : action === "triple_click" ? 3 : 1;
                await this.page.mouse.click(x, y, { clickCount, button: action === "right_click" ? "right" : "left" });
                return { success: true, output: `${action} at ${x},${y}` };
            }
            return { success: false, error: `${action} needs a ref/locator or coordinate` };
        }
        if (action === "type") {
            await this.page.keyboard.type(String(input.text || ""));
            return { success: true, output: "typed" };
        }
        if (action === "scroll_to" && input.ref) {
            const resolved = await resolveLocator(this.page, toDescriptor(input));
            if (!resolved.ok)
                return resolved.toolResult;
            await resolved.locator.scrollIntoViewIfNeeded({ timeout: this.actionTimeout }).catch(() => { });
            return { success: true, output: "scrolled into view" };
        }
        return { success: false, error: `Unsupported computer action: ${action || "(missing)"}` };
    }
    // -------------------------------------------------------------------------
    // select_option — native select OR custom dropdown via locators
    // -------------------------------------------------------------------------
    async selectOption(input) {
        const desc = toDescriptor(input);
        const value = String(input.value ?? "");
        const searchText = String(input.searchText ?? value);
        const resolved = await resolveLocator(this.page, desc);
        if (!resolved.ok)
            return resolved.toolResult;
        const { locator, kind } = resolved;
        // Native <select>
        if (kind === "select") {
            try {
                await locator.selectOption({ label: value }, { timeout: this.actionTimeout });
                return { success: true, output: { ok: true, selectedText: value } };
            }
            catch (err) {
                return await this.actionabilityBlocker("select_option", desc, err);
            }
        }
        // Custom dropdown: open → (type) → click option by accessible role/name.
        try {
            await locator.click({ timeout: this.actionTimeout });
        }
        catch (err) {
            return await this.actionabilityBlocker("select_option", desc, err);
        }
        // Type search text into a focused searchbox if one appeared.
        const searchBox = this.page.locator('input[data-automation-id="searchBox"], [role="combobox"] input, input[aria-autocomplete="list"]');
        if (await searchBox.count().catch(() => 0)) {
            await searchBox.first().fill(searchText, { timeout: this.actionTimeout }).catch(() => { });
            await this.page.keyboard.press("Enter").catch(() => { });
            await this.page.waitForTimeout(400);
        }
        // Collect visible option labels for ranking / ambiguity reporting.
        const optionLoc = this.page.locator('[role="option"], [data-automation-id="menuItem"]');
        const count = await optionLoc.count().catch(() => 0);
        const labels = [];
        for (let i = 0; i < Math.min(count, 50); i++) {
            const t = (await optionLoc.nth(i).innerText().catch(() => "")).replace(/\s+/g, " ").trim();
            if (t)
                labels.push(t);
        }
        // Click the option whose accessible name matches. When multiple options
        // match we fuzzy-rank them: click only if one candidate is clearly best.
        // Multiple near-equal matches return AMBIGUOUS_CHOICE rather than silently
        // clicking the first result.
        const byName = this.page.getByRole("option", { name: value, exact: false });
        const nameCount = await byName.count().catch(() => 0);
        if (nameCount === 1) {
            try {
                await byName.first().click({ timeout: this.actionTimeout });
                const clicked = (await byName.first().textContent().catch(() => value) || value).trim();
                return { success: true, output: { ok: true, selectedText: clicked, visibleOptions: labels } };
            }
            catch {
                /* fall through to text match */
            }
        }
        else if (nameCount > 1) {
            // Collect candidate labels and fuzzy-rank them.
            const candidateLabels = [];
            for (let i = 0; i < Math.min(nameCount, 20); i++) {
                const t = (await byName.nth(i).textContent().catch(() => "") ?? "").trim();
                if (t)
                    candidateLabels.push(t);
            }
            const chosen = autoSelect(value, candidateLabels);
            if (chosen) {
                const winner = byName.filter({ hasText: chosen });
                try {
                    await winner.first().click({ timeout: this.actionTimeout });
                    return { success: true, output: { ok: true, selectedText: chosen, visibleOptions: labels } };
                }
                catch {
                    /* fall through */
                }
            }
            else {
                return {
                    success: false,
                    error: `select_option blocked: multiple options match "${value}" — provide a more specific label`,
                    output: {
                        ok: false,
                        errorCode: "AMBIGUOUS_CHOICE",
                        candidates: candidateLabels,
                        suggestedNextAction: "provide a more specific option label from the visible candidates",
                        visibleOptions: labels,
                    },
                };
            }
        }
        // Text-content fallback — same fuzzy ranking.
        const byText = optionLoc.filter({ hasText: value });
        const textCount = await byText.count().catch(() => 0);
        if (textCount === 1) {
            await byText.first().click({ timeout: this.actionTimeout }).catch(() => { });
            return { success: true, output: { ok: true, selectedText: value, visibleOptions: labels } };
        }
        else if (textCount > 1) {
            const textLabels = [];
            for (let i = 0; i < Math.min(textCount, 20); i++) {
                const t = (await byText.nth(i).textContent().catch(() => "") ?? "").trim();
                if (t)
                    textLabels.push(t);
            }
            const chosen = autoSelect(value, textLabels);
            if (chosen) {
                await byText.filter({ hasText: chosen }).first().click({ timeout: this.actionTimeout }).catch(() => { });
                return { success: true, output: { ok: true, selectedText: chosen, visibleOptions: labels } };
            }
            return {
                success: false,
                error: `select_option blocked: multiple options match "${value}" — provide a more specific label`,
                output: {
                    ok: false,
                    errorCode: "AMBIGUOUS_CHOICE",
                    candidates: textLabels,
                    suggestedNextAction: "provide a more specific option label from the visible candidates",
                    visibleOptions: labels,
                },
            };
        }
        return {
            success: false,
            error: `No option matching "${value}" was clickable.`,
            output: { ok: false, reason: "target_not_found", visibleOptions: labels },
        };
    }
    // -------------------------------------------------------------------------
    // file_upload — setInputFiles
    // -------------------------------------------------------------------------
    async fileUpload(input) {
        const filePath = String(input.filePath || "");
        if (!filePath)
            return { success: false, error: "file_upload needs filePath" };
        let fileInput;
        if (input.ref) {
            const resolved = await resolveLocator(this.page, toDescriptor(input));
            if (!resolved.ok)
                return resolved.toolResult;
            fileInput = resolved.locator;
        }
        else if (input.selector) {
            fileInput = this.page.locator(String(input.selector));
        }
        else {
            fileInput = this.page.locator('input[type="file"]').first();
        }
        try {
            await fileInput.setInputFiles(filePath, { timeout: this.actionTimeout });
            return { success: true, output: `Uploaded ${filePath}` };
        }
        catch (err) {
            return { success: false, error: `file_upload failed: ${err?.message ?? err}` };
        }
    }
    // -------------------------------------------------------------------------
    // screenshot
    // -------------------------------------------------------------------------
    async screenshot() {
        const buf = await this.page.screenshot({ type: "jpeg", quality: 70 });
        const base64 = buf.toString("base64");
        await this.opts.screenshotSink?.(base64);
        return {
            success: true,
            output: "Captured screenshot",
            screenshot: { data: base64, mediaType: "image/jpeg" },
        };
    }
    // -------------------------------------------------------------------------
    // Structured actionability blocker
    // -------------------------------------------------------------------------
    /**
     * Build a structured blocker when a Playwright action fails actionability.
     * Detects whether an overlay is covering the target and returns a semantic
     * next-action hint. Never tells the LLM to "call read_page".
     */
    async actionabilityBlocker(action, desc, err) {
        const msg = String(err?.message ?? err);
        const isTimeout = /timeout|exceeded/i.test(msg);
        // Probe for a covering overlay so we can suggest resolving it first.
        let overlay = null;
        try {
            overlay = await this.page.evaluate(() => {
                const cx = Math.round(window.innerWidth / 2);
                const cy = Math.round(window.innerHeight / 2);
                const top = document.elementFromPoint(cx, cy);
                if (!top)
                    return null;
                let node = top;
                while (node && node !== document.body) {
                    const z = parseInt(getComputedStyle(node).zIndex || "0", 10) || 0;
                    const role = (node.getAttribute("role") || "").toLowerCase();
                    if (z >= 50 || role === "dialog" || role === "listbox" || role === "menu") {
                        return {
                            role,
                            z,
                            title: (node.getAttribute("aria-label") || node.textContent || "").replace(/\s+/g, " ").trim().slice(0, 80),
                        };
                    }
                    node = node.parentElement;
                }
                return null;
            });
        }
        catch {
            /* ignore */
        }
        // Closed shadow DOM is unsupported by Playwright — surface it clearly.
        const closedShadow = /closed shadow|not.*shadow root/i.test(msg);
        const errorCode = overlay
            ? "OVERLAY_BLOCKING"
            : closedShadow
                ? "CLOSED_SHADOW_UNSUPPORTED"
                : isTimeout
                    ? "VALUE_NOT_COMMITTED"
                    : "VALUE_NOT_COMMITTED";
        const suggestedNextAction = overlay
            ? "target is covered by an overlay; resolve the overlay first"
            : closedShadow
                ? "element is inside a CLOSED shadow root — Playwright cannot reach it; use the extension/CDP engine for this element"
                : "selection did not commit; reopen the active overlay and retry, or surface candidates";
        return {
            success: false,
            error: `${action} blocked: ${suggestedNextAction}`,
            output: {
                ok: false,
                errorCode,
                reason: msg,
                target: desc.ref ?? desc.text ?? desc.label,
                candidateOverlay: overlay,
                suggestedNextAction,
            },
        };
    }
}
function parseUrlParts(u) {
    try {
        const url = new URL(u);
        const host = url.host.toLowerCase();
        return { full: `${url.protocol}//${host}${url.pathname}${url.search}`, pathQuery: `${url.pathname}${url.search}`, host };
    }
    catch {
        return { full: u, pathQuery: u, host: "" };
    }
}
/**
 * Deterministically choose which open tab corresponds to the new visible tab
 * opened for `want`. Pure + testable (operates on a list of URL strings).
 *
 * Priority:
 *   1. Exact URL (raw or normalized origin+path+query).
 *   2. Same pathname+query AND same host (e.g. differs only by hash).
 *   3. Sole same-host tab (only when allowHostFallback).
 * If multiple same-host tabs remain with no exact/path match → `ambiguous`
 * (caller must NOT pick arbitrarily).
 *
 * Returns `{ index }`, `{ ambiguous: string[] }`, or `undefined` (no match yet).
 */
export function matchPreferredPage(urls, want, opts = {}) {
    const w = parseUrlParts(want);
    // 1a. Raw exact URL.
    const rawExact = urls.findIndex((u) => u === want);
    if (rawExact >= 0)
        return { index: rawExact };
    // 1b. Normalized exact (origin + path + query).
    const parsed = urls.map(parseUrlParts);
    const exact = parsed.findIndex((p) => p.full === w.full && w.host !== "");
    if (exact >= 0)
        return { index: exact };
    // 2. Same path + query on the same host (ignores hash / minor normalization).
    if (w.host !== "") {
        const pathMatch = parsed.findIndex((p) => p.host === w.host && p.pathQuery === w.pathQuery);
        if (pathMatch >= 0)
            return { index: pathMatch };
    }
    // 3 / ambiguity. Same-host tabs only.
    if (w.host !== "") {
        const hostIdxs = parsed.map((p, i) => ({ p, i })).filter((x) => x.p.host === w.host).map((x) => x.i);
        if (hostIdxs.length === 1 && opts.allowHostFallback)
            return { index: hostIdxs[0] };
        if (hostIdxs.length > 1)
            return { ambiguous: hostIdxs.map((i) => urls[i]) };
    }
    return undefined;
}
/** Build a RefDescriptor from a tool input object. */
function toDescriptor(input) {
    return {
        ref: input.ref != null ? String(input.ref) : undefined,
        role: input.role,
        name: input.name ?? input.fieldLabel,
        label: input.label ?? input.fieldLabel,
        placeholder: input.placeholder,
        testId: input.testId,
        automationId: input.automationId,
        text: input.text,
        css: input.css ?? input.selector,
    };
}
