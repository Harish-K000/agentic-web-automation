/**
 * Generic Platform Config
 *
 * Baseline selectors that work across most standard HTML forms and React-based
 * ATS pages. Used as the fallback when no platform-specific config is available.
 */

import type { PlatformWidgetConfig } from "./types.js";

export const genericConfig: PlatformWidgetConfig = {
  searchInputSelectors: [
    '[role="combobox"] input',
    'input[aria-autocomplete="list"]',
    'input[type="search"]',
  ],

  optionSelectors: [
    '[role="option"]',
    '[role="menuitem"]',
    "li[data-value]",
  ],

  parentSignals: [],
  leafSignals: [],

  overlaySelectors: [
    '[role="listbox"]',
    '[role="menu"]',
    '[role="dialog"]',
  ],

  selectedValueSelectors: [
    '[aria-selected="true"]',
    "input[value]",
  ],
};
