/**
 * Field-scoped search input resolution.
 *
 * Workday education / experience pages render MANY
 * `input[data-automation-id="searchBox"]` elements on the same page (school,
 * field of study, skills, source, phone country code). A global
 * `input[data-automation-id="searchBox"]`.first() lookup can fill the WRONG
 * field — e.g. typing a Field of Study term into the School box.
 *
 * resolveScopedSearchInput() resolves the search input that belongs to a
 * specific target field, in this preference order:
 *
 *   1. If `fieldLocator` is itself an input/searchBox → use it directly.
 *   2. Else search inside the nearest Workday field root
 *      (`formField-*`, `data-fkit-id`, `multiSelectContainer`) using an
 *      ancestor-or-self traversal, so siblings are never matched.
 *   3. Else fall back to the LAST visible search input on the page (the box
 *      most recently opened) — never `.first()`.
 *
 * Returns `null` when no search input can be resolved.
 */

import type { Page, Locator } from "playwright-core";
import type { PlatformWidgetConfig } from "./platform-configs/types.js";
import { isStableSelector } from "./selector-stability.js";

/**
 * Stable Workday field-root anchors. A field root wraps a single logical form
 * field and its widget; scoping the search-box lookup to the nearest root
 * guarantees we never reach into a sibling field.
 */
const FIELD_ROOT_XPATH =
  'xpath=ancestor-or-self::*[' +
  'starts-with(@data-automation-id, "formField-") or ' +
  "@data-fkit-id or " +
  '@data-automation-id="multiSelectContainer"' +
  "][1]";

const FALLBACK_INPUT_SELECTORS = ['input[data-automation-id="searchBox"]'];

export async function resolveScopedSearchInput(
  page: Page,
  fieldLocator: Locator,
  config: PlatformWidgetConfig
): Promise<Locator | null> {
  const stableSels = (config.searchInputSelectors ?? []).filter(isStableSelector);
  const inputSelector = (stableSels.length > 0 ? stableSels : FALLBACK_INPUT_SELECTORS).join(", ");

  // ── 1. fieldLocator IS an input → use it directly ────────────────────────
  const isInput = await fieldLocator
    .evaluate((el) => el.tagName === "INPUT")
    .catch(() => false);
  if (isInput) {
    const visible = await fieldLocator.isVisible().catch(() => false);
    if (visible) return fieldLocator;
  }

  // ── 2. Scope to the nearest Workday field root ───────────────────────────
  const root = fieldLocator.locator(FIELD_ROOT_XPATH);
  const rootCount = await root.count().catch(() => 0);
  if (rootCount > 0) {
    const scoped = root.first().locator(inputSelector);
    const found = await firstVisible(scoped);
    if (found) return found;
  }

  // ── 3. Fallback: LAST visible search input on the page (never .first()) ──
  const all = page.locator(inputSelector);
  return lastVisible(all);
}

/** Return the first visible locator in a set, or null. */
async function firstVisible(locators: Locator): Promise<Locator | null> {
  const n = await locators.count().catch(() => 0);
  for (let i = 0; i < n; i++) {
    const loc = locators.nth(i);
    if (await loc.isVisible().catch(() => false)) return loc;
  }
  return null;
}

/** Return the last visible locator in a set, or null. */
async function lastVisible(locators: Locator): Promise<Locator | null> {
  const n = await locators.count().catch(() => 0);
  for (let i = n - 1; i >= 0; i--) {
    const loc = locators.nth(i);
    if (await loc.isVisible().catch(() => false)) return loc;
  }
  return null;
}
