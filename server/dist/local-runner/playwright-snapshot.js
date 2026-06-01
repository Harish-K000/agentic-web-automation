/**
 * Playwright-native snapshot
 *
 * Uses Playwright's ARIA/accessibility-oriented APIs to extract interactive
 * elements from a live page without dumping raw DOM text to the LLM.
 *
 * Strategy:
 *   1. Overlay detection via the shared JS probe (same as active-snapshot).
 *      When an overlay is active, all queries scope to the overlay root.
 *   2. Role-based element collection via page.getByRole() for fields and
 *      buttons — this is Playwright's recommended approach and it honours
 *      ARIA semantics including shadow DOM piercing for OPEN roots.
 *   3. page.accessibility.snapshot() is used as an augmentation layer to
 *      improve label quality for elements whose textContent is sparse. This
 *      API is deprecated in newer Playwright but still widely available and
 *      more correct than textContent for ARIA-labelled elements.
 *   4. Each element is stamped with data-hanzi-id via page.evaluate so that
 *      downstream tools (playwright-locator, element-resolver) can resolve
 *      the ref back to a live DOM node.
 *
 * Returns the same ActiveLayer type as active-snapshot.ts so the orchestrator
 * can use either strategy interchangeably.
 */
import { OVERLAY_DETECT_SCRIPT_STR } from "../browser-agent/perception/overlay-detector.js";
import { detectPlatform } from "../browser-agent/adapters/platform-detect.js";
// ---------------------------------------------------------------------------
// Role queries — ordered so more specific roles are collected first.
// ---------------------------------------------------------------------------
const FIELD_ROLE_QUERIES = [
    { role: "textbox", type: "textbox" },
    { role: "combobox", type: "combobox" },
    { role: "checkbox", type: "checkbox" },
    { role: "radio", type: "radio" },
    { role: "spinbutton", type: "spinbutton" },
    { role: "searchbox", type: "searchbox" },
    { role: "slider", type: "slider" },
];
const BUTTON_ROLES = ["button", "link"];
// Option entries in listbox overlays are collected as fields so the
// orchestrator can click them directly.
const OPTION_ROLE = "option";
// ---------------------------------------------------------------------------
// Overlay detection (runs the same JS probe as overlay-detector.ts)
// ---------------------------------------------------------------------------
async function detectOverlayOnPage(page) {
    try {
        const result = await page.evaluate(OVERLAY_DETECT_SCRIPT_STR);
        if (result && typeof result === "object" && "hasOverlay" in result) {
            return result;
        }
    }
    catch {
        // ignore — assume no overlay
    }
    return { hasOverlay: false };
}
// ---------------------------------------------------------------------------
// Element stamping
// ---------------------------------------------------------------------------
/** Stamp an element with data-hanzi-id and return `[data-hanzi-id="N"]`. */
async function stampElement(page, loc) {
    try {
        const handle = await loc.elementHandle({ timeout: 400 });
        if (!handle)
            return null;
        const ref = await page.evaluate((el) => {
            if (!el.hasAttribute("data-hanzi-id")) {
                window.__hanziNextId = (window.__hanziNextId || 0) + 1;
                el.setAttribute("data-hanzi-id", String(window.__hanziNextId));
            }
            return `[data-hanzi-id="${el.getAttribute("data-hanzi-id")}"]`;
        }, handle);
        await handle.dispose();
        return typeof ref === "string" ? ref : null;
    }
    catch {
        return null;
    }
}
// ---------------------------------------------------------------------------
// Accessible name extraction
// ---------------------------------------------------------------------------
/** Best-effort accessible name for a locator. */
async function getAccessibleName(loc) {
    // aria-label is most specific
    try {
        const al = await loc.getAttribute("aria-label");
        if (al?.trim())
            return al.trim();
    }
    catch { }
    // placeholder for inputs
    try {
        const ph = await loc.getAttribute("placeholder");
        if (ph?.trim())
            return ph.trim();
    }
    catch { }
    // visible text (buttons, options, checkboxes)
    try {
        const text = (await loc.textContent() || "").replace(/\s+/g, " ").trim();
        if (text)
            return text;
    }
    catch { }
    // name or data-automation-id as last resort
    try {
        const name = await loc.getAttribute("name");
        if (name?.trim())
            return name.trim();
    }
    catch { }
    try {
        const aid = await loc.getAttribute("data-automation-id");
        if (aid?.trim())
            return aid.trim();
    }
    catch { }
    return "";
}
// ---------------------------------------------------------------------------
// Accessibility tree augmentation
// ---------------------------------------------------------------------------
/**
 * Build a name map from page.accessibility.snapshot(): label → true.
 * Used to enrich labels when role-based textContent is poor.
 * page.accessibility is deprecated in Playwright but widely available.
 */
async function buildAccessibilityNameMap(page) {
    const map = new Map();
    try {
        // Cast to any because typings vary across playwright-core versions
        const tree = await page.accessibility?.snapshot?.();
        if (tree)
            walkAria(tree, map);
    }
    catch {
        // accessibility API unavailable — skip augmentation
    }
    return map;
}
function walkAria(node, map) {
    if (!node)
        return;
    const role = (node.role || "").toLowerCase();
    const name = (node.name || "").trim();
    if (name && role)
        map.set(`${role}:${name.toLowerCase()}`, name);
    for (const child of node.children || [])
        walkAria(child, map);
}
// ---------------------------------------------------------------------------
// Public API
// ---------------------------------------------------------------------------
/**
 * Build a snapshot using Playwright ARIA/role locators.
 *
 * @param page      Live Playwright Page
 * @param rootSel   Optional CSS selector to restrict extraction (rarely needed;
 *                  overlay detection will override this when an overlay is active)
 */
export async function buildPlaywrightSnapshot(page, rootSel) {
    // Step 1: detect overlay
    const overlayInfo = await detectOverlayOnPage(page);
    const hasOverlay = overlayInfo.hasOverlay;
    const effectiveRootSel = hasOverlay && overlayInfo.overlaySelector
        ? overlayInfo.overlaySelector
        : rootSel ?? null;
    // Step 2: scope — page-level or scoped to overlay/rootSel
    const scope = effectiveRootSel
        ? page.locator(effectiveRootSel)
        : null;
    const getByRole = (role, options) => scope
        ? scope.getByRole(role, options)
        : page.getByRole(role, options);
    // Step 3: accessibility tree augmentation (best-effort)
    const ariaNames = await buildAccessibilityNameMap(page);
    const seen = new Set();
    const fields = [];
    const buttons = [];
    // Step 4: collect fields by role
    for (const { role, type } of FIELD_ROLE_QUERIES) {
        const locs = getByRole(role);
        const count = await locs.count().catch(() => 0);
        for (let i = 0; i < Math.min(count, 40); i++) {
            const loc = locs.nth(i);
            try {
                if (!(await loc.isVisible().catch(() => false)))
                    continue;
                const ref = await stampElement(page, loc);
                if (!ref || seen.has(ref))
                    continue;
                seen.add(ref);
                let label = await getAccessibleName(loc);
                // Augment from ARIA tree if textContent was empty
                if (!label) {
                    const ariaKey = `${role}:${label.toLowerCase()}`;
                    label = ariaNames.get(ariaKey) ?? "";
                }
                const required = (await loc.getAttribute("aria-required").catch(() => null)) === "true" ||
                    (await loc.evaluate((el) => el.required || false).catch(() => false));
                const disabled = await loc.isDisabled().catch(() => false);
                const automationId = (await loc.getAttribute("data-automation-id").catch(() => null)) ?? undefined;
                let value = "";
                try {
                    value = await loc.inputValue();
                }
                catch {
                    value =
                        (await loc.getAttribute("aria-valuenow").catch(() => null)) ?? "";
                }
                fields.push({
                    ref,
                    label,
                    type,
                    required: Boolean(required),
                    value: String(value ?? ""),
                    selected: [],
                    disabled,
                    isVirtualized: false,
                    automationId: automationId || undefined,
                });
            }
            catch {
                // element became stale — skip
            }
        }
    }
    // Step 5: collect listbox options as fields (virtual/static dropdown lists)
    {
        const optLocs = getByRole(OPTION_ROLE);
        const count = await optLocs.count().catch(() => 0);
        for (let i = 0; i < Math.min(count, 60); i++) {
            const loc = optLocs.nth(i);
            try {
                if (!(await loc.isVisible().catch(() => false)))
                    continue;
                const ref = await stampElement(page, loc);
                if (!ref || seen.has(ref))
                    continue;
                seen.add(ref);
                const label = await getAccessibleName(loc);
                fields.push({
                    ref,
                    label,
                    type: "option",
                    required: false,
                    value: "",
                    selected: [],
                    disabled: false,
                    isVirtualized: false,
                });
            }
            catch { }
        }
    }
    // Step 6: collect buttons and links
    for (const role of BUTTON_ROLES) {
        const locs = getByRole(role);
        const count = await locs.count().catch(() => 0);
        for (let i = 0; i < Math.min(count, 30); i++) {
            const loc = locs.nth(i);
            try {
                if (!(await loc.isVisible().catch(() => false)))
                    continue;
                const label = await getAccessibleName(loc);
                if (!label)
                    continue;
                const ref = await stampElement(page, loc);
                if (!ref || seen.has(ref))
                    continue;
                seen.add(ref);
                buttons.push({ ref, label, type: role });
            }
            catch { }
        }
    }
    // Step 7: mark submit button
    let submitButton;
    for (const btn of buttons) {
        if (isSubmitButton(btn.label)) {
            btn.isPrimary = true;
            if (!submitButton)
                submitButton = btn;
        }
    }
    // Step 8: page metadata
    const url = page.url();
    const title = await page.title().catch(() => "");
    const platform = detectPlatform(url, "");
    const fingerprint = djb2(fields.map((f) => `${f.label}:${f.type}`).join("|") || url);
    const requiredFields = fields.filter((f) => f.required);
    const requiredMissing = requiredFields.filter((f) => !f.value?.trim() && !f.selected?.length).length;
    const requiredFilled = requiredFields.length - requiredMissing;
    return {
        url,
        title,
        fingerprint,
        platform,
        hasOverlay,
        overlayType: overlayInfo.overlayType,
        overlayTitle: overlayInfo.overlayTitle,
        fields,
        buttons,
        stepTitle: undefined,
        stepNumber: undefined,
        totalSteps: undefined,
        requiredMissing,
        requiredFilled,
        submitButton,
    };
}
// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------
function isSubmitButton(label) {
    return /save and continue|save & continue|next step|submit|apply now|continue|next/i.test(label);
}
function djb2(s) {
    let h = 5381;
    for (let i = 0; i < s.length; i++)
        h = ((h << 5) + h + s.charCodeAt(i)) | 0;
    return `${s.length}:${(h >>> 0).toString(16)}`;
}
