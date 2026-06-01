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
export declare function resolveScopedSearchInput(page: Page, fieldLocator: Locator, config: PlatformWidgetConfig): Promise<Locator | null>;
