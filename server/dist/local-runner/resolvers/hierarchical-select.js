/**
 * Hierarchical Select Resolver
 *
 * Generic resolver for nested/hierarchical dropdown menus. Navigates parent→leaf
 * option paths using stable data attributes (never hashed CSS classes).
 *
 * Works across Workday, Greenhouse, and any platform with parent/leaf hierarchy.
 * Also works as a flat_select when the option path has only one element.
 *
 * Algorithm:
 *   1. Open field
 *   2. Search/filter if search input available
 *   3. Type desired value, press Enter if schema says requiresEnter
 *   4. Wait for state to settle
 *   5. If leaf visible → click it
 *   6. If only parents visible → navigate parent→submenu→leaf
 *   7. Verify committed value
 *   8. Return structured blocker on failure
 */
import { applyPolicy, getPolicyForIntent } from "../matching-policy.js";
import { rankCandidates } from "../../browser-agent/util/fuzzy.js";
import { waitForSelectorVisible, waitForWidgetState, settleAfterStateChange } from "../widget-wait.js";
import { isStableSelector } from "../selector-stability.js";
import { resolveScopedSearchInput } from "../workday-field-scope.js";
const DEFAULT_ACTION_TIMEOUT_MS = 3_000;
const DEFAULT_SETTLE_MS = 200;
/**
 * Navigate a hierarchical (or flat) select dropdown to select an option.
 *
 * For a flat path like ["LinkedIn"], clicks the leaf directly.
 * For a nested path like ["Job Board", "Indeed"], clicks parent, waits
 * for submenu, then clicks the leaf.
 */
export async function resolveHierarchicalSelect(opts) {
    const { page, fieldLocator, desiredValue, parentHints, config, intent = "other", } = opts;
    const timeout = opts.actionTimeoutMs ?? DEFAULT_ACTION_TIMEOUT_MS;
    const policy = getPolicyForIntent(intent);
    // ── Step 1: Open the field ────────────────────────────────────────────────
    try {
        await fieldLocator.click({ timeout });
    }
    catch {
        return {
            ok: false,
            errorCode: "WIDGET_NOT_CLICKABLE",
            suggestedNextAction: "resolve the active overlay first",
        };
    }
    await settleAfterStateChange(page, DEFAULT_SETTLE_MS);
    // ── Step 2: Search/filter using platform search input ─────────────────────
    const requiresEnter = config.searchBehavior?.defaultRequiresEnter ?? false;
    const searchSettleMs = config.searchBehavior?.searchSettleMs ?? DEFAULT_SETTLE_MS;
    // Field-scoped: resolve the search box that belongs to THIS field, never a
    // sibling field's box on a multi-searchbox page.
    const searchInput = await resolveScopedSearchInput(page, fieldLocator, config);
    await performSearch(page, searchInput, desiredValue, requiresEnter, config, timeout, searchSettleMs);
    await settleAfterStateChange(page, searchSettleMs);
    // ── Step 3: Wait for options to appear ────────────────────────────────────
    const overlayFound = await waitForOverlay(page, config, timeout);
    if (!overlayFound) {
        return {
            ok: false,
            errorCode: "TARGET_NOT_FOUND",
            suggestedNextAction: "no option overlay appeared after typing",
        };
    }
    // ── Step 4: Collect visible options ────────────────────────────────────────
    const options = await collectOptions(page, config);
    if (options.length === 0) {
        return {
            ok: false,
            errorCode: "TARGET_NOT_FOUND",
            suggestedNextAction: `no options visible after searching for "${desiredValue}"`,
        };
    }
    // ── Step 5: Try direct leaf click first ───────────────────────────────────
    const leafOptions = options.filter((o) => o.isLeaf);
    const parentOptions = options.filter((o) => o.isParent);
    // Check if the desired value is directly visible as a leaf
    const directLeaf = findBestMatch(desiredValue, leafOptions, policy);
    if (directLeaf) {
        const clickResult = await clickOption(page, directLeaf, config, timeout);
        if (clickResult) {
            const verified = await verifyCommitted(page, desiredValue, config, timeout);
            if (verified) {
                return { ok: true, selectedText: directLeaf.text };
            }
            return {
                ok: false,
                errorCode: "VALUE_NOT_COMMITTED",
                selectedText: directLeaf.text,
                suggestedNextAction: "clicked leaf but value did not commit",
            };
        }
    }
    // Also try matching against ALL options (some may not be marked as leaf/parent)
    if (leafOptions.length === 0 && parentOptions.length === 0) {
        const anyMatch = findBestMatch(desiredValue, options, policy);
        if (anyMatch) {
            const clickResult = await clickOption(page, anyMatch, config, timeout);
            if (clickResult) {
                const verified = await verifyCommitted(page, desiredValue, config, timeout);
                if (verified) {
                    return { ok: true, selectedText: anyMatch.text };
                }
            }
        }
    }
    // ── Step 6: Navigate parent hierarchy ─────────────────────────────────────
    if (parentOptions.length > 0 && parentHints.length > 0) {
        const parentResult = await navigateParent(page, parentOptions, parentHints, config, timeout);
        if (parentResult.ok) {
            const submenuSearch = await findSearchInput(page, config);
            if (submenuSearch) {
                await performSearch(page, submenuSearch, desiredValue, requiresEnter, config, timeout, searchSettleMs);
                await settleAfterStateChange(page, searchSettleMs);
            }
            // Now look for the leaf in the submenu
            const submenuOptions = await collectOptions(page, config);
            const submenuLeafs = submenuOptions.filter((o) => o.isLeaf || !o.isParent);
            const leaf = findBestMatch(desiredValue, submenuLeafs, policy);
            if (leaf) {
                const clickResult = await clickOption(page, leaf, config, timeout);
                if (clickResult) {
                    const verified = await verifyCommitted(page, desiredValue, config, timeout);
                    if (verified) {
                        return { ok: true, selectedText: leaf.text };
                    }
                    return {
                        ok: false,
                        errorCode: "VALUE_NOT_COMMITTED",
                        selectedText: leaf.text,
                        suggestedNextAction: "clicked leaf in submenu but value did not commit",
                    };
                }
            }
            // Leaf not found in submenu
            return {
                ok: false,
                errorCode: "HIERARCHICAL_NAV_FAILED",
                candidates: submenuLeafs.slice(0, 5).map((o) => ({
                    label: o.text, value: "", score: 0,
                })),
                suggestedNextAction: `navigated to parent but leaf "${desiredValue}" not found in submenu`,
            };
        }
    }
    // ── Step 7: No path found ─────────────────────────────────────────────────
    return {
        ok: false,
        errorCode: "HIERARCHICAL_NAV_FAILED",
        candidates: options.slice(0, 5).map((o) => ({
            label: o.text, value: "", score: 0,
        })),
        suggestedNextAction: `could not navigate to "${desiredValue}" — visible options do not contain a matching leaf or parent path`,
    };
}
// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------
async function optionSignature(page, config) {
    const options = await collectOptions(page, config);
    return options.map((o) => `${o.text}:${o.isParent ? "p" : "l"}`).join("|");
}
async function waitForOptionSignatureChange(page, config, before, timeoutMs) {
    return waitForWidgetState(page, async () => {
        const after = await optionSignature(page, config);
        return after.length > 0 && after !== before;
    }, timeoutMs, 200 // poll internal
    );
}
async function performSearch(page, searchInput, desiredValue, requiresEnter, config, timeoutMs, searchSettleMs) {
    const beforeSig = await optionSignature(page, config);
    if (searchInput) {
        try {
            await searchInput.fill(desiredValue, { timeout: timeoutMs });
        }
        catch {
            await page.keyboard.type(desiredValue, { delay: 25 });
        }
    }
    else {
        await page.keyboard.type(desiredValue, { delay: 25 });
    }
    if (requiresEnter) {
        if (searchInput) {
            await searchInput.press("Enter");
        }
        else {
            await page.keyboard.press("Enter");
        }
    }
    const changed = await waitForOptionSignatureChange(page, config, beforeSig, searchSettleMs);
    if (changed)
        return;
    if (config.searchBehavior?.searchButtonSelectors?.length) {
        // Look for a search button (most deeply nested visible one) and click it
        for (const sel of config.searchBehavior.searchButtonSelectors) {
            if (!isStableSelector(sel))
                continue;
            const locators = page.locator(sel);
            const count = await locators.count().catch(() => 0);
            let clicked = false;
            for (let i = count - 1; i >= 0; i--) {
                const btn = locators.nth(i);
                if (await btn.isVisible().catch(() => false)) {
                    await btn.click({ timeout: timeoutMs }).catch(() => { });
                    clicked = true;
                    break;
                }
            }
            if (clicked) {
                await waitForOptionSignatureChange(page, config, beforeSig, searchSettleMs);
                break;
            }
        }
    }
}
async function findSearchInput(page, config) {
    const searchSels = config.searchInputSelectors ?? [];
    const stableSels = searchSels.filter(isStableSelector);
    if (stableSels.length === 0)
        return null;
    const locators = page.locator(stableSels.join(", "));
    const count = await locators.count().catch(() => 0);
    for (let i = count - 1; i >= 0; i--) {
        const loc = locators.nth(i);
        if (await loc.isVisible().catch(() => false)) {
            return loc;
        }
    }
    return null;
}
async function waitForOverlay(page, config, timeoutMs) {
    for (const sel of config.overlaySelectors) {
        if (!isStableSelector(sel))
            continue;
        const found = await waitForSelectorVisible(page, sel, timeoutMs);
        if (found)
            return true;
    }
    return false;
}
async function collectOptions(page, config) {
    const parentSelectors = config.parentSignals;
    const leafSelectors = config.leafSignals;
    const optionSelectors = config.optionSelectors;
    return page.evaluate(({ optSels, parentSels, leafSels }) => {
        const options = [];
        const seen = new Set();
        for (const sel of optSels) {
            try {
                const els = document.querySelectorAll(sel);
                for (const el of els) {
                    const text = (el.textContent ?? "").replace(/\s+/g, " ").trim();
                    if (!text || seen.has(text))
                        continue;
                    seen.add(text);
                    // Check parent/leaf
                    let isParent = false;
                    let isLeaf = false;
                    for (const ps of parentSels) {
                        try {
                            if (el.matches(ps) || el.querySelector(ps)) {
                                isParent = true;
                                break;
                            }
                        }
                        catch { }
                    }
                    for (const ls of leafSels) {
                        try {
                            if (el.matches(ls) || el.querySelector(ls)) {
                                isLeaf = true;
                                break;
                            }
                        }
                        catch { }
                    }
                    // If neither parent nor leaf signal, check data-uxi type
                    const itemType = el.getAttribute("data-uxi-multiselectlistitem-type");
                    if (itemType === "2")
                        isParent = true;
                    if (itemType === "1")
                        isLeaf = true;
                    // If still ambiguous, default to leaf
                    if (!isParent && !isLeaf)
                        isLeaf = true;
                    const autoId = el.getAttribute("data-automation-id") ?? undefined;
                    // Visibility check
                    const rect = el.getBoundingClientRect();
                    if (rect.width === 0 || rect.height === 0)
                        continue;
                    // Build stable selector
                    let stableSel = "";
                    if (autoId) {
                        stableSel = `[data-automation-id="${autoId}"]`;
                    }
                    else {
                        const role = el.getAttribute("role");
                        if (role) {
                            stableSel = `[role="${role}"]`;
                        }
                    }
                    options.push({ text, isParent, isLeaf, automationId: autoId, selector: stableSel });
                }
            }
            catch { /* bad selector */ }
        }
        return options;
    }, {
        optSels: optionSelectors,
        parentSels: parentSelectors,
        leafSels: leafSelectors,
    }).catch(() => []);
}
function findBestMatch(target, options, policy) {
    if (options.length === 0)
        return null;
    const labels = options.map((o) => o.text);
    const chosen = applyPolicy(policy, target, labels);
    if (!chosen)
        return null;
    return options.find((o) => o.text.toLowerCase() === chosen.toLowerCase()) ?? null;
}
async function clickOption(page, option, config, timeoutMs) {
    // Strategy 1: click by accessible name
    const byName = page.getByRole("option", { name: option.text, exact: false });
    const nameCount = await byName.count().catch(() => 0);
    if (nameCount === 1) {
        try {
            await byName.first().click({ timeout: timeoutMs });
            return true;
        }
        catch { /* fall through */ }
    }
    if (nameCount > 1) {
        const exact = page.getByRole("option", { name: option.text, exact: true });
        if ((await exact.count().catch(() => 0)) === 1) {
            try {
                await exact.first().click({ timeout: timeoutMs });
                return true;
            }
            catch { /* fall through */ }
        }
    }
    // Strategy 2: use automation-id or role selector
    for (const sel of config.optionSelectors) {
        if (!isStableSelector(sel))
            continue;
        const filtered = page.locator(sel).filter({ hasText: option.text });
        const count = await filtered.count().catch(() => 0);
        if (count === 1) {
            try {
                await filtered.first().click({ timeout: timeoutMs });
                return true;
            }
            catch { /* fall through */ }
        }
        if (count > 1) {
            // Try exact text match
            const exactText = page.locator(sel).filter({
                hasText: new RegExp(`^${escapeRegex(option.text)}$`),
            });
            if ((await exactText.count().catch(() => 0)) >= 1) {
                try {
                    await exactText.first().click({ timeout: timeoutMs });
                    return true;
                }
                catch { /* fall through */ }
            }
        }
    }
    return false;
}
async function navigateParent(page, parentOptions, parentHints, config, timeoutMs) {
    // Find the best matching parent from hints
    for (const hint of parentHints) {
        const hintLower = hint.toLowerCase();
        const matchingParent = parentOptions.find((p) => p.text.toLowerCase().includes(hintLower) ||
            hintLower.includes(p.text.toLowerCase()));
        if (matchingParent) {
            const clicked = await clickOption(page, matchingParent, config, timeoutMs);
            if (!clicked)
                continue;
            // Wait for submenu transition
            let settled = false;
            // Wait for back button (strong signal)
            if (config.backButtonSelector) {
                settled = await waitForSelectorVisible(page, config.backButtonSelector, timeoutMs);
            }
            // Fallback: wait for option set to change
            if (!settled) {
                settled = await waitForWidgetState(page, async () => {
                    const newOptions = await collectOptions(page, config);
                    // Options changed if different texts appear
                    const newTexts = new Set(newOptions.map((o) => o.text));
                    const oldTexts = new Set(parentOptions.map((o) => o.text));
                    return newTexts.size !== oldTexts.size ||
                        [...newTexts].some((t) => !oldTexts.has(t));
                }, timeoutMs);
            }
            if (settled) {
                await settleAfterStateChange(page, DEFAULT_SETTLE_MS);
                return { ok: true };
            }
        }
    }
    // Fuzzy-match parents if exact hint matching failed
    const ranked = rankCandidates(parentHints[0] ?? "", parentOptions.map((p) => p.text));
    if (ranked.length > 0 && ranked[0].score >= 0.5) {
        const bestParent = parentOptions.find((p) => p.text.toLowerCase() === ranked[0].text.toLowerCase());
        if (bestParent) {
            const clicked = await clickOption(page, bestParent, config, timeoutMs);
            if (clicked) {
                if (config.backButtonSelector) {
                    await waitForSelectorVisible(page, config.backButtonSelector, timeoutMs);
                }
                await settleAfterStateChange(page, DEFAULT_SETTLE_MS);
                return { ok: true };
            }
        }
    }
    return { ok: false };
}
async function verifyCommitted(page, expectedValue, config, timeoutMs) {
    await settleAfterStateChange(page, DEFAULT_SETTLE_MS);
    const expected = expectedValue.toLowerCase();
    return page.evaluate(({ selectors, expected }) => {
        for (const sel of selectors) {
            try {
                const els = document.querySelectorAll(sel);
                for (const el of els) {
                    const text = (el.textContent ?? "").replace(/\s+/g, " ").trim().toLowerCase();
                    if (text.includes(expected) || expected.includes(text))
                        return true;
                    const label = el.getAttribute("data-automation-label") ?? "";
                    if (label.toLowerCase().includes(expected))
                        return true;
                }
            }
            catch { /* bad selector */ }
        }
        // Check input values
        for (const input of document.querySelectorAll('input[data-uxi-widget-type="selectinput"], input')) {
            if (input.value.toLowerCase().includes(expected))
                return true;
        }
        return false;
    }, { selectors: config.selectedValueSelectors, expected }).catch(() => false);
}
function escapeRegex(s) {
    return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}
